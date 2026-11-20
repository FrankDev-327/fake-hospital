import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import { bytes, createdAt, fk, id, index, text, uuid } from '@hospital/db';

export class CreatePatientContacts1795478500100 implements MigrationInterface {
  name = 'CreatePatientContacts1795478500100';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'patient_contacts',
        columns: [
          id(),
          createdAt(),
          uuid('patient_id'),
          text('relationship'),
          bytes('name_enc'),
          bytes('phone_enc'),
          uuid('created_by'),
        ],
        indices: [index('IDX_patient_contacts_patient_id', ['patient_id'])],
        foreignKeys: [fk('patient_id', 'patients')],
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('patient_contacts');
  }
}
