import { Inject, Injectable, Logger } from '@nestjs/common';
import type {
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { Kafka, Producer } from 'kafkajs';
import { counter, gauge } from '@hospital/metrics';
import { KAFKA } from './kafka.js';

const published = counter({
  name: 'outbox_published_total',
  help: 'Events published from the outbox to Kafka',
  labelNames: ['topic'] as const,
});
import { EVENTS_OPTIONS } from './events.options.js';
import type { EventsOptions } from './events.options.js';
import type { EventEnvelope } from './event-envelope.js';

const BATCH_SIZE = 100;
const IDLE_DELAY_MS = 500;
const MAX_BACKOFF_MS = 10_000;
const CLEANUP_EVERY_MS = 10 * 60_000;

interface OutboxRow {
  id: string;
  topic: string;
  key: string;
  type: string;
  payload: Record<string, unknown>;
  request_id: string | null;
  created_at: Date;
}

/**
 * Publishes outbox rows to Kafka, in a loop, in every copy of the service.
 *
 * Only one copy publishes at a time: each round takes a transaction-scoped advisory lock
 * (pg_try_advisory_xact_lock). The other copies skip that round. One publisher keeps the
 * per-key order, and if that copy dies its lock is released with its transaction, so another
 * copy takes over on the next round.
 *
 * At least once: if Kafka accepted the batch but marking the rows failed, they are sent again
 * next round. Consumers dedupe by event id (EventConsumer + processed_events).
 *
 * If Kafka is down the service keeps working: rows wait in the table and the loop backs off
 * (up to 10s). That's the reason Kafka isn't a readiness check.
 */
@Injectable()
export class OutboxRelay
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(OutboxRelay.name);
  private readonly producer: Producer;
  private connected = false;
  private stopped = false;
  private timer: NodeJS.Timeout | undefined;
  private failures = 0;
  private lastCleanup = 0;

  constructor(
    private readonly dataSource: DataSource,
    @Inject(KAFKA) private readonly kafka: Kafka,
    @Inject(EVENTS_OPTIONS) private readonly options: EventsOptions,
  ) {
    // Idempotent producer: a retried send can't write the same message twice into a partition.
    this.producer = kafka.producer({
      idempotent: true,
      maxInFlightRequests: 1,
    });
  }

  onApplicationBootstrap() {
    // read at scrape time: how many events wait, and how old the oldest is (Kafka/relay trouble)
    const dataSource = this.dataSource;
    gauge({
      name: 'outbox_unpublished_events',
      help: 'Events in the outbox not published to Kafka yet',
      async collect() {
        const [r] = (await dataSource.query(
          `SELECT count(*)::int AS n FROM outbox_events WHERE published_at IS NULL`,
        )) as { n: number }[];
        this.set(r?.n ?? 0);
      },
    });
    gauge({
      name: 'outbox_oldest_unpublished_seconds',
      help: 'Age of the oldest unpublished outbox event (0 when none)',
      async collect() {
        const [r] = (await dataSource.query(
          `SELECT COALESCE(extract(epoch FROM now() - min(created_at)), 0)::float AS s
             FROM outbox_events WHERE published_at IS NULL`,
        )) as { s: number }[];
        this.set(r?.s ?? 0);
      },
    });
    this.schedule(0);
  }

  async onApplicationShutdown() {
    this.stopped = true;
    clearTimeout(this.timer);
    if (this.connected) await this.producer.disconnect();
  }

  /**
   * Published rows are only needed for a while (debugging, a replay right after an incident).
   * Every 10 min, when the relay is idle, delete published rows older than 3 days, at most
   * 5000 at a time so it never holds long locks. Kafka still has the events; the audit service
   * has the audit records. Unpublished rows are never touched.
   */
  private async cleanupIfDue() {
    if (Date.now() - this.lastCleanup < CLEANUP_EVERY_MS) return;
    this.lastCleanup = Date.now();
    try {
      await this.dataSource.query(
        `DELETE FROM outbox_events
          WHERE id IN (SELECT id FROM outbox_events
                        WHERE published_at < now() - interval '3 days'
                        LIMIT 5000)`,
      );
    } catch (error) {
      this.logger.warn(`outbox cleanup failed: ${(error as Error).message}`);
    }
  }

  private schedule(delayMs: number) {
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.round(), delayMs);
  }

  private async round() {
    try {
      const { published, error } = await this.publishBatch();
      if (error) throw error;
      this.failures = 0;
      if (published < BATCH_SIZE) await this.cleanupIfDue();
      // A full batch means more may be waiting: go again right away.
      this.schedule(published === BATCH_SIZE ? 0 : IDLE_DELAY_MS);
    } catch (error) {
      this.failures += 1;
      const delay = Math.min(
        IDLE_DELAY_MS * 2 ** this.failures,
        MAX_BACKOFF_MS,
      );
      this.logger.warn(
        `outbox publish failed (attempt ${this.failures}), retrying in ${delay}ms: ${(error as Error).message}`,
      );
      this.schedule(delay);
    }
  }

  /**
   * One round: lock, read a batch, send it, mark it published. A failed send is returned, not
   * thrown, so the transaction still commits the attempts counter; round() throws it after.
   */
  private async publishBatch(): Promise<{
    published: number;
    error?: unknown;
  }> {
    return this.dataSource.transaction(async (manager) => {
      const [{ locked }] = (await manager.query(
        `SELECT pg_try_advisory_xact_lock(hashtext('outbox_relay')) AS locked`,
      )) as { locked: boolean }[];
      if (!locked) return { published: 0 };

      const rows = (await manager.query(
        `SELECT id, topic, key, type, payload, request_id, created_at
           FROM outbox_events
          WHERE published_at IS NULL
          ORDER BY id
          LIMIT $1`,
        [BATCH_SIZE],
      )) as OutboxRow[];
      if (rows.length === 0) return { published: 0 };

      await this.ensureConnected();
      const byTopic = new Map<string, OutboxRow[]>();
      for (const row of rows)
        byTopic.set(row.topic, [...(byTopic.get(row.topic) ?? []), row]);

      try {
        await this.producer.sendBatch({
          acks: -1, // all in-sync replicas
          topicMessages: [...byTopic].map(([topic, topicRows]) => ({
            topic,
            // kafkajs: the key goes on each message, not on send()
            messages: topicRows.map((row) => ({
              key: row.key,
              value: JSON.stringify(this.envelope(row)),
              headers: { 'event-id': row.id, 'event-type': row.type },
            })),
          })),
        });
      } catch (error) {
        // Rows stay unpublished; count the attempt so stuck events are visible.
        await manager.query(
          `UPDATE outbox_events SET attempts = attempts + 1 WHERE id = ANY($1::uuid[])`,
          [rows.map((r) => r.id)],
        );
        return { published: 0, error };
      }

      await manager.query(
        `UPDATE outbox_events SET published_at = now() WHERE id = ANY($1::uuid[])`,
        [rows.map((r) => r.id)],
      );
      for (const row of rows) published.inc({ topic: row.topic });
      return { published: rows.length };
    });
  }

  private envelope(row: OutboxRow): EventEnvelope {
    return {
      id: row.id,
      type: row.type,
      source: this.options.serviceName,
      occurredAt: new Date(row.created_at).toISOString(),
      requestId: row.request_id,
      payload: row.payload,
    };
  }

  private topicsReady = false;

  /** Creates the topics this service owns (see EventsOptions.topics). */
  private async ensureTopics() {
    const topics = this.options.topics ?? [];
    if (this.topicsReady || topics.length === 0) return;
    const admin = this.kafka.admin();
    await admin.connect();
    try {
      await admin.createTopics({
        waitForLeaders: true,
        topics: topics.map((t) => ({
          topic: t.name,
          numPartitions: t.partitions ?? 3,
          configEntries: t.compacted
            ? [
                { name: 'cleanup.policy', value: 'compact' },
                { name: 'retention.ms', value: '-1' },
              ]
            : [],
        })),
      }); // resolves false when they already exist
      this.topicsReady = true;
    } finally {
      await admin.disconnect();
    }
  }

  private async ensureConnected() {
    if (this.connected) return;
    await this.ensureTopics();
    await this.producer.connect();
    this.connected = true;
    this.producer.on(this.producer.events.DISCONNECT, () => {
      this.connected = false;
    });
  }
}
