import { Column, Entity, Index, PrimaryColumn } from 'typeorm';
import type { AssignmentKind } from '@hospital/contracts';

/**
 * Local copies of identity's assignments, kept up to date from the identity.access topic.
 * Every service holding patient data has these two tables and answers "may this user see this
 * patient?" from its own database: no call to identity, so identity being down doesn't stop it.
 * A few seconds behind identity at most (Kafka delay).
 *
 * eventAt: time of the event that wrote this version. An older event never overwrites a newer
 * one (see AccessProjection).
 */
@Entity('access_doctor_patient')
@Index('IDX_access_doctor_patient_doctor_patient', ['doctorId', 'patientId'])
@Index('IDX_access_doctor_patient_patient_id', ['patientId'])
export class AccessDoctorPatient {
  @PrimaryColumn('uuid')
  assignmentId: string;

  @Column('uuid')
  patientId: string;

  @Column('uuid')
  doctorId: string;

  @Column('text')
  kind: AssignmentKind;

  @Column('timestamptz')
  startsAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  endsAt: Date | null;

  @Column('timestamptz')
  eventAt: Date;
}

@Entity('access_doctor_nurse')
@Index('IDX_access_doctor_nurse_nurse_doctor', ['nurseId', 'doctorId'])
export class AccessDoctorNurse {
  @PrimaryColumn('uuid')
  assignmentId: string;

  @Column('uuid')
  doctorId: string;

  @Column('uuid')
  nurseId: string;

  @Column('timestamptz')
  startsAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  endsAt: Date | null;

  @Column('timestamptz')
  eventAt: Date;
}

/**
 * A nurse's own, time-limited access to one patient (delivery team: the newborn for the first
 * hour). endsAt is always set.
 */
@Entity('access_nurse_patient')
@Index('IDX_access_nurse_patient_nurse_patient', ['nurseId', 'patientId'])
@Index('IDX_access_nurse_patient_patient_id', ['patientId'])
export class AccessNursePatient {
  @PrimaryColumn('uuid')
  assignmentId: string;

  @Column('uuid')
  patientId: string;

  @Column('uuid')
  nurseId: string;

  @Column('text')
  kind: 'delivery';

  @Column('timestamptz')
  startsAt: Date;

  @Column('timestamptz')
  endsAt: Date;

  @Column('timestamptz')
  eventAt: Date;
}

export const ACCESS_ENTITIES = [
  AccessDoctorPatient,
  AccessDoctorNurse,
  AccessNursePatient,
];
