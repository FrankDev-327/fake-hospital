import { Injectable } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import {
  ADMISSION_AGE_RECORDED,
  ADMISSION_CHANGED,
  ADMISSION_STATS_TOPIC,
  ADMISSIONS_TOPIC,
  APPOINTMENT_CHANGED,
  APPOINTMENTS_TOPIC,
  BIRTH_RECORDED,
  BIRTH_STATS_TOPIC,
  DIAGNOSIS_RECORDED,
  DIAGNOSIS_STATS_TOPIC,
  DOSE_RECORDED,
  DOSE_STATS_TOPIC,
  LAB_RESULT_CRITICAL,
  LAB_TOPIC,
  PATIENT_REGISTERED,
  PATIENTS_TOPIC,
  WARD_CHANGED,
  WARDS_TOPIC,
} from '@hospital/contracts';
import type {
  AdmissionAgeRecorded,
  AdmissionChanged,
  AppointmentChanged,
  BirthRecorded,
  DiagnosisRecorded,
  DoseRecorded,
  LabResultCritical,
  PatientRegistered,
  WardChanged,
} from '@hospital/contracts';
import { EventConsumer } from '@hospital/events';

/**
 * Events -> facts. Patient ids arrive in some events (admission, appointment, lab, patient
 * registered) and are DROPPED here: never written to this database.
 *
 * Rebuildable: the consumer starts from the beginning of each topic. The state topics
 * (wards, admissions, appointments, diagnosis stats) are compacted, so a new reporting database
 * can be rebuilt from them. clinical.lab is a plain topic (7 days): older critical results
 * can't be replayed (a backfill from clinical would be needed).
 * The stats topics (diagnosis, birth, dose, admission age) are compacted with one event per
 * key, so they replay whole. patients.patient is compacted by patient id: fine while
 * patient.registered is the only event type on it.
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

    // ---- facts for the per-day charts (trends, top medicines) ----

    this.consumer.on<PatientRegistered>(
      PATIENTS_TOPIC,
      PATIENT_REGISTERED,
      'registration-facts',
      async (e, m) => {
        // e.payload (patient id, MRN) deliberately not used: only "one registration at T"
        await m.query(
          `INSERT INTO registration_facts (event_id, registered_at) VALUES ($1, $2)
         ON CONFLICT (event_id) DO NOTHING`,
          [e.id, e.occurredAt],
        );
      },
    );

    this.consumer.on<BirthRecorded>(
      BIRTH_STATS_TOPIC,
      BIRTH_RECORDED,
      'birth-facts',
      async (e, m) => {
        const b = e.payload;
        await m.query(
          `INSERT INTO birth_facts (admission_id, sex, born_at) VALUES ($1, $2, $3)
         ON CONFLICT (admission_id) DO NOTHING`,
          [b.admissionId, b.sex, b.bornAt],
        );
        // a baby's admission is always in the youngest group (patients can't tell yet:
        // the baby's record doesn't exist when its cot admission is made)
        await m.query(
          `INSERT INTO admission_age_facts (admission_id, age_group) VALUES ($1, '0-1')
         ON CONFLICT (admission_id) DO NOTHING`,
          [b.admissionId],
        );
      },
    );

    this.consumer.on<AdmissionAgeRecorded>(
      ADMISSION_STATS_TOPIC,
      ADMISSION_AGE_RECORDED,
      'admission-age-facts',
      async (e, m) => {
        const a = e.payload;
        await m.query(
          `INSERT INTO admission_age_facts (admission_id, age_group) VALUES ($1, $2)
         ON CONFLICT (admission_id) DO NOTHING`,
          [a.admissionId, a.ageGroup],
        );
      },
    );

    this.consumer.on<DoseRecorded>(
      DOSE_STATS_TOPIC,
      DOSE_RECORDED,
      'dose-facts',
      async (e, m) => {
        const d = e.payload;
        await m.query(
          `INSERT INTO dose_facts (administration_id, medication_id, medication_name, atc_code, status, administered_at)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (administration_id) DO NOTHING`,
          [
            d.administrationId,
            d.medicationId,
            d.medicationName,
            d.atcCode,
            d.status,
            d.administeredAt,
          ],
        );
      },
    );
  }
}
