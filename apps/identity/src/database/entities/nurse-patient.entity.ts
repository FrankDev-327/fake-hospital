import { Check, Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import type { Relation } from 'typeorm';
import { BaseRow } from '@hospital/db';
import { Staff } from './staff.entity.js';

/**
 * A nurse's own access to one patient, not through a doctor (doctor_nurse). Only for the
 * delivery team: kind 'delivery', the newborn's first hour. Always ends by itself (endsAt).
 * Rows are never deleted: the history is the record of who had access when.
 */
@Entity('nurse_patient')
@Check('CHK_nurse_patient_nurse_role', `"nurse_role" = 'nurse'`)
@Check('CHK_nurse_patient_kind', `"kind" IN ('delivery')`)
@Check('CHK_nurse_patient_period', '"ends_at" > "starts_at"')
export class NursePatient extends BaseRow {
  @Index('IDX_nurse_patient_patient_id')
  @Column('uuid')
  patientId: string;

  @Index('IDX_nurse_patient_nurse_id')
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

  @Column('text')
  kind: 'delivery';

  @Column({ type: 'timestamptz', default: () => 'now()' })
  startsAt: Date;

  @Column('timestamptz')
  endsAt: Date;

  @Index('IDX_nurse_patient_assigned_by')
  @Column('uuid')
  assignedBy: string;

  @ManyToOne(() => Staff, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'assigned_by' })
  assignedByStaff: Relation<Staff>;
}
