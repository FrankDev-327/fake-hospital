import { Table, TableColumn } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  bytes,
  check,
  createdAt,
  fk,
  index,
  now,
  nullable,
  text,
  textDefault,
  timestamp,
  updatedAt,
  uuid,
  version,
} from '@hospital/db';

/** Email intake + OCR: inbound emails, attachments, extraction jobs/results, findings. */
export class CreateIntake1795478800200 implements MigrationInterface {
  name = 'CreateIntake1795478800200';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // documents can now also be emailed attachments
    await queryRunner.dropCheckConstraint('documents', 'CHK_documents_kind');
    await queryRunner.createCheckConstraint(
      'documents',
      check(
        'CHK_documents_kind',
        `"kind" IN ('upload', 'prescription', 'lab_report', 'discharge_letter', 'email_attachment')`,
      ),
    );

    // the doctor's docs+<inbox code>@ address, from identity's staff.changed
    await queryRunner.addColumn(
      'staff_contacts',
      new TableColumn({ name: 'inbox_code', type: 'text', isNullable: true }),
    );
    await queryRunner.createIndex(
      'staff_contacts',
      index('UQ_staff_contacts_inbox_code', ['inbox_code'], {
        isUnique: true,
        where: '"inbox_code" IS NOT NULL',
      }),
    );

    await queryRunner.createTable(
      new Table({
        name: 'inbound_emails',
        columns: [
          { ...uuid('id'), isPrimary: true },
          bytes('message_id_hash'),
          bytes('dek_enc'),
          bytes('from_enc'),
          text('to_address'),
          bytes('subject_enc', nullable),
          bytes('body_enc', nullable),
          text('spf', nullable),
          text('dkim', nullable),
          text('status'),
          text('reason', nullable),
          uuid('patient_id', nullable),
          uuid('doctor_id', nullable),
          { ...createdAt(), name: 'received_at' },
          uuid('resolved_by', nullable),
          timestamp('resolved_at', nullable),
          updatedAt(),
          version(),
        ],
        checks: [
          check(
            'CHK_inbound_emails_status',
            `"status" IN ('matched', 'needs_review', 'rejected')`,
          ),
          check(
            'CHK_inbound_emails_matched',
            `"status" <> 'matched' OR "patient_id" IS NOT NULL`,
          ),
        ],
        indices: [
          // SendGrid retries: one email, one row
          index('UQ_inbound_emails_message_id_hash', ['message_id_hash'], {
            isUnique: true,
          }),
          index('IDX_inbound_emails_review', ['received_at'], {
            where: `"status" = 'needs_review'`,
          }),
          index('IDX_inbound_emails_patient_id', ['patient_id']),
        ],
      }),
    );

    await queryRunner.createTable(
      new Table({
        name: 'inbound_attachments',
        columns: [
          { ...uuid('id'), isPrimary: true },
          uuid('inbound_email_id'),
          bytes('file_name_enc'),
          text('content_type', nullable),
          { name: 'size_bytes', type: 'bigint' },
          { name: 'accepted', type: 'boolean' },
          text('reject_reason', nullable),
          text('s3_key', nullable),
          text('sha256', nullable),
          uuid('document_id', nullable),
        ],
        checks: [
          check(
            'CHK_inbound_attachments_accepted',
            `"accepted" = ("s3_key" IS NOT NULL)`,
          ),
          check(
            'CHK_inbound_attachments_reject',
            `"accepted" OR "reject_reason" IS NOT NULL`,
          ),
        ],
        indices: [index('IDX_inbound_attachments_email', ['inbound_email_id'])],
        foreignKeys: [fk('inbound_email_id', 'inbound_emails')],
      }),
    );

    await queryRunner.createTable(
      new Table({
        name: 'document_extractions',
        columns: [
          { ...uuid('id'), isPrimary: true },
          uuid('document_id'),
          uuid('inbound_email_id'),
          uuid('patient_id'),
          text('status', textDefault('queued')),
          { name: 'attempts', type: 'int', default: 0 },
          timestamp('next_attempt_at', now),
          timestamp('locked_until', nullable),
          text('method', nullable),
          bytes('text_enc', nullable),
          text('error', nullable),
          createdAt(),
          timestamp('finished_at', nullable),
        ],
        checks: [
          check(
            'CHK_document_extractions_status',
            `"status" IN ('queued', 'processing', 'done', 'failed')`,
          ),
          check(
            'CHK_document_extractions_done',
            `"status" <> 'done' OR "text_enc" IS NOT NULL`,
          ),
        ],
        indices: [
          index('UQ_document_extractions_document', ['document_id'], {
            isUnique: true,
          }),
          // the queue: only open jobs are indexed
          index('IDX_document_extractions_queue', ['next_attempt_at'], {
            where: `"status" IN ('queued', 'processing')`,
          }),
        ],
        foreignKeys: [
          fk('document_id', 'documents'),
          fk('inbound_email_id', 'inbound_emails'),
        ],
      }),
    );

    await queryRunner.createTable(
      new Table({
        name: 'extraction_findings',
        columns: [
          { ...uuid('id'), isPrimary: true },
          uuid('extraction_id'),
          uuid('patient_id'),
          text('test_code'),
          bytes('value_enc'),
          text('unit_seen', nullable),
          bytes('source_line_enc'),
          text('status', textDefault('pending_review')),
          uuid('reviewed_by', nullable),
          timestamp('reviewed_at', nullable),
          text('reject_reason', nullable),
          uuid('lab_result_id', nullable),
          createdAt(),
        ],
        checks: [
          check(
            'CHK_extraction_findings_status',
            `"status" IN ('pending_review', 'accepted', 'rejected')`,
          ),
          check(
            'CHK_extraction_findings_accepted',
            `"status" <> 'accepted' OR "lab_result_id" IS NOT NULL`,
          ),
          check(
            'CHK_extraction_findings_rejected',
            `"status" <> 'rejected' OR "reject_reason" IS NOT NULL`,
          ),
        ],
        indices: [
          index('IDX_extraction_findings_patient_pending', ['patient_id'], {
            where: `"status" = 'pending_review'`,
          }),
          index('IDX_extraction_findings_extraction', ['extraction_id']),
        ],
        foreignKeys: [fk('extraction_id', 'document_extractions')],
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('extraction_findings');
    await queryRunner.dropTable('document_extractions');
    await queryRunner.dropTable('inbound_attachments');
    await queryRunner.dropTable('inbound_emails');
    await queryRunner.dropIndex(
      'staff_contacts',
      'UQ_staff_contacts_inbox_code',
    );
    await queryRunner.dropColumn('staff_contacts', 'inbox_code');
    await queryRunner.dropCheckConstraint('documents', 'CHK_documents_kind');
    await queryRunner.createCheckConstraint(
      'documents',
      check(
        'CHK_documents_kind',
        `"kind" IN ('upload', 'prescription', 'lab_report', 'discharge_letter')`,
      ),
    );
  }
}
