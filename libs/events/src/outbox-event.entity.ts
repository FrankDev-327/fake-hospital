import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

/**
 * Transactional outbox. An event is inserted in the SAME transaction as the data change, so
 * "data saved but event lost" (or the other way round) can't happen. The relay publishes
 * unpublished rows to Kafka afterwards.
 */
@Entity('outbox_events')
@Index('IDX_outbox_events_unpublished', ['id'], {
  where: '"published_at" IS NULL',
})
export class OutboxEvent {
  @PrimaryColumn({ type: 'uuid', default: () => 'uuidv7()' })
  id: string;

  @Column('text')
  topic: string;

  @Column('text')
  key: string;

  @Column('text')
  type: string;

  @Column('jsonb')
  payload: Record<string, unknown>;

  @Column({ type: 'text', nullable: true })
  requestId: string | null;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  createdAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  publishedAt: Date | null;

  @Column({ type: 'int', default: 0 })
  attempts: number;
}
