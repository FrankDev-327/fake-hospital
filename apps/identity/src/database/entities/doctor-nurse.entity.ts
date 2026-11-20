import { Check, Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import type { Relation } from 'typeorm';
import { BaseRow } from '@hospital/db';
import { Staff } from './staff.entity.js';

/**
 * A nurse working under a doctor. A nurse only sees the patients of the doctors they have an
 * active row with. Ending an assignment sets endsAt; rows are never deleted (history).
 */
@Entity('doctor_nurse')
@Check('CHK_doctor_nurse_doctor_role', `"doctor_role" = 'doctor'`)
@Check('CHK_doctor_nurse_nurse_role', `"nurse_role" = 'nurse'`)
@Check(
  'CHK_doctor_nurse_period',
  '"ends_at" IS NULL OR "ends_at" > "starts_at"',
)
@Index('UQ_doctor_nurse_active', ['doctorId', 'nurseId'], {
  unique: true,
  where: '"ends_at" IS NULL',
})
export class DoctorNurse extends BaseRow {
  @Index('IDX_doctor_nurse_doctor_id')
  @Column('uuid')
  doctorId: string;

  /** Always 'doctor': half of the role-safe FK to staff(id, role). */
  @Column({ type: 'text', default: 'doctor' })
  doctorRole: 'doctor';

  @ManyToOne(() => Staff, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn([
    { name: 'doctor_id', referencedColumnName: 'id' },
    { name: 'doctor_role', referencedColumnName: 'role' },
  ])
  doctor: Relation<Staff>;

  @Index('IDX_doctor_nurse_nurse_id')
  @Column('uuid')
  nurseId: string;

  /** Always 'nurse': half of the role-safe FK to staff(id, role). */
  @Column({ type: 'text', default: 'nurse' })
  nurseRole: 'nurse';

  @ManyToOne(() => Staff, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn([
    { name: 'nurse_id', referencedColumnName: 'id' },
    { name: 'nurse_role', referencedColumnName: 'role' },
  ])
  nurse: Relation<Staff>;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  startsAt: Date;

  /** null = active. */
  @Column({ type: 'timestamptz', nullable: true })
  endsAt: Date | null;

  /** The admin who made the assignment. */
  @Index('IDX_doctor_nurse_assigned_by')
  @Column('uuid')
  assignedBy: string;

  @ManyToOne(() => Staff, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'assigned_by' })
  assignedByStaff: Relation<Staff>;
}
