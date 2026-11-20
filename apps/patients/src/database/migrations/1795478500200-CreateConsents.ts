import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  check,
  createdAt,
  fk,
  id,
  index,
  now,
  nullable,
  text,
  timestamp,
  uuid,
} from '@hospital/db';

export class CreateConsents1795478500200 implements MigrationInterface {
  name = 'CreateConsents1795478500200';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'consents',
        columns: [
          id(),
          createdAt(),
          uuid('patient_id'),
          text('type'),
          timestamp('granted_at', now),
          timestamp('revoked_at', nullable),
          uuid('document_id', nullable),
          uuid('recorded_by'),
        ],
        checks: [
          check(
            'CHK_consents_type',
            `"type" IN ('data_processing', 'email_documents', 'no_visitor_disclosure')`,
          ),
          check(
            'CHK_consents_period',
            '"revoked_at" IS NULL OR "revoked_at" >= "granted_at"',
          ),
        ],
        indices: [
          // one active consent of each type per patient
          index('UQ_consents_active', ['patient_id', 'type'], {
            isUnique: true,
            where: '"revoked_at" IS NULL',
          }),
          index('IDX_consents_patient_id', ['patient_id']),
        ],
        foreignKeys: [fk('patient_id', 'patients')],
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('consents');
  }
}
