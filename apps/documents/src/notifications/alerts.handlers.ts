import { Injectable } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import {
  APPOINTMENT_CHANGED,
  APPOINTMENTS_TOPIC,
  LAB_RESULT_ACKNOWLEDGED,
  LAB_RESULT_CRITICAL,
  LAB_TOPIC,
} from '@hospital/contracts';
import type {
  AppointmentChanged,
  LabResultAcknowledged,
  LabResultCritical,
} from '@hospital/contracts';
import { EventConsumer } from '@hospital/events';

export const FIRST_ESCALATION_MINUTES = 15;

/**
 * Keeps the escalation and reminder tables current from events:
 *   lab_result.critical     -> a critical alert, first escalation due in 15 min
 *   lab_result.acknowledged -> alert closed (no more emails)
 *   appointment.changed     -> reminder row; cancelled/other -> reminder not needed
 * (The first email to the ordering doctor is sent by NotificationsHandlers, as before.)
 */
@Injectable()
export class AlertsHandlers implements OnModuleInit {
  constructor(private readonly consumer: EventConsumer) {}

  onModuleInit() {
    this.consumer.on<LabResultCritical>(
      LAB_TOPIC,
      LAB_RESULT_CRITICAL,
      'critical-alert',
      async (e, m) => {
        const r = e.payload;
        await m.query(
          `INSERT INTO critical_alerts (lab_result_id, patient_id, lab_order_id, ordered_by, next_escalation_at)
         VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))
         ON CONFLICT (lab_result_id) DO NOTHING`,
          [
            r.labResultId,
            r.patientId,
            r.labOrderId,
            r.orderedBy,
            FIRST_ESCALATION_MINUTES,
          ],
        );
      },
    );

    this.consumer.on<LabResultAcknowledged>(
      LAB_TOPIC,
      LAB_RESULT_ACKNOWLEDGED,
      'critical-alert-ack',
      async (e, m) => {
        // if the ack arrives before the alert row (different consumers), store it as acknowledged
        await m.query(
          `UPDATE critical_alerts SET acknowledged_at = $2, next_escalation_at = NULL
          WHERE lab_result_id = $1 AND acknowledged_at IS NULL`,
          [e.payload.labResultId, e.occurredAt],
        );
      },
    );

    this.consumer.on<AppointmentChanged>(
      APPOINTMENTS_TOPIC,
      APPOINTMENT_CHANGED,
      'appointment-reminder',
      async (e, m) => {
        const a = e.payload;
        await m.query(
          `INSERT INTO appointment_reminders (appointment_id, patient_id, starts_at, appointment_status, status, version)
         VALUES ($1, $2, $3, $4, CASE WHEN $4 = 'booked' THEN 'pending' ELSE 'not_needed' END, $5)
         ON CONFLICT (appointment_id) DO UPDATE
           SET starts_at = EXCLUDED.starts_at, appointment_status = EXCLUDED.appointment_status,
               version = EXCLUDED.version,
               status = CASE
                 WHEN appointment_reminders.status = 'pending' AND EXCLUDED.appointment_status <> 'booked' THEN 'not_needed'
                 ELSE appointment_reminders.status END
         WHERE appointment_reminders.version < EXCLUDED.version`,
          [a.appointmentId, a.patientId, a.startsAt, a.status, a.version],
        );
      },
    );
  }
}
