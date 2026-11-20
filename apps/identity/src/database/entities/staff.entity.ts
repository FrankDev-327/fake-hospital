import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  Unique,
} from 'typeorm';
import type { Relation } from 'typeorm';
import { STAFF_ROLES } from '@hospital/contracts';
import type { StaffRole } from '@hospital/contracts';
import { MutableRow, oneOf } from '@hospital/db';
import { Department } from './department.entity.js';

/** Everyone who logs in. Employees, not patients, so names are not encrypted. */
@Entity('staff')
// Target of the role-safe FKs: (doctor_id, doctor_role) -> staff(id, role).
@Unique('UQ_staff_id_role', ['id', 'role'])
@Unique('UQ_staff_email', ['email'])
@Unique('UQ_staff_license_number', ['licenseNumber'])
@Unique('UQ_staff_inbox_code', ['inboxCode'])
@Check('CHK_staff_role', oneOf('role', STAFF_ROLES))
@Check('CHK_staff_email_lowercase', '"email" = lower("email")')
@Check(
  'CHK_staff_clinical_license',
  `"role" NOT IN ('doctor', 'nurse') OR "license_number" IS NOT NULL`,
)
@Check(
  'CHK_staff_clinical_department',
  `"role" NOT IN ('doctor', 'nurse') OR "department_id" IS NOT NULL`,
)
@Check(
  'CHK_staff_inbox_code_doctor_only',
  `"inbox_code" IS NULL OR "role" = 'doctor'`,
)
export class Staff extends MutableRow {
  @Index('IDX_staff_department_id')
  @Column({ type: 'uuid', nullable: true })
  departmentId: string | null;

  @ManyToOne(() => Department, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({ name: 'department_id' })
  department: Relation<Department> | null;

  @Column('text')
  role: StaffRole;

  @Column('text')
  firstName: string;

  @Column('text')
  lastName: string;

  /** Login, always lowercase. */
  @Column('text')
  email: string;

  /** argon2id hash, never the password. */
  @Column('text')
  passwordHash: string;

  /** Medical licence number, required for doctors and nurses. */
  @Column({ type: 'text', nullable: true })
  licenseNumber: string | null;

  /** Doctors only: patients send documents to docs+<inboxCode>@... */
  @Column({ type: 'text', nullable: true })
  inboxCode: string | null;

  @Column({ type: 'boolean', default: true })
  isActive: boolean;

  @Column({ type: 'timestamptz', nullable: true })
  lastLoginAt: Date | null;
}
