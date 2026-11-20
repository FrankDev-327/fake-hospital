import { Inject, Injectable, Logger } from '@nestjs/common';
import type {
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import type { Consumer, Kafka } from 'kafkajs';
import { KAFKA } from './kafka.js';
import { EVENTS_OPTIONS } from './events.options.js';
import type { EventsOptions } from './events.options.js';
import type { EventEnvelope } from './event-envelope.js';

const RESTART_DELAY_MS = 5_000;

export type BroadcastHandler = (event: EventEnvelope, topic: string) => void;

/**
 * A consumer where EVERY copy of the service gets EVERY event (normal consumers share the work:
 * each event goes to one copy). For pushing to screens: each copy holds different open
 * connections, so each must see everything.
 *   - its own consumer group per process (service + host + random), starting at "now"
 *     (old events are of no use to a live screen)
 *   - no inbox/transaction: handlers only push to sockets; a lost push is fine, the screen
 *     refreshes through the normal API anyway
 */
@Injectable()
export class BroadcastConsumer
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(BroadcastConsumer.name);
  private readonly consumer: Consumer;
  private readonly topics = new Set<string>();
  private readonly handlers: BroadcastHandler[] = [];
  private stopped = false;

  constructor(
    @Inject(KAFKA) kafka: Kafka,
    @Inject(EVENTS_OPTIONS) options: EventsOptions,
  ) {
    this.consumer = kafka.consumer({
      groupId: `${options.serviceName}-broadcast-${hostname()}-${randomUUID().slice(0, 8)}`,
    });
  }

  listen(topics: string[], handler: BroadcastHandler) {
    topics.forEach((t) => this.topics.add(t));
    this.handlers.push(handler);
  }

  onApplicationBootstrap() {
    if (this.topics.size) void this.start();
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
          topics: [...this.topics],
          fromBeginning: false,
        });
        await this.consumer.run({
          eachMessage: async ({ topic, message }) => {
            let event: EventEnvelope;
            try {
              event = JSON.parse(
                message.value?.toString() ?? '',
              ) as EventEnvelope;
            } catch {
              return;
            }
            for (const handler of this.handlers) {
              try {
                handler(event, topic);
              } catch (error) {
                this.logger.warn(
                  `broadcast handler failed: ${(error as Error).message}`,
                );
              }
            }
          },
        });
        return;
      } catch (error) {
        this.logger.warn(
          `broadcast consumer start failed, retrying: ${(error as Error).message}`,
        );
        await this.consumer.disconnect().catch(() => undefined);
        await new Promise((r) => setTimeout(r, RESTART_DELAY_MS));
      }
    }
  }
}
