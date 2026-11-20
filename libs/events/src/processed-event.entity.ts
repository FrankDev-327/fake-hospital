import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * Inbox / dedupe table for consumers. Inserted in the same transaction as the handler's own
 * writes: if the event id is already here, the handler is skipped. That turns Kafka's "at
 * least once" into "the effect happens once".
 */
@Entity('processed_events')
export class ProcessedEvent {
  @PrimaryColumn('uuid')
  eventId: string;

  /** Handler name, so two handlers in one service can each process the same event once. */
  @PrimaryColumn('text')
  handler: string;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  processedAt: Date;
}
