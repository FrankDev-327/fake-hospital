import { Injectable, Logger } from '@nestjs/common';
import type {
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { uuidv7 } from '@hospital/db';
import {
  Notification,
  StaffContact,
} from '../database/entities/notification.entities.js';
import { ServiceClient } from '../printing/service-client.js';
import { SYSTEM_ACTOR } from '../intake/intake.service.js';

import { Mailer } from './mailer.js';
import { criticalEscalations, emails } from '../metrics.js';

const EVERY_MS = 60_000;
const SECOND_ESCALATION_MINUTES = 15; // after level 1 -> level 2 (30 min after the result)
const BATCH = 20;
const TIME_ZONE = 'Europe/Zagreb';

interface DueAlert {
  lab_result_id: string;
  patient_id: string;
  lab_order_id: string;
  ordered_by: string;
  level: number;
}
interface DueReminder {
  appointment_id: string;
  patient_id: string;
  starts_at: Date;
}

/**
 * Two small jobs, every minute, safe in every copy at once: each claims its rows with
 * FOR UPDATE SKIP LOCKED, sends, and records the result in the same transaction (a row is
 * never handled by two copies).
 *
 * Critical result escalation (until a doctor acknowledges):
 *   level 1 (15 min): ordering doctor again + the patient's other treating doctors
 *   level 2 (30 min): the on-call inbox (ESCALATION_EMAIL); after that it stays open on the
 *   dashboards/alerts (slice 11 metrics), no more emails
 * Appointment reminders: one email ~24 h before (window: starts in 1-25 h), date and time
 * only. No name, doctor, ward or visit type in any of these emails.
 */
@Injectable()
export class AlertJobs
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(AlertJobs.name);
  private timer: NodeJS.Timeout | undefined;
  private readonly appUrl = (
    process.env.APP_URL ?? 'http://localhost:5173'
  ).replace(/\/$/, '');
  private readonly onCall = process.env.ESCALATION_EMAIL;
  private readonly hospital =
    process.env.HOSPITAL_NAME ?? 'Fake Hospital Zagreb';

  constructor(
    private readonly dataSource: DataSource,
    private readonly mailer: Mailer,
    private readonly services: ServiceClient,
  ) {}

  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.tick(), EVERY_MS);
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  async tick() {
    await this.escalate().catch((e: Error) =>
      this.logger.error(`escalation job failed: ${e.message}`),
    );
    await this.remind().catch((e: Error) =>
      this.logger.error(`reminder job failed: ${e.message}`),
    );
  }

  async escalate() {
    await this.dataSource.transaction(async (m) => {
      const due = (await m.query(
        `SELECT lab_result_id, patient_id, lab_order_id, ordered_by, level
           FROM critical_alerts
          WHERE acknowledged_at IS NULL AND next_escalation_at <= now()
          ORDER BY next_escalation_at
          FOR UPDATE SKIP LOCKED
          LIMIT ${BATCH}`,
      )) as DueAlert[];
      for (const alert of due) await this.escalateOne(m, alert);
    });
  }

  private async escalateOne(m: EntityManager, a: DueAlert) {
    const next = a.level + 1;
    criticalEscalations.inc({ level: String(next) });
    const link = `${this.appUrl}/patients/${a.patient_id}/lab-orders/${a.lab_order_id}`;
    const text = [
      `A critical lab result has NOT been acknowledged for ${next === 1 ? 15 : 30} minutes.`,
      '',
      `Open it in the hospital app: ${link}`,
      '',
      'Please review and acknowledge it now.',
      'This email intentionally contains no patient details.',
    ].join('\n');

    if (next === 1) {
      // the ordering doctor + everyone else currently treating the patient
      const doctors = (await m.query(
        `SELECT DISTINCT doctor_id FROM access_doctor_patient
          WHERE patient_id = $1 AND starts_at <= now() AND (ends_at IS NULL OR ends_at > now())`,
        [a.patient_id],
      )) as { doctor_id: string }[];
      const ids = [
        ...new Set([a.ordered_by, ...doctors.map((d) => d.doctor_id)]),
      ];
      for (const id of ids) {
        const contact = await m.findOneBy(StaffContact, {
          staffId: id,
          isActive: true,
        });
        if (!contact) continue;
        const messageId = await this.mailer.send(
          contact.email,
          'URGENT: critical lab result not acknowledged',
          text,
        );
        await this.record(
          m,
          'critical_escalation_1',
          id,
          a.patient_id,
          messageId,
        );
      }
    } else {
      if (this.onCall) {
        const messageId = await this.mailer.send(
          this.onCall,
          'URGENT (on-call): critical lab result not acknowledged',
          text,
        );
        await this.record(
          m,
          'critical_escalation_2',
          SYSTEM_ACTOR,
          a.patient_id,
          messageId,
        );
      } else {
        this.logger.error(
          `critical result ${a.lab_result_id} unacknowledged 30 min and ESCALATION_EMAIL is not set`,
        );
      }
    }
    await m.query(
      `UPDATE critical_alerts
          SET level = $2,
              next_escalation_at = CASE WHEN $2 < 2 THEN now() + make_interval(mins => $3) ELSE NULL END
        WHERE lab_result_id = $1`,
      [a.lab_result_id, next, SECOND_ESCALATION_MINUTES],
    );
    this.logger.warn(
      `critical result ${a.lab_result_id} escalated to level ${next}`,
    );
  }

  async remind() {
    await this.dataSource.transaction(async (m) => {
      const due = (await m.query(
        `SELECT appointment_id, patient_id, starts_at FROM appointment_reminders
          WHERE status = 'pending' AND appointment_status = 'booked'
            AND starts_at BETWEEN now() + interval '1 hour' AND now() + interval '25 hours'
          ORDER BY starts_at
          FOR UPDATE SKIP LOCKED
          LIMIT ${BATCH}`,
      )) as DueReminder[];
      for (const r of due) {
        let status: 'sent' | 'no_email' | 'failed' = 'failed';
        try {
          const { email } = await this.services.internalPost<{
            email: string | null;
          }>('patients', '/internal/patients/contact', {
            patientId: r.patient_id,
          });
          if (!email) {
            status = 'no_email';
          } else {
            const format = (locale: string) =>
              new Intl.DateTimeFormat(locale, {
                timeZone: TIME_ZONE,
                dateStyle: 'full',
                timeStyle: 'short',
              }).format(new Date(r.starts_at));
            await this.mailer.send(
              email,
              `Podsjetnik: termin / Appointment reminder (${this.hospital})`,
              [
                `Poštovani, podsjećamo vas na termin: ${format('hr-HR')}.`,
                'Ako ne možete doći, molimo javite se recepciji.',
                '',
                `Dear patient, this is a reminder of your appointment: ${format('en-GB')}.`,
                'If you cannot come, please call the reception.',
                '',
                this.hospital,
              ].join('\n'),
            );
            status = 'sent';
            emails.inc({ kind: 'appointment_reminder', result: 'sent' });
          }
        } catch (error) {
          this.logger.warn(
            `reminder for appointment ${r.appointment_id} failed: ${(error as Error).message}`,
          );
        }
        await m.query(
          `UPDATE appointment_reminders SET status = $2, handled_at = now() WHERE appointment_id = $1`,
          [r.appointment_id, status],
        );
      }
    });
  }

  private record(
    m: EntityManager,
    kind: string,
    recipient: string,
    patientId: string,
    messageId?: string,
  ) {
    return m.insert(Notification, {
      kind,
      sourceEventId: uuidv7(), // not from an event: a fresh id keeps the unique index happy
      recipientStaffId: recipient,
      patientId,
      status: 'sent',
      providerMessageId: messageId ?? null,
    });
  }
}
