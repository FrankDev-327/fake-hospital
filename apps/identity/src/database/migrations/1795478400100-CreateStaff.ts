import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  bool,
  check,
  createdAt,
  fk,
  id,
  index,
  nullable,
  oneOf,
  text,
  timestamp,
  unique,
  updatedAt,
  uuid,
  version,
} from '@hospital/db';

const ROLES = [
  'doctor',
  'nurse',
  'lab_tech',
  'pharmacist',
  'receptionist',
  'admin',
];

export class CreateStaff1795478400100 implements MigrationInterface {
  name = 'CreateStaff1795478400100';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'staff',
        columns: [
          id(),
          createdAt(),
          updatedAt(),
          version(),
          uuid('department_id', nullable),
          text('role'),
          text('first_name'),
          text('last_name'),
          text('email'),
          text('password_hash'),
          text('license_number', nullable),
          text('inbox_code', nullable),
          bool('is_active', { default: true }),
          timestamp('last_login_at', nullable),
        ],
        uniques: [
          // Target of the role-safe FKs: (doctor_id, doctor_role) -> staff(id, role).
          unique('UQ_staff_id_role', ['id', 'role']),
          unique('UQ_staff_email', ['email']),
          unique('UQ_staff_license_number', ['license_number']),
          unique('UQ_staff_inbox_code', ['inbox_code']),
        ],
        checks: [
          check('CHK_staff_role', oneOf('role', ROLES)),
          check('CHK_staff_email_lowercase', '"email" = lower("email")'),
          check(
            'CHK_staff_clinical_license',
            `"role" NOT IN ('doctor', 'nurse') OR "license_number" IS NOT NULL`,
          ),
          check(
            'CHK_staff_clinical_department',
            `"role" NOT IN ('doctor', 'nurse') OR "department_id" IS NOT NULL`,
          ),
          check(
            'CHK_staff_inbox_code_doctor_only',
            `"inbox_code" IS NULL OR "role" = 'doctor'`,
          ),
        ],
        indices: [index('IDX_staff_department_id', ['department_id'])],
        foreignKeys: [fk('department_id', 'departments')],
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('staff');
  }
}
