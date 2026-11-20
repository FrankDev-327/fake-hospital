import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
} from 'typeorm';
import type { StaffRole } from '@hospital/contracts';

/** Staff contact copy (from identity's staff.changed). Work email only: identity owns the rest. */
@Entity('staff_contacts')
@Index('UQ_staff_contacts_inbox_code', ['inboxCode'], {
  unique: true,
  where: '"inbox_code" IS NOT NULL',
})
export class StaffContact {
  @PrimaryColumn('uuid')
  staffId: string;

  @Column('text')
  role: StaffRole;

  @Column('text')
  email: string;

  /** Doctors only: the docs+<inboxCode>@ address for email intake. */
  @Column({ type: 'text', nullable: true })
  inboxCode: string | null;

  @Column('boolean')
  isActive: boolean;

  @Column('int')
  version: number;
}

export const NOTIFICATION_STATUSES = ['sent', 'failed'] as const;
export type NotificationStatus = (typeof NOTIFICATION_STATUSES)[number];

/**
 * One row per notification. sourceEventId is unique: the same event delivered twice by Kafka
 * sends ONE email. "failed" = gave up without retrying (e.g. no email for that doctor): it needs
 * a human, so it's counted and logged (metric + alert in slice 11).
 */
@Entity('notifications')
@Check('CHK_notifications_status', `"status" IN ('sent', 'failed')`)
@Check('CHK_notifications_error', `"status" = 'sent' OR "error" IS NOT NULL`)
@Index('UQ_notifications_source_event_id', ['sourceEventId'], { unique: true })
@Index('IDX_notifications_recipient', ['recipientStaffId', 'createdAt'])
export class Notification {
  @PrimaryColumn({ type: 'uuid', default: () => 'uuidv7()' })
  id: string;

  /** e.g. critical_lab_result */
  @Column('text')
  kind: string;

  @Column('uuid')
  sourceEventId: string;

  @Column('uuid')
  recipientStaffId: string;

  /** For the audit trail and support: which patient it was about (id only). */
  @Column('uuid')
  patientId: string;

  @Column('text')
  status: NotificationStatus;

  @Column({ type: 'text', nullable: true })
  error: string | null;

  /** SES message id, to find the email in SES/Floci. */
  @Column({ type: 'text', nullable: true })
  providerMessageId: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
