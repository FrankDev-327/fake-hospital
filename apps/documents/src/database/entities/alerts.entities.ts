import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
} from 'typeorm';

/**
 * A critical lab result waiting for a doctor to acknowledge it. The escalation job moves it up:
 *   level 0: ordering doctor emailed (at once, NotificationsHandlers)
 *   level 1 (after 15 min): ordering doctor again + the patient's other treating doctors
 *   level 2 (after 30 min): the on-call inbox (ESCALATION_EMAIL)
 * acknowledgedAt (from clinical's lab_result.acknowledged) stops it.
 */
@Entity('critical_alerts')
@Check('CHK_critical_alerts_level', '"level" BETWEEN 0 AND 2')
@Index('IDX_critical_alerts_due', ['nextEscalationAt'], {
  where: '"acknowledged_at" IS NULL AND "next_escalation_at" IS NOT NULL',
})
export class CriticalAlert {
  @PrimaryColumn('uuid')
  labResultId: string;

  @Column('uuid')
  patientId: string;

  @Column('uuid')
  labOrderId: string;

  @Column('uuid')
  orderedBy: string;

  @CreateDateColumn({ type: 'timestamptz' })
  raisedAt: Date;

  @Column({ type: 'int', default: 0 })
  level: number;

  /** null = nothing more to do (acknowledged, or top level reached). */
  @Column({ type: 'timestamptz', nullable: true })
  nextEscalationAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  acknowledgedAt: Date | null;
}

/**
 * One reminder per appointment, ~24 h before (from admissions' appointment.changed).
 * status: pending -> sent | no_email | failed | not_needed (cancelled, already past).
 */
@Entity('appointment_reminders')
@Check(
  'CHK_appointment_reminders_status',
  `"status" IN ('pending', 'sent', 'no_email', 'failed', 'not_needed')`,
)
@Index('IDX_appointment_reminders_due', ['startsAt'], {
  where: `"status" = 'pending'`,
})
export class AppointmentReminder {
  @PrimaryColumn('uuid')
  appointmentId: string;

  @Column('uuid')
  patientId: string;

  @Column('timestamptz')
  startsAt: Date;

  /** The appointment's own status (booked/cancelled/...), kept current from events. */
  @Column('text')
  appointmentStatus: string;

  @Column({ type: 'text', default: 'pending' })
  status: 'pending' | 'sent' | 'no_email' | 'failed' | 'not_needed';

  @Column({ type: 'timestamptz', nullable: true })
  handledAt: Date | null;

  @Column('int')
  version: number;
}

export const ALERT_ENTITIES = [CriticalAlert, AppointmentReminder];
