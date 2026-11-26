import { Injectable } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import {
  ACCESS_TOPIC,
  DOCTOR_NURSE_CHANGED,
  DOCTOR_PATIENT_CHANGED,
  NURSE_PATIENT_CHANGED,
} from '@hospital/contracts';
import type {
  DoctorNurseChanged,
  DoctorPatientChanged,
  NursePatientChanged,
} from '@hospital/contracts';
import { EventConsumer } from '@hospital/events';
import { AccessCache } from './access-cache.js';

/**
 * Keeps access_doctor_patient / access_doctor_nurse / access_nurse_patient in sync with identity.
 *
 * Upsert by assignment id with the full state from the event. The WHERE on the update makes
 * an older event (e.g. a redelivery after a newer one) a no-op, so the copy never goes back
 * in time. Each event is also deduped by EventConsumer (processed_events).
 */
@Injectable()
export class AccessProjection implements OnModuleInit {
  constructor(
    private readonly consumer: EventConsumer,
    private readonly cache: AccessCache,
  ) {}

  onModuleInit() {
    this.consumer.on<DoctorPatientChanged>(
      ACCESS_TOPIC,
      DOCTOR_PATIENT_CHANGED,
      'access-doctor-patient',
      async (event, m) => {
        await m.query(
          `INSERT INTO access_doctor_patient (assignment_id, patient_id, doctor_id, kind, starts_at, ends_at, event_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (assignment_id) DO UPDATE
             SET patient_id = EXCLUDED.patient_id, doctor_id = EXCLUDED.doctor_id, kind = EXCLUDED.kind,
                 starts_at = EXCLUDED.starts_at, ends_at = EXCLUDED.ends_at, event_at = EXCLUDED.event_at
           WHERE access_doctor_patient.event_at <= EXCLUDED.event_at`,
          [
            event.payload.assignmentId,
            event.payload.patientId,
            event.payload.doctorId,
            event.payload.kind,
            event.payload.startsAt,
            event.payload.endsAt,
            event.occurredAt,
          ],
        );
        // a handover / end must apply at once, not after the cache TTL
        await this.cache.forget(event.payload.patientId);
      },
    );

    this.consumer.on<DoctorNurseChanged>(
      ACCESS_TOPIC,
      DOCTOR_NURSE_CHANGED,
      'access-doctor-nurse',
      async (event, m) => {
        await m.query(
          `INSERT INTO access_doctor_nurse (assignment_id, doctor_id, nurse_id, starts_at, ends_at, event_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (assignment_id) DO UPDATE
             SET doctor_id = EXCLUDED.doctor_id, nurse_id = EXCLUDED.nurse_id,
                 starts_at = EXCLUDED.starts_at, ends_at = EXCLUDED.ends_at, event_at = EXCLUDED.event_at
           WHERE access_doctor_nurse.event_at <= EXCLUDED.event_at`,
          [
            event.payload.assignmentId,
            event.payload.doctorId,
            event.payload.nurseId,
            event.payload.startsAt,
            event.payload.endsAt,
            event.occurredAt,
          ],
        );
      },
    );
    this.consumer.on<NursePatientChanged>(
      ACCESS_TOPIC,
      NURSE_PATIENT_CHANGED,
      'access-nurse-patient',
      async (event, m) => {
        await m.query(
          `INSERT INTO access_nurse_patient (assignment_id, patient_id, nurse_id, kind, starts_at, ends_at, event_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (assignment_id) DO UPDATE
             SET patient_id = EXCLUDED.patient_id, nurse_id = EXCLUDED.nurse_id, kind = EXCLUDED.kind,
                 starts_at = EXCLUDED.starts_at, ends_at = EXCLUDED.ends_at, event_at = EXCLUDED.event_at
           WHERE access_nurse_patient.event_at <= EXCLUDED.event_at`,
          [
            event.payload.assignmentId,
            event.payload.patientId,
            event.payload.nurseId,
            event.payload.kind,
            event.payload.startsAt,
            event.payload.endsAt,
            event.occurredAt,
          ],
        );
        await this.cache.forget(event.payload.patientId);
      },
    );
  }
}
