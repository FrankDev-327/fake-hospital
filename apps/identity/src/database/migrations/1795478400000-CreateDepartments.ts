import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import { createdAt, id, text, unique } from '@hospital/db';

export class CreateDepartments1795478400000 implements MigrationInterface {
  name = 'CreateDepartments1795478400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'departments',
        columns: [id(), createdAt(), text('code'), text('name')],
        uniques: [
          unique('UQ_departments_code', ['code']),
          unique('UQ_departments_name', ['name']),
        ],
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('departments');
  }
}
