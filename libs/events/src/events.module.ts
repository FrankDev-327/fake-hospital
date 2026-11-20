import { Module } from '@nestjs/common';
import type { DynamicModule, Provider } from '@nestjs/common';
import { createKafka, KAFKA } from './kafka.js';
import { EVENTS_OPTIONS } from './events.options.js';
import type { EventsOptions } from './events.options.js';
import { OutboxService } from './outbox.service.js';
import { OutboxRelay } from './outbox-relay.js';
import { EventConsumer } from './event-consumer.js';
import { BroadcastConsumer } from './broadcast-consumer.js';

/**
 *   EventsModule.forRoot({ serviceName: 'identity', publish: true })
 *   EventsModule.forRoot({ serviceName: 'audit', consume: true })
 *
 * Needs TypeOrmModule.forRoot in the same app, with OutboxEvent (publish) and/or
 * ProcessedEvent (consume) in its entity list and their tables migrated.
 */
@Module({})
export class EventsModule {
  static forRoot(options: EventsOptions): DynamicModule {
    const providers: Provider[] = [
      { provide: EVENTS_OPTIONS, useValue: options },
      { provide: KAFKA, useFactory: () => createKafka(options.serviceName) },
    ];
    const exports: Provider[] = [];
    if (options.publish) {
      providers.push(OutboxService, OutboxRelay);
      exports.push(OutboxService);
    }
    if (options.consume) {
      providers.push(EventConsumer);
      exports.push(EventConsumer);
    }
    if (options.broadcast) {
      providers.push(BroadcastConsumer);
      exports.push(BroadcastConsumer);
    }
    return { module: EventsModule, global: true, providers, exports };
  }
}
