import { Inject, Injectable, Logger } from '@nestjs/common';
import type {
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { EntityManager } from 'typeorm';
import type { Consumer, Kafka } from 'kafkajs';
import { runWithRequestId } from '@hospital/logging';
import { counter } from '@hospital/metrics';

/** Every handled event: result ok | duplicate | error | unparseable (labels: codes only). */
const consumed = counter({
  name: 'events_consumed_total',
  help: 'Kafka events handled, by handler and result',
  labelNames: ['topic', 'handler', 'result'] as const,
});
import { KAFKA } from './kafka.js';
import { EVENTS_OPTIONS } from './events.options.js';
import type { EventsOptions } from './events.options.js';
import type { EventEnvelope } from './event-envelope.js';

const RESTART_DELAY_MS = 5_000;

/** Gets the transaction's EntityManager: write through it so the dedupe row and the work commit together. */
export type EventHandler<T = Record<string, unknown>> = (
  event: EventEnvelope<T>,
  manager: EntityManager,
) => Promise<void>;

interface Registration {
  name: string;
  handler: EventHandler;
}

/**
 * Consumes Kafka events with a handler registry:
 *
 *   onModuleInit() { this.consumer.on('identity.assignment', 'assignment.started', 'access.grant', (e, m) => ...) }
 *
 * - Handlers register in their own onModuleInit; the consumer starts in onApplicationBootstrap,
 *   which runs after every onModuleInit. Starting earlier would commit offsets of messages
 *   that found no handler yet (lost events).
 * - Each handler runs in a transaction that first inserts (event id, handler name) into
 *   processed_events. Already there = duplicate delivery, skipped.
 * - Unparseable JSON is skipped (retrying can never fix it). A handler error is rethrown so
 *   kafkajs retries the message instead of committing it.
 * - Startup doesn't wait for Kafka: if it's down, the service still serves requests and the
 *   consumer keeps trying to connect in the background.
 */
@Injectable()
export class EventConsumer
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(EventConsumer.name);
  private readonly consumer: Consumer;
  /** topic -> event type -> handlers */
  private readonly registry = new Map<string, Map<string, Registration[]>>();
  private stopped = false;

  constructor(
    private readonly dataSource: DataSource,
    @Inject(KAFKA) kafka: Kafka,
    @Inject(EVENTS_OPTIONS) options: EventsOptions,
  ) {
    this.consumer = kafka.consumer({ groupId: options.serviceName });
  }

  on<T = Record<string, unknown>>(
    topic: string,
    type: string,
    name: string,
    handler: EventHandler<T>,
  ) {
    const byType =
      this.registry.get(topic) ?? new Map<string, Registration[]>();
    byType.set(type, [
      ...(byType.get(type) ?? []),
      { name, handler: handler as EventHandler },
    ]);
    this.registry.set(topic, byType);
  }

  onApplicationBootstrap() {
    if (this.registry.size === 0) return;
    void this.start();
  }

  async onApplicationShutdown() {
    this.stopped = true;
    await this.consumer.disconnect().catch(() => undefined);
  }

  private async start() {
    while (!this.stopped) {
      try {
        await this.consumer.connect();
        await this.consumer.subscribe({
          topics: [...this.registry.keys()],
          fromBeginning: true,
        });
        await this.consumer.run({
          eachMessage: ({ topic, message }) =>
            this.handle(topic, message.value),
        });
        return;
      } catch (error) {
        this.logger.warn(
          `consumer start failed, retrying in ${RESTART_DELAY_MS}ms: ${(error as Error).message}`,
        );
        await this.consumer.disconnect().catch(() => undefined);
        await new Promise((resolve) => setTimeout(resolve, RESTART_DELAY_MS));
      }
    }
  }

  private async handle(topic: string, value: Buffer | null) {
    let event: EventEnvelope;
    try {
      event = JSON.parse(value?.toString() ?? '') as EventEnvelope;
    } catch {
      this.logger.error(`skipping unparseable message on ${topic}`);
      consumed.inc({ topic, handler: 'none', result: 'unparseable' });
      return;
    }
    const registrations = this.registry.get(topic)?.get(event.type) ?? [];
    for (const { name, handler } of registrations) {
      // logs written while handling carry the request id of the request that caused the event
      try {
        const result = await runWithRequestId(event.requestId, () =>
          this.dataSource.transaction(async (manager) => {
            const inserted = (await manager.query(
              `INSERT INTO processed_events (event_id, handler) VALUES ($1, $2)
           ON CONFLICT DO NOTHING RETURNING event_id`,
              [event.id, name],
            )) as unknown[];
            if (inserted.length === 0) return 'duplicate';
            await handler(event, manager);
            return 'ok';
          }),
        );
        consumed.inc({ topic, handler: name, result });
      } catch (error) {
        consumed.inc({ topic, handler: name, result: 'error' });
        throw error; // kafkajs retries
      }
    }
  }
}
