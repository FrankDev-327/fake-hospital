import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import type { Relation } from 'typeorm';
import type {
  BirthStep,
  DeliveryStatus,
  NewbornSex,
} from '@hospital/contracts';
import { Admission } from './admission.entities.js';

/**
 * One labor. Starts when a nurse or doctor marks the mother "in labor" (she lies in a delivery
 * ward); ends delivered (first baby born; twins are more births of the same delivery) or
 * cancelled (false alarm). Being in labor is a state of THIS row, never of the patient: it
 * lasts hours, and the history stays.
 */
@Entity('deliveries')
@Check(
  'CHK_deliveries_status',
  `"status" IN ('in_labor', 'delivered', 'cancelled')`,
)
@Check(
  'CHK_deliveries_delivered_at',
  `("status" = 'delivered') = ("delivered_at" IS NOT NULL)`,
)
@Check(
  'CHK_deliveries_cancelled',
  `("status" = 'cancelled') = ("cancelled_at" IS NOT NULL AND "cancel_reason" IS NOT NULL)`,
)
@Index('UQ_deliveries_mother_in_labor', ['motherPatientId'], {
  unique: true,
  where: `"status" = 'in_labor'`,
})
@Index('IDX_deliveries_mother_patient_id', ['motherPatientId'])
@Index('IDX_deliveries_mother_admission_id', ['motherAdmissionId'])
@Index('IDX_deliveries_in_labor', ['startedAt'], {
  where: `"status" = 'in_labor'`,
})
export class Delivery {
  @PrimaryColumn({ type: 'uuid', default: () => 'uuidv7()' })
  id: string;

  @Column('uuid')
  motherPatientId: string;

  @Column('uuid')
  motherAdmissionId: string;

  @ManyToOne(() => Admission, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'mother_admission_id' })
  motherAdmission: Relation<Admission>;

  @Column({ type: 'text', default: 'in_labor' })
  status: DeliveryStatus;

  @Column('uuid')
  startedBy: string;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  startedAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  deliveredAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  cancelledAt: Date | null;

  @Column({ type: 'text', nullable: true })
  cancelReason: string | null;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;

  @VersionColumn({ type: 'int' })
  version: number;
}

/**
 * Who helped with the birth: a legal record, append-only (trigger). The role is the staff
 * member's role when they were added (from staff_copy).
 */
@Entity('delivery_team')
@Check('CHK_delivery_team_role', `"role" IN ('doctor', 'nurse')`)
@Index('IDX_delivery_team_staff_id', ['staffId'])
export class DeliveryTeamMember {
  @PrimaryColumn('uuid')
  deliveryId: string;

  @ManyToOne(() => Delivery, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'delivery_id' })
  delivery: Relation<Delivery>;

  @PrimaryColumn('uuid')
  staffId: string;

  @Column('text')
  role: 'doctor' | 'nurse';

  @Column('uuid')
  addedBy: string;

  @CreateDateColumn({ type: 'timestamptz' })
  addedAt: Date;
}

export type BirthStatus = 'registering' | 'ready' | 'failed';

/**
 * One baby. babyPatientId is made HERE (the saga hands it to patients, identity, clinical), as
 * is the baby's visit id (its admission already points at it). bornAt is kept so a retried
 * register_patient command carries the same time.
 */
@Entity('births')
@Check('CHK_births_birth_order', `"birth_order" >= 1`)
@Check('CHK_births_sex', `"sex" IN ('female', 'male', 'unknown')`)
@Check('CHK_births_status', `"status" IN ('registering', 'ready', 'failed')`)
@Check('CHK_births_failure', `("status" = 'failed') = ("failure" IS NOT NULL)`)
@Index('UQ_births_delivery_order', ['deliveryId', 'birthOrder'], {
  unique: true,
})
@Index('UQ_births_baby_admission_id', ['babyAdmissionId'], { unique: true })
export class Birth {
  @PrimaryColumn('uuid')
  babyPatientId: string;

  @Column('uuid')
  deliveryId: string;

  @ManyToOne(() => Delivery, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'delivery_id' })
  delivery: Relation<Delivery>;

  @Column('int')
  birthOrder: number;

  @Column('text')
  sex: NewbornSex;

  @Column('timestamptz')
  bornAt: Date;

  @Column('uuid')
  primaryDoctorId: string;

  @Column('uuid')
  babyAdmissionId: string;

  @ManyToOne(() => Admission, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'baby_admission_id' })
  babyAdmission: Relation<Admission>;

  /** registering: saga running. ready: every step done. failed: a step refused (failure). */
  @Column({ type: 'text', default: 'registering' })
  status: BirthStatus;

  @Column({ type: 'text', nullable: true })
  failure: string | null;

  @Column('uuid')
  registeredBy: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}

export type BirthStepStatus = 'pending' | 'done' | 'failed' | 'timed_out';

/** Birth saga progress, one row per step (the three run in parallel). */
@Entity('birth_steps')
@Check(
  'CHK_birth_steps_step',
  `"step" IN ('register_patient', 'grant_access', 'open_encounter')`,
)
@Check(
  'CHK_birth_steps_status',
  `"status" IN ('pending', 'done', 'failed', 'timed_out')`,
)
@Index('IDX_birth_steps_pending', ['updatedAt'], {
  where: `"status" = 'pending'`,
})
export class BirthStepRow {
  @PrimaryColumn('uuid')
  babyPatientId: string;

  @ManyToOne(() => Birth, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({
    name: 'baby_patient_id',
    referencedColumnName: 'babyPatientId',
  })
  birth: Relation<Birth>;

  @PrimaryColumn('text')
  step: BirthStep;

  /** pending: command sent (its clock: updatedAt). timed_out: no reply for 10 min, retryable. */
  @Column('text')
  status: BirthStepStatus;

  @Column({ type: 'text', nullable: true })
  detail: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}

export const DELIVERY_ENTITIES = [
  Delivery,
  DeliveryTeamMember,
  Birth,
  BirthStepRow,
];
