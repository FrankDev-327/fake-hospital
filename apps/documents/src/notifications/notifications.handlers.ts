import { Injectable, Logger } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { AuditPublisher } from '@hospital/audit-client';
import {
  LAB_RESULT_CRITICAL,
  LAB_TOPIC,
  STAFF_CHANGED,
  STAFF_TOPIC,
} from '@hospital/contracts';
import type { LabResultCritical, StaffChanged } from '@hospital/contracts';
import { EventConsumer } from '@hospital/events';
import type { EventEnvelope } from '@hospital/events';
import {
  Notification,
  StaffContact,
} from '../database/entities/notification.entities.js';
import { Mailer } from './mailer.js';
import { emails } from '../metrics.js';

/**
 * - staff.changed -> staff_contacts (who to email)
 * - lab_result.critical -> email to the ordering doctor
 *
 * The email says only that a critical result is waiting, with a link into the app: no patient
 * name, no test, no value. Email is not a safe channel for health data.
 *
 * Exactly one email per event: the notifications row (unique source event id) is written in
 * the same transaction as the inbox row. If SES fails, the transaction rolls back and Kafka
 * redelivers, so the email is retried. A doctor with no known email is NOT retried forever
 * (it would block the topic): recorded as failed, logged, alerted on later.
 * Escalation when nobody acknowledges in time: later (needs the on-call rota).
 */
@Injectable()
export class NotificationsHandlers implements OnModuleInit {
  private readonly logger = new Logger(NotificationsHandlers.name);
  private readonly appUrl = (
    process.env.APP_URL ?? 'http://localhost:5173'
  ).replace(/\/$/, '');

  constructor(
    private readonly consumer: EventConsumer,
    private readonly mailer: Mailer,
    private readonly audit: AuditPublisher,
  ) {}

  onModuleInit() {
    this.consumer.on<StaffChanged>(
      STAFF_TOPIC,
      STAFF_CHANGED,
      'staff-contacts',
      async (event, m) => {
        const s = event.payload;
        await m.query(
          `INSERT INTO staff_contacts (staff_id, role, email, inbox_code, is_active, version)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (staff_id) DO UPDATE
           SET role = EXCLUDED.role, email = EXCLUDED.email, inbox_code = EXCLUDED.inbox_code,
               is_active = EXCLUDED.is_active, version = EXCLUDED.version
         WHERE staff_contacts.version < EXCLUDED.version`,
          [s.staffId, s.role, s.email, s.inboxCode, s.isActive, s.version],
        );
      },
    );

    this.consumer.on<LabResultCritical>(
      LAB_TOPIC,
      LAB_RESULT_CRITICAL,
      'critical-lab-email',
      (event, m) => this.criticalResult(event, m),
    );
  }

  private async criticalResult(
    event: EventEnvelope<LabResultCritical>,
    m: EntityManager,
  ) {
    const r = event.payload;
    const doctor = await m.findOneBy(StaffContact, { staffId: r.orderedBy });
    const base = {
      kind: 'critical_lab_result',
      sourceEventId: event.id,
      recipientStaffId: r.orderedBy,
      patientId: r.patientId,
    };

    if (!doctor || !doctor.isActive) {
      emails.inc({ kind: 'critical_lab_result', result: 'recipient_unknown' });
      await m.insert(Notification, {
        ...base,
        status: 'failed',
        error: doctor ? 'recipient_inactive' : 'recipient_unknown',
      });
      this.logger.error(
        `critical lab result ${r.labResultId}: no active contact for doctor ${r.orderedBy}, NOT emailed`,
      );
      return;
    }

    const link = `${this.appUrl}/patients/${r.patientId}/lab-orders/${r.labOrderId}`;
    const messageId = await this.mailer.send(
      doctor.email,
      'Critical lab result: please review',
      [
        'A critical lab result was reported for one of your patients.',
        '',
        `Open it in the hospital app: ${link}`,
        '',
        'Please review and acknowledge it as soon as possible.',
        'This email intentionally contains no patient details.',
      ].join('\n'),
    );
    emails.inc({ kind: 'critical_lab_result', result: 'sent' });
    await m.insert(Notification, {
      ...base,
      status: 'sent',
      providerMessageId: messageId ?? null,
    });
    await this.audit.record(
      m,
      { ip: null, userAgent: null, requestId: event.requestId },
      {
        action: 'notification_sent',
        entityType: 'lab_result',
        entityId: r.labResultId,
        patientId: r.patientId,
        metadata: { kind: 'critical_lab_result', recipient: r.orderedBy },
      },
    );
  }
}
