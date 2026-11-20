import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  accessDoctorNurseTable,
  accessDoctorPatientTable,
} from '@hospital/access';
import {
  check,
  createdAt,
  index,
  nullable,
  text,
  textDefault,
  uuid,
} from '@hospital/db';

/** Patient documents (index of S3 objects) + the access copy (documents now has patient routes). */
export class CreateDocuments1795478800100 implements MigrationInterface {
  name = 'CreateDocuments1795478800100';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'documents',
        columns: [
          { ...uuid('id'), isPrimary: true },
          uuid('patient_id'),
          text('kind'),
          text('title'),
          text('content_type'),
          { name: 'size_bytes', type: 'bigint' },
          text('s3_key'),
          text('status', textDefault('pending')),
          text('sha256', nullable),
          text('reject_reason', nullable),
          uuid('source_id', nullable),
          uuid('created_by'),
          createdAt(),
        ],
        checks: [
          check(
            'CHK_documents_kind',
            `"kind" IN ('upload', 'prescription', 'lab_report', 'discharge_letter')`,
          ),
          check(
            'CHK_documents_status',
            `"status" IN ('pending', 'ready', 'rejected')`,
          ),
          check(
            'CHK_documents_content_type',
            `"content_type" IN ('application/pdf', 'image/jpeg', 'image/png')`,
          ),
          check('CHK_documents_size', '"size_bytes" > 0'),
          check(
            'CHK_documents_ready',
            `"status" <> 'ready' OR "sha256" IS NOT NULL`,
          ),
          check(
            'CHK_documents_rejected',
            `"status" <> 'rejected' OR "reject_reason" IS NOT NULL`,
          ),
        ],
        indices: [
          index('IDX_documents_patient_id_created_at', [
            'patient_id',
            'created_at',
          ]),
          index('UQ_documents_s3_key', ['s3_key'], { isUnique: true }),
        ],
      }),
    );
    await queryRunner.createTable(accessDoctorPatientTable());
    await queryRunner.createTable(accessDoctorNurseTable());
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('access_doctor_nurse');
    await queryRunner.dropTable('access_doctor_patient');
    await queryRunner.dropTable('documents');
  }
}
