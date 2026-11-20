import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
} from 'typeorm';

export const DOCUMENT_KINDS = [
  'upload', // a file a clinician uploaded (scan, external report, photo)
  'prescription',
  'lab_report',
  'discharge_letter',
  'email_attachment', // a file a patient emailed (email intake)
] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export const UPLOAD_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
] as const;
export type UploadType = (typeof UPLOAD_TYPES)[number];

/**
 * A file in a patient's record. The bytes live in S3 (SSE-KMS); this row is the index.
 *   upload: pending (URL handed out) -> ready (checked) | rejected (wrong type/size, deleted)
 *   generated PDFs: ready straight away
 *
 * The S3 key is patients/<patientId>/<documentId>: never the original file name (names like
 * "HIV_test_Kovacic.pdf" leak in S3 logs and listings). The original name is kept only here.
 * sha256 of the stored bytes: proves later that a printed PDF wasn't changed.
 */
@Entity('documents')
@Check(
  'CHK_documents_kind',
  `"kind" IN ('upload', 'prescription', 'lab_report', 'discharge_letter', 'email_attachment')`,
)
@Check('CHK_documents_status', `"status" IN ('pending', 'ready', 'rejected')`)
@Check(
  'CHK_documents_content_type',
  `"content_type" IN ('application/pdf', 'image/jpeg', 'image/png')`,
)
@Check('CHK_documents_size', '"size_bytes" > 0')
@Check('CHK_documents_ready', `"status" <> 'ready' OR "sha256" IS NOT NULL`)
@Check(
  'CHK_documents_rejected',
  `"status" <> 'rejected' OR "reject_reason" IS NOT NULL`,
)
@Index('IDX_documents_patient_id_created_at', ['patientId', 'createdAt'])
@Index('UQ_documents_s3_key', ['s3Key'], { unique: true })
export class Document {
  @PrimaryColumn('uuid')
  id: string;

  @Column('uuid')
  patientId: string;

  @Column('text')
  kind: DocumentKind;

  /** Short label shown in lists ("Discharge letter", the uploaded file's name). */
  @Column('text')
  title: string;

  @Column('text')
  contentType: UploadType;

  @Column('bigint')
  sizeBytes: string;

  @Column('text')
  s3Key: string;

  @Column({ type: 'text', default: 'pending' })
  status: 'pending' | 'ready' | 'rejected';

  @Column({ type: 'text', nullable: true })
  sha256: string | null;

  @Column({ type: 'text', nullable: true })
  rejectReason: string | null;

  /** What it was generated from (prescription id, lab order id, admission id). */
  @Column({ type: 'uuid', nullable: true })
  sourceId: string | null;

  @Column('uuid')
  createdBy: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
