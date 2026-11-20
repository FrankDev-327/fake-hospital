import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
} from 'typeorm';
import {
  JoinColumn,
  ManyToOne,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import type { Relation } from 'typeorm';
import { Encounter } from './encounter.entity.js';

export const NOTE_TYPES = [
  'soap',
  'nursing',
  'procedure',
  'discharge',
] as const;
export type NoteType = (typeof NOTE_TYPES)[number];
export const NOTE_STATUSES = [
  'draft',
  'signed',
  'amended',
  'entered_in_error',
] as const;
export type NoteStatus = (typeof NOTE_STATUSES)[number];

/**
 * A clinical note.
 *   draft: only the author sees and edits it
 *   signed: final. The text can never change again (DB trigger, not just the code)
 *   amended: a later note (amendsId -> this one) corrects it; this one stays readable
 *   entered_in_error: written on the wrong patient etc.; stays, marked, with the reason
 * The only change the trigger allows after signing is status signed -> amended / entered_in_error.
 */
@Entity('clinical_notes')
@Check(
  'CHK_clinical_notes_type',
  `"type" IN ('soap', 'nursing', 'procedure', 'discharge')`,
)
@Check(
  'CHK_clinical_notes_status',
  `"status" IN ('draft', 'signed', 'amended', 'entered_in_error')`,
)
@Check(
  'CHK_clinical_notes_signed_at',
  `("status" = 'draft') = ("signed_at" IS NULL)`,
)
@Check(
  'CHK_clinical_notes_amend_reason',
  '"amends_id" IS NULL OR "amend_reason" IS NOT NULL',
)
@Check(
  'CHK_clinical_notes_error_reason',
  `"status" <> 'entered_in_error' OR "error_reason" IS NOT NULL`,
)
@Index('IDX_clinical_notes_patient_id_created_at', ['patientId', 'createdAt'])
@Index('IDX_clinical_notes_encounter_id', ['encounterId'])
@Index('UQ_clinical_notes_amends_id', ['amendsId'], {
  unique: true,
  where: '"amends_id" IS NOT NULL',
})
export class ClinicalNote {
  @PrimaryColumn('uuid')
  id: string;

  @Column('uuid')
  encounterId: string;

  @ManyToOne(() => Encounter, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'encounter_id' })
  encounter: Relation<Encounter>;

  @Column('uuid')
  patientId: string;

  @Column('uuid')
  authorId: string;

  @Column('text')
  type: NoteType;

  @Column({ type: 'text', default: 'draft' })
  status: NoteStatus;

  /** Encrypted with the patient's key, bound to this note's id. */
  @Column('bytea')
  bodyEnc: Buffer;

  @Column({ type: 'uuid', nullable: true })
  amendsId: string | null;

  @ManyToOne(() => ClinicalNote, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({ name: 'amends_id' })
  amends: Relation<ClinicalNote> | null;

  /** Plain, short: why the earlier note is corrected. No clinical detail here. */
  @Column({ type: 'text', nullable: true })
  amendReason: string | null;

  @Column({ type: 'text', nullable: true })
  errorReason: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  signedAt: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;

  @VersionColumn({ type: 'int' })
  version: number;
}
