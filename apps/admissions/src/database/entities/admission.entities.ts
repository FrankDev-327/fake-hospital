import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import type { Relation } from 'typeorm';
import type { AdmissionStatus, EncounterChanged } from '@hospital/contracts';
import { Bed } from './ward.entities.js';

/**
 * An inpatient stay: active -> discharging (saga running) -> discharged. One open admission per
 * patient (partial unique index). encounterId = the inpatient visit in clinical (also unique:
 * one admission per visit).
 */
@Entity('admissions')
@Check(
  'CHK_admissions_status',
  `"status" IN ('active', 'discharging', 'discharged')`,
)
@Check(
  'CHK_admissions_discharged_at',
  `("status" = 'discharged') = ("discharged_at" IS NOT NULL)`,
)
@Index('UQ_admissions_patient_open', ['patientId'], {
  unique: true,
  where: `"status" IN ('active', 'discharging')`,
})
@Index('UQ_admissions_encounter_id', ['encounterId'], { unique: true })
export class Admission {
  @PrimaryColumn({ type: 'uuid', default: () => 'uuidv7()' })
  id: string;

  @Column('uuid')
  patientId: string;

  @Column('uuid')
  encounterId: string;

  @Column({ type: 'text', default: 'active' })
  status: AdmissionStatus;

  @Column('uuid')
  admittedBy: string;

  @CreateDateColumn({ type: 'timestamptz' })
  admittedAt: Date;

  @Column({ type: 'uuid', nullable: true })
  dischargeRequestedBy: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  dischargeRequestedAt: Date | null;

  /** Why the last discharge attempt was refused (e.g. unsigned_notes), for the doctor to fix. */
  @Column({ type: 'text', nullable: true })
  dischargeFailure: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  dischargedAt: Date | null;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;

  @VersionColumn({ type: 'int' })
  version: number;
}

/**
 * Who lies in which bed, when. A transfer ends one stay and starts the next at the same instant.
 * Two partial unique indexes make the bed rules database facts:
 *   - one current stay per BED: two patients can never be put in the same bed
 *   - one current stay per ADMISSION: a patient is never in two beds
 */
@Entity('bed_stays')
@Check('CHK_bed_stays_period', '"ends_at" IS NULL OR "ends_at" >= "starts_at"')
@Index('UQ_bed_stays_bed_current', ['bedId'], {
  unique: true,
  where: '"ends_at" IS NULL',
})
@Index('UQ_bed_stays_admission_current', ['admissionId'], {
  unique: true,
  where: '"ends_at" IS NULL',
})
@Index('IDX_bed_stays_admission_id', ['admissionId'])
export class BedStay {
  @PrimaryColumn({ type: 'uuid', default: () => 'uuidv7()' })
  id: string;

  @Column('uuid')
  admissionId: string;

  @ManyToOne(() => Admission, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'admission_id' })
  admission: Relation<Admission>;

  @Column('uuid')
  bedId: string;

  @ManyToOne(() => Bed, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'bed_id' })
  bed: Relation<Bed>;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  startsAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  endsAt: Date | null;

  @Column('uuid')
  movedBy: string;

  /** Short, plain (e.g. "isolation", "closer to the nurses' station"). */
  @Column({ type: 'text', nullable: true })
  reason: string | null;
}

export const DISCHARGE_STEPS = ['close_encounter', 'stop_medication'] as const;
export type DischargeStepStatus =
  'waiting' | 'pending' | 'done' | 'failed' | 'timed_out';
export type DischargeStep = (typeof DISCHARGE_STEPS)[number];

/** Saga progress per discharge attempt, so the UI (and support) can see where it is. */
@Entity('discharge_steps')
@Check(
  'CHK_discharge_steps_step',
  `"step" IN ('close_encounter', 'stop_medication')`,
)
@Check(
  'CHK_discharge_steps_status',
  `"status" IN ('waiting', 'pending', 'done', 'failed', 'timed_out')`,
)
export class DischargeStepRow {
  @PrimaryColumn('uuid')
  admissionId: string;

  @ManyToOne(() => Admission, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'admission_id' })
  admission: Relation<Admission>;

  @PrimaryColumn('text')
  step: DischargeStep;

  /**
   * waiting: not sent yet (an earlier step must finish first)
   * pending: command sent, waiting for the reply (its clock: updatedAt)
   * timed_out: no reply for 10 min; a late reply is still accepted, or a doctor retries
   */
  @Column('text')
  status: DischargeStepStatus;

  @Column({ type: 'text', nullable: true })
  detail: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}

/** Visits from clinical's encounter.changed: admitting needs an open inpatient visit. */
@Entity('encounter_copy')
@Index('IDX_encounter_copy_patient_id', ['patientId'])
export class EncounterCopy {
  @PrimaryColumn('uuid')
  encounterId: string;

  @Column('uuid')
  patientId: string;

  @Column('text')
  type: EncounterChanged['type'];

  @Column('text')
  status: EncounterChanged['status'];

  @Column('int')
  version: number;
}
