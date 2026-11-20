import { Injectable } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import { AUDIT_EVENT_TYPE, AUDIT_TOPIC } from '@hospital/contracts';
import type { AuditRecord } from '@hospital/contracts';
import { EventConsumer } from '@hospital/events';
import { AuditEvent } from './database/entities/audit-event.entity.js';

/**
 * Stores every service's audit records. The EventConsumer runs this in a transaction together
 * with the processed_events row, so a record redelivered by Kafka is stored once.
 * occurredAt is when the action happened (outbox row time), not when it arrived here.
 */
@Injectable()
export class AuditHandler implements OnModuleInit {
  constructor(private readonly consumer: EventConsumer) {}

  onModuleInit() {
    this.consumer.on<AuditRecord>(
      AUDIT_TOPIC,
      AUDIT_EVENT_TYPE,
      'store-audit-record',
      async (event, m) => {
        const r = event.payload;
        await m.insert(AuditEvent, {
          occurredAt: new Date(event.occurredAt),
          actorId: r.actorId,
          actorRole: r.actorRole,
          action: r.action,
          entityType: r.entityType,
          entityId: r.entityId,
          patientId: r.patientId,
          ip: r.ip,
          userAgent: r.userAgent,
          requestId: event.requestId,
          reason: r.reason,
          metadata: {
            ...(r.metadata ?? {}),
            source: event.source,
            eventId: event.id,
          },
        });
      },
    );
  }
}
