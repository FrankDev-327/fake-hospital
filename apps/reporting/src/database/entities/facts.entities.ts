import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

/**
 * The reporting read model (CQRS): built only from other services' events, never queried by
 * them, so a heavy report can't slow down a clinical database.
 *
 * PRIVACY RULE of this database: no patient ids, no names, no free text. Rows are facts about
 * admissions, appointments, results and diagnoses, not about people. A leak of this database
 * says "ward INT-2 had 31 admissions in November", not who.
 * Each row keeps the latest version seen; older events don't overwrite newer ones.
 */

@Entity('wards')
export class WardFact {
  @PrimaryColumn('uuid')
  wardId: string;

  @Column('text')
  code: string;

  @Column('text')
  name: string;

  @Column('int')
  activeBeds: number;

  @Column('timestamptz')
  eventAt: Date;
}

/** One admission: where (last ward), when, status. NOT who. */
@Entity('admission_facts')
@Index('IDX_admission_facts_ward_status', ['wardId', 'status'])
@Index('IDX_admission_facts_admitted_at', ['admittedAt'])
@Index('IDX_admission_facts_discharged_at', ['dischargedAt'])
export class AdmissionFact {
  @PrimaryColumn('uuid')
  admissionId: string;

  /** The last ward the patient was in (kept when the discharge event no longer has a bed). */
  @Column({ type: 'uuid', nullable: true })
  wardId: string | null;

  @Column('text')
  status: string;

  @Column('timestamptz')
  admittedAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  dischargedAt: Date | null;

  @Column('int')
  version: number;
}

/** One appointment: doctor, time, type, status. NOT the patient. */
@Entity('appointment_facts')
@Index('IDX_appointment_facts_doctor_time', ['doctorId', 'startsAt'])
@Index('IDX_appointment_facts_time', ['startsAt'])
export class AppointmentFact {
  @PrimaryColumn('uuid')
  appointmentId: string;

  @Column('uuid')
  doctorId: string;

  @Column('timestamptz')
  startsAt: Date;

  @Column('text')
  visitType: string;

  @Column('text')
  status: string;

  @Column('int')
  version: number;
}

/** A critical lab result happened: test, flag, when. NOT the patient. */
@Entity('critical_result_facts')
@Index('IDX_critical_result_facts_time', ['flaggedAt'])
export class CriticalResultFact {
  @PrimaryColumn('uuid')
  labResultId: string;

  @Column('text')
  testCode: string;

  @Column('text')
  flag: string;

  @Column('timestamptz')
  flaggedAt: Date;
}

/** De-identified diagnosis facts (clinical's diagnosis.recorded). Revisions linked by replacesId. */
@Entity('diagnosis_facts')
@Index('IDX_diagnosis_facts_time', ['diagnosedAt'])
@Index('IDX_diagnosis_facts_replaces', ['replacesId'])
export class DiagnosisFact {
  @PrimaryColumn('uuid')
  diagnosisId: string;

  @Column({ type: 'uuid', nullable: true })
  replacesId: string | null;

  @Column('text')
  icd10Code: string;

  @Column('text')
  rank: string;

  @Column('text')
  status: string;

  @Column('timestamptz')
  diagnosedAt: Date;
}

/** A patient was registered (patient.registered). Keyed by the EVENT id: no patient id, no MRN. */
@Entity('registration_facts')
@Index('IDX_registration_facts_time', ['registeredAt'])
export class RegistrationFact {
  @PrimaryColumn('uuid')
  eventId: string;

  @Column('timestamptz')
  registeredAt: Date;
}

/** A baby born here: the baby's admission id, sex, time. NOT the baby or the mother. */
@Entity('birth_facts')
@Index('IDX_birth_facts_time', ['bornAt'])
export class BirthFact {
  @PrimaryColumn('uuid')
  admissionId: string;

  @Column('text')
  sex: string;

  @Column('timestamptz')
  bornAt: Date;
}

/** A dose given/skipped/refused: which catalog drug and when. NOT who got it, NOT the amount. */
@Entity('dose_facts')
@Index('IDX_dose_facts_time', ['administeredAt'])
export class DoseFact {
  @PrimaryColumn('uuid')
  administrationId: string;

  @Column('uuid')
  medicationId: string;

  @Column('text')
  medicationName: string;

  @Column('text')
  atcCode: string;

  @Column('text')
  status: string;

  @Column('timestamptz')
  administeredAt: Date;
}

/**
 * Age GROUP of the patient at admission (from patients, or '0-1' from a birth). A separate
 * table because it can arrive before or after the admission's own facts.
 */
@Entity('admission_age_facts')
export class AdmissionAgeFact {
  @PrimaryColumn('uuid')
  admissionId: string;

  @Column('text')
  ageGroup: string;
}

export const FACT_ENTITIES = [
  WardFact,
  AdmissionFact,
  AppointmentFact,
  CriticalResultFact,
  DiagnosisFact,
  RegistrationFact,
  BirthFact,
  DoseFact,
  AdmissionAgeFact,
];
