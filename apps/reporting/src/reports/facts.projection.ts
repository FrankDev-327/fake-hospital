import { Injectable } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import {
  ADMISSION_CHANGED,
  ADMISSIONS_TOPIC,
  APPOINTMENT_CHANGED,
  APPOINTMENTS_TOPIC,
  DIAGNOSIS_RECORDED,
  DIAGNOSIS_STATS_TOPIC,
  LAB_RESULT_CRITICAL,
  LAB_TOPIC,
  WARD_CHANGED,
  WARDS_TOPIC,
} from '@hospital/contracts';
import type {
  AdmissionChanged,
  AppointmentChanged,
  DiagnosisRecorded,
  LabResultCritical,
  WardChanged,
} from '@hospital/contracts';
import { EventConsumer } from '@hospital/events';

/**
 * Events -> facts. Patient ids arrive in some events (admission, appointment, lab) and are
 * DROPPED here: never written to this database.
 *
 * Rebuildable: the consumer starts from the beginning of each topic. The state topics
 * (wards, admissions, appointments, diagnosis stats) are compacted, so a new reporting database
 * can be rebuilt from them. clinical.lab is a plain topic (7 days): older critical results
 * can't be replayed (a backfill from clinical would be needed).
 */
@Injectable()
export class FactsProjection implements OnModuleInit {
  constructor(private readonly consumer: EventConsumer) {}

  onModuleInit() {
    this.consumer.on<WardChanged>(
      WARDS_TOPIC,
      WARD_CHANGED,
      'ward-facts',
      async (e, m) => {
        const w = e.payload;
        await m.query(
          `INSERT INTO wards (ward_id, code, name, active_beds, event_at) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (ward_id) DO UPDATE
           SET code = EXCLUDED.code, name = EXCLUDED.name, active_beds = EXCLUDED.active_beds, event_at = EXCLUDED.event_at
         WHERE wards.event_at <= EXCLUDED.event_at`,
          [w.wardId, w.code, w.name, w.activeBeds, e.occurredAt],
        );
      },
    );

    this.consumer.on<AdmissionChanged>(
      ADMISSIONS_TOPIC,
      ADMISSION_CHANGED,
      'admission-facts',
      async (e, m) => {
        const a = e.payload; // a.patientId deliberately not used
        await m.query(
          `INSERT INTO admission_facts (admission_id, ward_id, status, admitted_at, discharged_at, version)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (admission_id) DO UPDATE
           SET ward_id = COALESCE(EXCLUDED.ward_id, admission_facts.ward_id), -- keep the last ward after discharge
               status = EXCLUDED.status, admitted_at = EXCLUDED.admitted_at,
               discharged_at = EXCLUDED.discharged_at, version = EXCLUDED.version
         WHERE admission_facts.version < EXCLUDED.version`,
          [
            a.admissionId,
            a.ward?.id ?? null,
            a.status,
            a.admittedAt,
            a.dischargedAt,
            a.version,
          ],
        );
      },
    );

    this.consumer.on<AppointmentChanged>(
      APPOINTMENTS_TOPIC,
      APPOINTMENT_CHANGED,
      'appointment-facts',
      async (e, m) => {
        const a = e.payload; // a.patientId deliberately not used
        await m.query(
          `INSERT INTO appointment_facts (appointment_id, doctor_id, starts_at, visit_type, status, version)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (appointment_id) DO UPDATE
           SET doctor_id = EXCLUDED.doctor_id, starts_at = EXCLUDED.starts_at,
               visit_type = EXCLUDED.visit_type, status = EXCLUDED.status, version = EXCLUDED.version
         WHERE appointment_facts.version < EXCLUDED.version`,
          [
            a.appointmentId,
            a.doctorId,
            a.startsAt,
            a.visitType,
            a.status,
            a.version,
          ],
        );
      },
    );

    this.consumer.on<LabResultCritical>(
      LAB_TOPIC,
      LAB_RESULT_CRITICAL,
      'critical-facts',
      async (e, m) => {
        const r = e.payload; // r.patientId, r.orderedBy deliberately not used
        await m.query(
          `INSERT INTO critical_result_facts (lab_result_id, test_code, flag, flagged_at)
         VALUES ($1, $2, $3, $4) ON CONFLICT (lab_result_id) DO NOTHING`,
          [r.labResultId, r.testCode, r.flag, e.occurredAt],
        );
      },
    );

    this.consumer.on<DiagnosisRecorded>(
      DIAGNOSIS_STATS_TOPIC,
      DIAGNOSIS_RECORDED,
      'diagnosis-facts',
      async (e, m) => {
        const d = e.payload;
        await m.query(
          `INSERT INTO diagnosis_facts (diagnosis_id, replaces_id, icd10_code, rank, status, diagnosed_at)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (diagnosis_id) DO NOTHING`,
          [
            d.diagnosisId,
            d.replacesId,
            d.icd10Code,
            d.rank,
            d.status,
            d.diagnosedAt,
          ],
        );
      },
    );
  }
}
