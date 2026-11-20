import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  bytes,
  check,
  createdAt,
  id,
  index,
  nullable,
  text,
  timestamp,
  updatedAt,
  uuid,
  version,
} from '@hospital/db';

/**
 * Patients. Two parts are raw SQL because the QueryRunner API can't express them:
 * - CREATE EXTENSION pg_trgm
 * - the GIN index with the gin_trgm_ops operator class on search_name
 */
export class CreatePatients1795478500000 implements MigrationInterface {
  name = 'CreatePatients1795478500000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS pg_trgm`);

    await queryRunner.createTable(
      new Table({
        name: 'patients',
        columns: [
          id(),
          createdAt(),
          updatedAt(),
          version(),
          {
            name: 'mrn',
            type: 'bigint',
            isGenerated: true,
            generationStrategy: 'identity',
            generatedIdentity: 'ALWAYS',
          },
          bytes('dek_enc'),
          text('first_name'),
          text('last_name'),
          text('search_name'),
          bytes('date_of_birth_enc'),
          text('sex'),
          bytes('oib_enc', nullable),
          bytes('oib_hash', nullable),
          bytes('mbo_enc', nullable),
          bytes('mbo_hash', nullable),
          bytes('email_enc', nullable),
          bytes('email_hash', nullable),
          bytes('phone_enc', nullable),
          bytes('address_enc', nullable),
          text('blood_type', nullable),
          timestamp('deceased_at', nullable),
          uuid('created_by'),
        ],
        checks: [
          check(
            'CHK_patients_sex',
            `"sex" IN ('female', 'male', 'other', 'unknown')`,
          ),
          check(
            'CHK_patients_blood_type',
            `"blood_type" IS NULL OR "blood_type" IN ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', '0+', '0-')`,
          ),
        ],
        indices: [
          index('UQ_patients_mrn', ['mrn'], { isUnique: true }),
          // one record per person: the same OIB/MBO can't be registered twice
          index('UQ_patients_oib_hash', ['oib_hash'], { isUnique: true }),
          index('UQ_patients_mbo_hash', ['mbo_hash'], { isUnique: true }),
          index('IDX_patients_email_hash', ['email_hash']),
        ],
      }),
    );

    // Fuzzy name search for reception (word_similarity / <% operator).
    await queryRunner.query(
      `CREATE INDEX "IDX_patients_search_name_trgm" ON "patients" USING gin ("search_name" gin_trgm_ops)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('patients'); // drops its indexes too
    // pg_trgm stays: other objects may use it, and dropping an extension is not reversible-safe
  }
}
