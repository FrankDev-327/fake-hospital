import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import type { Relation } from 'typeorm';
import { Prescription } from './prescription.entity.js';

export const ADMINISTRATION_STATUSES = ['given', 'skipped', 'refused'] as const;
export type AdministrationStatus = (typeof ADMINISTRATION_STATUSES)[number];

/**
 * One row per dose actually given, skipped or refused: the digital MAR. A fact, not a plan,
 * so the table is append-only (DB trigger). A wrongly recorded dose is corrected later with a
 * correction row (not built yet), never by editing this one.
 *
 * idempotencyKey: made by the nurse's device per tap. A double tap or a retried request with
 * the same key records ONE dose (unique index) and returns the first one.
 */
@Entity('medication_administrations')
@Check(
  'CHK_medication_administrations_status',
  `"status" IN ('given', 'skipped', 'refused')`,
)
@Check(
  'CHK_medication_administrations_dose',
  `("status" = 'given') = ("dose_amount" IS NOT NULL AND "dose_unit" IS NOT NULL)`,
)
@Check(
  'CHK_medication_administrations_dose_amount',
  '"dose_amount" IS NULL OR "dose_amount" > 0',
)
@Check(
  'CHK_medication_administrations_note',
  `"status" = 'given' OR "note_enc" IS NOT NULL`,
)
@Index('UQ_medication_administrations_idempotency_key', ['idempotencyKey'], {
  unique: true,
})
@Index('IDX_medication_administrations_prescription_time', [
  'prescriptionId',
  'administeredAt',
])
@Index('IDX_medication_administrations_patient_id', ['patientId'])
export class MedicationAdministration {
  @PrimaryColumn('uuid')
  id: string;

  @Column('uuid')
  prescriptionId: string;

  @ManyToOne(() => Prescription, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'prescription_id' })
  prescription: Relation<Prescription>;

  @Column('uuid')
  patientId: string;

  @Column('uuid')
  administeredBy: string;

  @Column('text')
  status: AdministrationStatus;

  @Column({ type: 'numeric', precision: 10, scale: 3, nullable: true })
  doseAmount: string | null;

  @Column({ type: 'text', nullable: true })
  doseUnit: string | null;

  /** The planned time this dose belongs to, when the nurse picks one from the schedule. */
  @Column({ type: 'timestamptz', nullable: true })
  scheduledFor: Date | null;

  @Column('timestamptz')
  administeredAt: Date;

  /** Why skipped/refused, or why the dose differs/is early. Encrypted. Required unless given. */
  @Column({ type: 'bytea', nullable: true })
  noteEnc: Buffer | null;

  @Column('uuid')
  idempotencyKey: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
