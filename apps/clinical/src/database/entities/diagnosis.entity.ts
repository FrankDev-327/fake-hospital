import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
} from 'typeorm';
import { JoinColumn, ManyToOne } from 'typeorm';
import type { Relation } from 'typeorm';
import { Encounter } from './encounter.entity.js';
import { Icd10Code } from './icd10-code.entity.js';

export const DIAGNOSIS_RANKS = ['primary', 'secondary'] as const;
export type DiagnosisRank = (typeof DIAGNOSIS_RANKS)[number];
export const DIAGNOSIS_STATUSES = [
  'provisional',
  'confirmed',
  'resolved',
  'entered_in_error',
] as const;
export type DiagnosisStatus = (typeof DIAGNOSIS_STATUSES)[number];

/**
 * Append-only (a DB trigger rejects UPDATE and DELETE). A change (confirmed, resolved, other
 * code, entered in error) is a NEW row with replacesId pointing at the old one, so the full
 * history of what was believed when stays. "Current" diagnoses = rows nobody replaces.
 * A row can be replaced only once (unique replaces_id), so the history is a straight line.
 */
@Entity('diagnoses')
@Check('CHK_diagnoses_rank', `"rank" IN ('primary', 'secondary')`)
@Check(
  'CHK_diagnoses_status',
  `"status" IN ('provisional', 'confirmed', 'resolved', 'entered_in_error')`,
)
@Index('IDX_diagnoses_patient_id', ['patientId'])
@Index('IDX_diagnoses_encounter_id', ['encounterId'])
@Index('UQ_diagnoses_replaces_id', ['replacesId'], {
  unique: true,
  where: '"replaces_id" IS NOT NULL',
})
export class Diagnosis {
  @PrimaryColumn('uuid')
  id: string;

  @Column('uuid')
  encounterId: string;

  @ManyToOne(() => Encounter, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'encounter_id' })
  encounter: Relation<Encounter>;

  /** Copied from the encounter, for "all diagnoses of this patient" without a join. */
  @Column('uuid')
  patientId: string;

  @Column('text')
  icd10Code: string;

  @ManyToOne(() => Icd10Code, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'icd10_code', referencedColumnName: 'code' })
  icd10: Relation<Icd10Code>;

  @Column('text')
  rank: DiagnosisRank;

  @Column('text')
  status: DiagnosisStatus;

  @Column({ type: 'bytea', nullable: true })
  noteEnc: Buffer | null;

  @Column({ type: 'uuid', nullable: true })
  replacesId: string | null;

  @ManyToOne(() => Diagnosis, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({ name: 'replaces_id' })
  replaces: Relation<Diagnosis> | null;

  @Column('uuid')
  diagnosedBy: string;

  @CreateDateColumn({ type: 'timestamptz' })
  diagnosedAt: Date;
}
