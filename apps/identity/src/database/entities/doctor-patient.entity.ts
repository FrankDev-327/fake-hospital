import { Check, Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import type { Relation } from 'typeorm';
import type { AssignmentKind } from '@hospital/contracts';
import { BaseRow } from '@hospital/db';
import { Staff } from './staff.entity.js';

/**
 * Which doctor may see which patient. The rule the whole system is built on: a doctor sees
 * ONLY patients with an active row here (nurses: patients of their doctors).
 *
 * - primary: the patient's main doctor, one active at a time (partial unique index). Ends with
 *   a handover: old row gets endsAt, new row starts, in one transaction.
 * - shared: temporary extra access (a consultant), must have an endsAt.
 * - emergency: break-the-glass. A doctor opens a patient who isn't theirs in an emergency,
 *   with a written reason; 4 hours max, audited, reviewed by an admin afterwards.
 * - delivery: a doctor of the delivery team, on the newborn, for the first hour (birth saga).
 *
 * patientId has no FK: patients live in the patients service's database.
 * Rows are never deleted or reopened: the history is the record of who had access when.
 */
@Entity('doctor_patient')
@Check('CHK_doctor_patient_doctor_role', `"doctor_role" = 'doctor'`)
@Check(
  'CHK_doctor_patient_kind',
  `"kind" IN ('primary', 'shared', 'emergency', 'delivery')`,
)
@Check(
  'CHK_doctor_patient_period',
  '"ends_at" IS NULL OR "ends_at" > "starts_at"',
)
@Check(
  'CHK_doctor_patient_time_limited',
  `"kind" = 'primary' OR "ends_at" IS NOT NULL`,
)
@Index('UQ_doctor_patient_active_primary', ['patientId'], {
  unique: true,
  where: `"kind" = 'primary' AND "ends_at" IS NULL`,
})
@Index('IDX_doctor_patient_doctor_id_active', ['doctorId'], {
  where: '"ends_at" IS NULL',
})
export class DoctorPatient extends BaseRow {
  @Index('IDX_doctor_patient_patient_id')
  @Column('uuid')
  patientId: string;

  @Index('IDX_doctor_patient_doctor_id')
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

  @Column('text')
  kind: AssignmentKind;

  /** Why (e.g. "cardiology consult"). Free text: no diagnoses or names here, it travels in events. */
  @Column({ type: 'text', nullable: true })
  reason: string | null;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  startsAt: Date;

  /** null = active until ended. Required for shared. */
  @Column({ type: 'timestamptz', nullable: true })
  endsAt: Date | null;

  @Index('IDX_doctor_patient_assigned_by')
  @Column('uuid')
  assignedBy: string;

  @ManyToOne(() => Staff, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'assigned_by' })
  assignedByStaff: Relation<Staff>;
}
