import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import { index, text, timestamp, uuid } from '@hospital/db';

/**
 * Facts for the dashboard's per-day charts: registrations, births, doses and the age group of
 * each admission. Same privacy rule as the rest of this database: no patient ids, no names.
 */
export class TrendFacts1795479300000 implements MigrationInterface {
  name = 'TrendFacts1795479300000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'registration_facts',
        columns: [
          { ...uuid('event_id'), isPrimary: true },
          timestamp('registered_at'),
        ],
        indices: [index('IDX_registration_facts_time', ['registered_at'])],
      }),
    );
    await queryRunner.createTable(
      new Table({
        name: 'birth_facts',
        columns: [
          { ...uuid('admission_id'), isPrimary: true },
          text('sex'),
          timestamp('born_at'),
        ],
        indices: [index('IDX_birth_facts_time', ['born_at'])],
      }),
    );
    await queryRunner.createTable(
      new Table({
        name: 'dose_facts',
        columns: [
          { ...uuid('administration_id'), isPrimary: true },
          uuid('medication_id'),
          text('medication_name'),
          text('atc_code'),
          text('status'),
          timestamp('administered_at'),
        ],
        indices: [index('IDX_dose_facts_time', ['administered_at'])],
      }),
    );
    await queryRunner.createTable(
      new Table({
        name: 'admission_age_facts',
        columns: [
          { ...uuid('admission_id'), isPrimary: true },
          text('age_group'),
        ],
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const t of [
      'admission_age_facts',
      'dose_facts',
      'birth_facts',
      'registration_facts',
    ]) {
      await queryRunner.dropTable(t);
    }
  }
}
