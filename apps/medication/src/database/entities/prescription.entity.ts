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
import { UpdateDateColumn, VersionColumn } from 'typeorm';
import type { Relation } from 'typeorm';
import { Medication } from './medication.entity.js';

export const DOSE_UNITS = [
  'mg',
  'g',
  'mcg',
  'ml',
  'IU',
  'U',
  'tablet',
  'capsule',
  'drop',
  'puff',
] as const;
export type DoseUnit = (typeof DOSE_UNITS)[number];
export const ROUTES = [
  'oral',
  'iv',
  'im',
  'sc',
  'topical',
  'inhaled',
  'rectal',
  'sublingual',
] as const;
export type Route = (typeof ROUTES)[number];
export const PRESCRIPTION_STATUSES = [
  'active',
  'stopped',
  'entered_in_error',
] as const;
export type PrescriptionStatus = (typeof PRESCRIPTION_STATUSES)[number];

/**
 * A doctor's medication order. The order itself never changes (DB trigger): a different dose
 * is a stop + a new prescription, so what was ordered when stays clear. Only the status moves:
 * active -> stopped (by a doctor, with reason) or entered_in_error (by the prescriber, before
 * any dose was given). An active prescription past its endsAt is simply over (no status change
 * needed, the "current" check looks at endsAt).
 *
 * encounterId: the visit it was ordered in (clinical service; checked against the local copy).
 */
@Entity('prescriptions')
@Check('CHK_prescriptions_dose_amount', '"dose_amount" > 0')
@Check(
  'CHK_prescriptions_dose_unit',
  `"dose_unit" IN (${DOSE_UNITS.map((u) => `'${u}'`).join(', ')})`,
)
@Check(
  'CHK_prescriptions_route',
  `"route" IN (${ROUTES.map((r) => `'${r}'`).join(', ')})`,
)
@Check(
  'CHK_prescriptions_status',
  `"status" IN ('active', 'stopped', 'entered_in_error')`,
)
@Check(
  'CHK_prescriptions_interval',
  '"interval_hours" IS NULL OR "interval_hours" BETWEEN 1 AND 168',
)
@Check(
  'CHK_prescriptions_schedule',
  '"as_needed" OR "interval_hours" IS NOT NULL',
)
@Check(
  'CHK_prescriptions_period',
  '"ends_at" IS NULL OR "ends_at" > "starts_at"',
)
@Check(
  'CHK_prescriptions_stopped',
  `("status" = 'active') = ("stopped_at" IS NULL AND "stopped_by" IS NULL AND "stop_reason" IS NULL)`,
)
@Index('IDX_prescriptions_patient_id_active', ['patientId'], {
  where: `"status" = 'active'`,
})
@Index('IDX_prescriptions_encounter_id', ['encounterId'])
export class Prescription {
  @PrimaryColumn('uuid')
  id: string;

  @Column('uuid')
  encounterId: string;

  @Column('uuid')
  patientId: string;

  @Column('uuid')
  medicationId: string;

  @ManyToOne(() => Medication, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'medication_id' })
  medication: Relation<Medication>;

  @Column('uuid')
  prescribedBy: string;

  @Column({ type: 'numeric', precision: 10, scale: 3 })
  doseAmount: string; // numeric comes back as string: no float rounding on doses

  @Column('text')
  doseUnit: DoseUnit;

  @Column('text')
  route: Route;

  /** Every N hours; null only for as-needed. */
  @Column({ type: 'int', nullable: true })
  intervalHours: number | null;

  @Column({ type: 'boolean', default: false })
  asNeeded: boolean;

  /** Free text, encrypted with the patient's key. */
  @Column({ type: 'bytea', nullable: true })
  instructionsEnc: Buffer | null;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  startsAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  endsAt: Date | null;

  @Column({ type: 'text', default: 'active' })
  status: PrescriptionStatus;

  /** Set when the doctor prescribed despite a blocking check (allergy match, stale allergy data). */
  @Column({ type: 'text', nullable: true })
  overrideReason: string | null;

  @Column({ type: 'uuid', nullable: true })
  stoppedBy: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  stoppedAt: Date | null;

  /** Why stopped, or why entered in error. */
  @Column({ type: 'text', nullable: true })
  stopReason: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;

  @VersionColumn({ type: 'int' })
  version: number;
}
