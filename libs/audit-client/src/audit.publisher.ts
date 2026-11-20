import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { AUDIT_EVENT_TYPE, AUDIT_TOPIC } from '@hospital/contracts';
import type { AuditRecord } from '@hospital/contracts';
import { OutboxService } from '@hospital/events';
import type { RequestMeta } from './request-meta.js';

/**
 * Writes an audit record to the outbox, inside the caller's transaction: the action and its
 * audit record are saved together or not at all. The audit service stores it from Kafka.
 */
@Injectable()
export class AuditPublisher {
  constructor(private readonly outbox: OutboxService) {}

  async record(
    manager: EntityManager,
    meta: RequestMeta,
    record: Partial<AuditRecord> & Pick<AuditRecord, 'action'>,
  ): Promise<void> {
    const payload: AuditRecord = {
      actorId: null,
      actorRole: null,
      entityType: null,
      entityId: null,
      patientId: null,
      reason: null,
      metadata: null,
      ...record,
      ip: meta.ip,
      userAgent: meta.userAgent,
    };
    await this.outbox.add(manager, {
      topic: AUDIT_TOPIC,
      key: payload.patientId ?? payload.actorId ?? 'system',
      type: AUDIT_EVENT_TYPE,
      payload: payload as unknown as Record<string, unknown>,
      requestId: meta.requestId,
    });
  }
}
