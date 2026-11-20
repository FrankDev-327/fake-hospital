import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
} from 'typeorm';
import { UpdateDateColumn, VersionColumn } from 'typeorm';
import type { AllergySeverity, AllergyStatus } from '@hospital/contracts';

export const ALLERGY_SEVERITIES = ['mild', 'moderate', 'severe'] as const;
export const ALLERGY_STATUSES = [
  'active',
  'inactive',
  'entered_in_error',
] as const;

/**
 * substance and reaction are free text, encrypted. atcCode is plain on purpose: it's what the
 * medication service matches prescriptions against (published in allergy.changed events).
 * Never deleted: wrong entries become entered_in_error, no longer relevant ones inactive.
 */
@Entity('allergies')
@Check('CHK_allergies_severity', `"severity" IN ('mild', 'moderate', 'severe')`)
@Check(
  'CHK_allergies_status',
  `"status" IN ('active', 'inactive', 'entered_in_error')`,
)
@Check(
  'CHK_allergies_atc_code',
  `"atc_code" IS NULL OR "atc_code" ~ '^[A-Z][0-9]{2}([A-Z]([A-Z]([0-9]{2})?)?)?$'`,
)
@Index('IDX_allergies_patient_id', ['patientId'])
export class Allergy {
  @PrimaryColumn('uuid')
  id: string;

  @Column('uuid')
  patientId: string;

  @Column('bytea')
  substanceEnc: Buffer;

  @Column({ type: 'text', nullable: true })
  atcCode: string | null;

  @Column({ type: 'bytea', nullable: true })
  reactionEnc: Buffer | null;

  @Column('text')
  severity: AllergySeverity;

  @Column({ type: 'text', default: 'active' })
  status: AllergyStatus;

  @Column('uuid')
  recordedBy: string;

  @CreateDateColumn({ type: 'timestamptz' })
  recordedAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;

  @VersionColumn({ type: 'int' })
  version: number;
}
