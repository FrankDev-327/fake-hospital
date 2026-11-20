import { Check, Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import type { Relation } from 'typeorm';
import { BaseRow } from '@hospital/db';
import { Patient } from './patient.entity.js';

/**
 * - data_processing: GDPR consent for processing beyond what the law already requires
 * - email_documents: the patient may send documents by email (email intake, slice 8)
 * - no_visitor_disclosure: "don't tell anyone I'm here"; visitor lookup skips this patient
 */
export const CONSENT_TYPES = [
  'data_processing',
  'email_documents',
  'no_visitor_disclosure',
] as const;
export type ConsentType = (typeof CONSENT_TYPES)[number];

/** Granted until revoked. Never deleted or edited: revoking sets revokedAt (history stays). */
@Entity('consents')
@Check(
  'CHK_consents_type',
  `"type" IN ('data_processing', 'email_documents', 'no_visitor_disclosure')`,
)
@Check(
  'CHK_consents_period',
  '"revoked_at" IS NULL OR "revoked_at" >= "granted_at"',
)
@Index('UQ_consents_active', ['patientId', 'type'], {
  unique: true,
  where: '"revoked_at" IS NULL',
})
export class Consent extends BaseRow {
  @Index('IDX_consents_patient_id')
  @Column('uuid')
  patientId: string;

  @ManyToOne(() => Patient, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'patient_id' })
  patient: Relation<Patient>;

  @Column('text')
  type: ConsentType;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  grantedAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  revokedAt: Date | null;

  /** Signed consent form (documents service), when there is one. */
  @Column({ type: 'uuid', nullable: true })
  documentId: string | null;

  @Column('uuid')
  recordedBy: string;
}
