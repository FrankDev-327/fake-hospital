import {
  Check,
  Column,
  Entity,
  Index,
  PrimaryColumn,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { oneOf } from '@hospital/db';
import { STAFF_ROLES } from '@hospital/contracts';
import type { StaffRole } from '@hospital/contracts';

/**
 * Who read or changed what, when and from where. Covers reads too (who opened a chart).
 *
 * The table itself is created with raw SQL (see migration CreateAuditEvents): it is partitioned
 * by month on occurredAt and append-only (a trigger rejects UPDATE and DELETE). Old months are
 * removed by dropping a partition. No foreign keys on purpose: the log must outlive anything
 * it points at. Never put personal data in metadata.
 */
@Entity('audit_events')
@Check(
  'CHK_audit_events_actor_role',
  `"actor_role" IS NULL OR ${oneOf('actor_role', STAFF_ROLES)}`,
)
@Index('IDX_audit_events_patient_id_occurred_at', ['patientId', 'occurredAt'])
@Index('IDX_audit_events_actor_id_occurred_at', ['actorId', 'occurredAt'])
export class AuditEvent {
  @PrimaryGeneratedColumn('identity', {
    type: 'bigint',
    generatedIdentity: 'ALWAYS',
  })
  id: string; // pg returns bigint as string

  /** Partition key, so it is part of the primary key. */
  @PrimaryColumn({ type: 'timestamptz', default: () => 'now()' })
  occurredAt: Date;

  /** null for the system or a webhook. */
  @Column({ type: 'uuid', nullable: true })
  actorId: string | null;

  @Column({ type: 'text', nullable: true })
  actorRole: StaffRole | null;

  /** read, create, update, sign, amend, print, break_glass, login... */
  @Column('text')
  action: string;

  @Column({ type: 'text', nullable: true })
  entityType: string | null;

  @Column({ type: 'uuid', nullable: true })
  entityId: string | null;

  /** Set whenever the action touches a patient: answers "who looked at my data". */
  @Column({ type: 'uuid', nullable: true })
  patientId: string | null;

  @Column({ type: 'inet', nullable: true })
  ip: string | null;

  @Column({ type: 'text', nullable: true })
  userAgent: string | null;

  /** Trace / request id, to find the matching logs. */
  @Column({ type: 'text', nullable: true })
  requestId: string | null;

  /** Required for break-the-glass and other actions that need a justification. */
  @Column({ type: 'text', nullable: true })
  reason: string | null;

  @Column({ type: 'jsonb', nullable: true })
  metadata: Record<string, unknown> | null;
}
