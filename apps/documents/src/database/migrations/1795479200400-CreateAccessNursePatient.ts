import type { MigrationInterface, QueryRunner } from 'typeorm';
import { accessNursePatientTable } from '@hospital/access';

/** Local copy of the nurses' own time-limited access (delivery team, newborn's first hour). */
export class CreateAccessNursePatient1795479200400 implements MigrationInterface {
  name = 'CreateAccessNursePatient1795479200400';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(accessNursePatientTable());
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('access_nurse_patient');
  }
}
