import { Check, Column, Entity, Index, PrimaryColumn } from 'typeorm';
import { CreateDateColumn, UpdateDateColumn, VersionColumn } from 'typeorm';

export const ENCOUNTER_TYPES = [
  'outpatient',
  'emergency',
  'inpatient',
] as const;
export type EncounterType = (typeof ENCOUNTER_TYPES)[number];
export const ENCOUNTER_STATUSES = [
  'in_progress',
  'finished',
  'cancelled',
] as const;
export type EncounterStatus = (typeof ENCOUNTER_STATUSES)[number];

/**
 * A visit: everything recorded about a patient happens inside one (notes, diagnoses).
 * The id is made by the app (uuidv7) because the encrypted reason is bound to it.
 * doctorId = attending doctor (staff lives in identity, no FK).
 */
@Entity('encounters')
@Check(
  'CHK_encounters_type',
  `"type" IN ('outpatient', 'emergency', 'inpatient')`,
)
@Check(
  'CHK_encounters_status',
  `"status" IN ('in_progress', 'finished', 'cancelled')`,
)
@Check(
  'CHK_encounters_period',
  '"ended_at" IS NULL OR "ended_at" >= "started_at"',
)
@Check(
  'CHK_encounters_ended_when_closed',
  `("status" = 'in_progress') = ("ended_at" IS NULL)`,
)
@Index('IDX_encounters_patient_id_started_at', ['patientId', 'startedAt'])
@Index('IDX_encounters_doctor_id_open', ['doctorId'], {
  where: `"status" = 'in_progress'`,
})
export class Encounter {
  @PrimaryColumn('uuid')
  id: string;

  @Column('uuid')
  patientId: string;

  @Column('uuid')
  doctorId: string;

  @Column({ type: 'uuid', nullable: true })
  departmentId: string | null;

  @Column('text')
  type: EncounterType;

  @Column({ type: 'text', default: 'in_progress' })
  status: EncounterStatus;

  /** Reason for the visit, encrypted with the patient's key. */
  @Column({ type: 'bytea', nullable: true })
  reasonEnc: Buffer | null;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  startedAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  endedAt: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;

  @VersionColumn({ type: 'int' })
  version: number;
}
