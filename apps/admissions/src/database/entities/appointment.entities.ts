import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Exclusion,
  Index,
  PrimaryColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import type { StaffRole } from '@hospital/contracts';

/** All schedule times are hospital local time (DST handled by Postgres). */
export const HOSPITAL_TIME_ZONE = 'Europe/Zagreb';

/**
 * A doctor's working hours for booking: every <weekday> (ISO 1 = Monday) from start to end,
 * cut into slots of <slotMinutes>, valid from/to dates. Local time.
 */
@Entity('doctor_availability')
@Check('CHK_doctor_availability_weekday', '"weekday" BETWEEN 1 AND 7')
@Check('CHK_doctor_availability_times', '"end_time" > "start_time"')
@Check('CHK_doctor_availability_slot', '"slot_minutes" BETWEEN 5 AND 240')
@Check(
  'CHK_doctor_availability_validity',
  '"valid_to" IS NULL OR "valid_to" >= "valid_from"',
)
@Index('IDX_doctor_availability_doctor', ['doctorId', 'weekday'])
export class DoctorAvailability {
  @PrimaryColumn({ type: 'uuid', default: () => 'uuidv7()' })
  id: string;

  @Column('uuid')
  doctorId: string;

  @Column('smallint')
  weekday: number;

  /** "08:00:00" */
  @Column('time')
  startTime: string;

  @Column('time')
  endTime: string;

  @Column('int')
  slotMinutes: number;

  @Column('date')
  validFrom: string;

  @Column({ type: 'date', nullable: true })
  validTo: string | null;

  @Column('uuid')
  createdBy: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}

export const VISIT_TYPES = [
  'first_visit',
  'follow_up',
  'procedure',
  'results',
] as const;
export type VisitType = (typeof VISIT_TYPES)[number];
export const APPOINTMENT_STATUSES = [
  'booked',
  'cancelled',
  'completed',
  'no_show',
] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

/**
 * An outpatient appointment. No double booking is enforced by the DATABASE (EXCLUDE constraints,
 * created in the migration and declared here so the drift check matches): two BOOKED
 * appointments can't overlap for the same doctor, nor for the same patient. Cancelled ones free
 * the time.
 * No free-text reason (admissions has no encryption): a visit type only.
 */
@Entity('appointments')
@Exclusion(
  'EXC_appointments_doctor_no_overlap',
  `USING gist ("doctor_id" WITH =, tstzrange("starts_at", "ends_at", '[)') WITH &&) WHERE ("status" = 'booked')`,
)
@Exclusion(
  'EXC_appointments_patient_no_overlap',
  `USING gist ("patient_id" WITH =, tstzrange("starts_at", "ends_at", '[)') WITH &&) WHERE ("status" = 'booked')`,
)
@Check('CHK_appointments_period', '"ends_at" > "starts_at"')
@Check(
  'CHK_appointments_visit_type',
  `"visit_type" IN ('first_visit', 'follow_up', 'procedure', 'results')`,
)
@Check(
  'CHK_appointments_status',
  `"status" IN ('booked', 'cancelled', 'completed', 'no_show')`,
)
@Check(
  'CHK_appointments_cancelled',
  `("status" = 'cancelled') = ("cancelled_at" IS NOT NULL AND "cancel_reason" IS NOT NULL)`,
)
@Index('IDX_appointments_doctor_time', ['doctorId', 'startsAt'])
@Index('IDX_appointments_patient_time', ['patientId', 'startsAt'])
export class Appointment {
  @PrimaryColumn({ type: 'uuid', default: () => 'uuidv7()' })
  id: string;

  @Column('uuid')
  patientId: string;

  @Column('uuid')
  doctorId: string;

  @Column('timestamptz')
  startsAt: Date;

  @Column('timestamptz')
  endsAt: Date;

  @Column('text')
  visitType: VisitType;

  @Column({ type: 'text', default: 'booked' })
  status: AppointmentStatus;

  @Column('uuid')
  bookedBy: string;

  @Column({ type: 'uuid', nullable: true })
  cancelledBy: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  cancelledAt: Date | null;

  @Column({ type: 'text', nullable: true })
  cancelReason: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;

  @VersionColumn({ type: 'int' })
  version: number;
}

/** Patients that exist (from patient.registered): ids only, to refuse bookings for typos. */
@Entity('known_patients')
export class KnownPatient {
  @PrimaryColumn('uuid')
  patientId: string;

  @Column('timestamptz')
  registeredAt: Date;
}

/** Staff role and status (from staff.changed): appointments only with active doctors. */
@Entity('staff_copy')
export class StaffCopy {
  @PrimaryColumn('uuid')
  staffId: string;

  @Column('text')
  role: StaffRole;

  @Column('boolean')
  isActive: boolean;

  @Column('int')
  version: number;
}

export const APPOINTMENT_ENTITIES = [
  DoctorAvailability,
  Appointment,
  KnownPatient,
  StaffCopy,
];
