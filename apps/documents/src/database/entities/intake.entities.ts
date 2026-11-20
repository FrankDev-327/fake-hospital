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
import { Document } from './document.entity.js';

export const INBOUND_STATUSES = [
  'matched',
  'needs_review',
  'rejected',
] as const;
export type InboundStatus = (typeof INBOUND_STATUSES)[number];

/**
 * One email received through the SendGrid Inbound Parse webhook.
 * Sender, subject and body are health-related personal data: encrypted with this email's own
 * data key (dek_enc), because at arrival we may not know whose email it is yet.
 * message_id_hash: SendGrid retries; the same email twice is stored once.
 *   matched: patient (+ doctor) found automatically, attachments are documents, OCR queued
 *   needs_review: reception decides (sender not verified, no/many matches, no consent...)
 *   rejected: nothing usable (no valid attachment) or reception rejected it
 */
@Entity('inbound_emails')
@Check(
  'CHK_inbound_emails_status',
  `"status" IN ('matched', 'needs_review', 'rejected')`,
)
@Check(
  'CHK_inbound_emails_matched',
  `"status" <> 'matched' OR "patient_id" IS NOT NULL`,
)
@Index('UQ_inbound_emails_message_id_hash', ['messageIdHash'], { unique: true })
@Index('IDX_inbound_emails_review', ['receivedAt'], {
  where: `"status" = 'needs_review'`,
})
@Index('IDX_inbound_emails_patient_id', ['patientId'])
export class InboundEmail {
  @PrimaryColumn('uuid')
  id: string;

  @Column('bytea')
  messageIdHash: Buffer;

  @Column('bytea')
  dekEnc: Buffer;

  @Column('bytea')
  fromEnc: Buffer;

  /** Our own address it was sent to (docs+<inbox code>@...): not personal data. */
  @Column('text')
  toAddress: string;

  @Column({ type: 'bytea', nullable: true })
  subjectEnc: Buffer | null;

  @Column({ type: 'bytea', nullable: true })
  bodyEnc: Buffer | null;

  /** SendGrid's SPF result and DKIM summary (sender authenticity). */
  @Column({ type: 'text', nullable: true })
  spf: string | null;

  @Column({ type: 'text', nullable: true })
  dkim: string | null;

  @Column('text')
  status: InboundStatus;

  /** Why it needs review / was rejected (code: sender_not_verified, sender_matches_many...). */
  @Column({ type: 'text', nullable: true })
  reason: string | null;

  @Column({ type: 'uuid', nullable: true })
  patientId: string | null;

  /** The doctor who reviews its findings. */
  @Column({ type: 'uuid', nullable: true })
  doctorId: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  receivedAt: Date;

  @Column({ type: 'uuid', nullable: true })
  resolvedBy: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  resolvedAt: Date | null;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;

  @VersionColumn({ type: 'int' })
  version: number;
}

/**
 * An attachment. Accepted ones (real PDF/JPEG/PNG by magic bytes, within limits) are in S3 at
 * inbound/<emailId>/<n>; once the email is matched they become documents (documentId).
 */
@Entity('inbound_attachments')
@Check(
  'CHK_inbound_attachments_accepted',
  `"accepted" = ("s3_key" IS NOT NULL)`,
)
@Check(
  'CHK_inbound_attachments_reject',
  `"accepted" OR "reject_reason" IS NOT NULL`,
)
@Index('IDX_inbound_attachments_email', ['inboundEmailId'])
export class InboundAttachment {
  @PrimaryColumn('uuid')
  id: string;

  @Column('uuid')
  inboundEmailId: string;

  @ManyToOne(() => InboundEmail, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'inbound_email_id' })
  inboundEmail: Relation<InboundEmail>;

  @Column('bytea')
  fileNameEnc: Buffer;

  @Column({ type: 'text', nullable: true })
  contentType: string | null;

  @Column('bigint')
  sizeBytes: string;

  @Column('boolean')
  accepted: boolean;

  @Column({ type: 'text', nullable: true })
  rejectReason: string | null;

  @Column({ type: 'text', nullable: true })
  s3Key: string | null;

  @Column({ type: 'text', nullable: true })
  sha256: string | null;

  @Column({ type: 'uuid', nullable: true })
  documentId: string | null;
}

export const EXTRACTION_STATUSES = [
  'queued',
  'processing',
  'done',
  'failed',
] as const;

