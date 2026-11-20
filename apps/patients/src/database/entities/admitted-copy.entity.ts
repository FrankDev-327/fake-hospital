import { Column, Entity, Index, PrimaryColumn } from 'typeorm';
import type { AdmissionStatus } from '@hospital/contracts';

/**
 * Who is admitted where, copied from admissions' admission.changed events. Only for the
 * visitor lookup at reception: ward and room, nothing clinical.
 */
@Entity('admitted_copy')
@Index('IDX_admitted_copy_patient_open', ['patientId'], {
  where: `"status" IN ('active', 'discharging')`,
})
export class AdmittedCopy {
  @PrimaryColumn('uuid')
  admissionId: string;

  @Column('uuid')
  patientId: string;

  @Column('text')
  status: AdmissionStatus;

  @Column({ type: 'text', nullable: true })
  wardCode: string | null;

  @Column({ type: 'text', nullable: true })
  wardName: string | null;

  @Column({ type: 'text', nullable: true })
  roomCode: string | null;

  @Column('int')
  version: number;
}