/**
 * OCR job AND its result. The table is the job queue (no Redis): workers claim a row with
 * FOR UPDATE SKIP LOCKED and hold a lease (locked_until); a crashed worker's lease expires and
 * another worker takes the job. Retries with backoff, failed after 3 attempts.
 */
@Entity('document_extractions')
@Check(
  'CHK_document_extractions_status',
  `"status" IN ('queued', 'processing', 'done', 'failed')`,
)
@Check(
  'CHK_document_extractions_done',
  `"status" <> 'done' OR "text_enc" IS NOT NULL`,
)
@Index('UQ_document_extractions_document', ['documentId'], { unique: true })
@Index('IDX_document_extractions_queue', ['nextAttemptAt'], {
  where: `"status" IN ('queued', 'processing')`,
})
export class DocumentExtraction {
  @PrimaryColumn('uuid')
  id: string;

  @Column('uuid')
  documentId: string;

  @ManyToOne(() => Document, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'document_id' })
  document: Relation<Document>;

  /** Whose key encrypts the text and findings. */
  @Column('uuid')
  inboundEmailId: string;

  @ManyToOne(() => InboundEmail, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'inbound_email_id' })
  inboundEmail: Relation<InboundEmail>;

  @Column('uuid')
  patientId: string;

  @Column({ type: 'text', default: 'queued' })
  status: 'queued' | 'processing' | 'done' | 'failed';

  @Column({ type: 'int', default: 0 })
  attempts: number;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  nextAttemptAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  lockedUntil: Date | null;

  /** pdftotext (the PDF had a text layer) or tesseract (scan/photo). */
  @Column({ type: 'text', nullable: true })
  method: string | null;

  @Column({ type: 'bytea', nullable: true })
  textEnc: Buffer | null;

  @Column({ type: 'text', nullable: true })
  error: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  finishedAt: Date | null;
}

export const FINDING_STATUSES = [
  'pending_review',
  'accepted',
  'rejected',
] as const;

/**
 * A value the rules found in the OCR text ("Kalij 6.8 mmol/L"). NOTHING enters the chart by
 * itself: OCR makes mistakes, a wrong lab value in a chart is a patient-safety problem. A doctor
 * accepts it (it becomes an external lab result in clinical) or rejects it.
 */
@Entity('extraction_findings')
@Check(
  'CHK_extraction_findings_status',
  `"status" IN ('pending_review', 'accepted', 'rejected')`,
)
@Check(
  'CHK_extraction_findings_accepted',
  `"status" <> 'accepted' OR "lab_result_id" IS NOT NULL`,
)
@Check(
  'CHK_extraction_findings_rejected',
  `"status" <> 'rejected' OR "reject_reason" IS NOT NULL`,
)
@Index('IDX_extraction_findings_patient_pending', ['patientId'], {
  where: `"status" = 'pending_review'`,
})
@Index('IDX_extraction_findings_extraction', ['extractionId'])
export class ExtractionFinding {
  @PrimaryColumn('uuid')
  id: string;

  @Column('uuid')
  extractionId: string;

  @ManyToOne(() => DocumentExtraction, {
    onDelete: 'RESTRICT',
    nullable: false,
  })
  @JoinColumn({ name: 'extraction_id' })
  extraction: Relation<DocumentExtraction>;

  @Column('uuid')
  patientId: string;

  /** LOINC code of the matched test. */
  @Column('text')
  testCode: string;

  @Column('bytea')
  valueEnc: Buffer;

  /** The unit seen next to the value, if any (the doctor checks it matches). */
  @Column({ type: 'text', nullable: true })
  unitSeen: string | null;

  /** The line it came from, so the doctor sees the context. */
  @Column('bytea')
  sourceLineEnc: Buffer;

  @Column({ type: 'text', default: 'pending_review' })
  status: 'pending_review' | 'accepted' | 'rejected';

  @Column({ type: 'uuid', nullable: true })
  reviewedBy: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  reviewedAt: Date | null;

  @Column({ type: 'text', nullable: true })
  rejectReason: string | null;

  /** The clinical lab result it became. */
  @Column({ type: 'uuid', nullable: true })
  labResultId: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}

export const INTAKE_ENTITIES = [
  InboundEmail,
  InboundAttachment,
  DocumentExtraction,
  ExtractionFinding,
];
