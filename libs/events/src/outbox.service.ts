import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { currentRequestId } from '@hospital/logging';
import { OutboxEvent } from './outbox-event.entity.js';
import type { NewEvent } from './event-envelope.js';

@Injectable()
export class OutboxService {
  /**
   * Adds an event to the outbox. Always pass the EntityManager of the transaction that
   * changes the data, so both are saved or neither is:
   *
   *   await dataSource.transaction(async (m) => {
   *     await m.save(assignment);
   *     await outbox.add(m, { topic: 'identity.assignment', key: assignment.id, type: 'assignment.started', payload: {...} });
   *   });
   */
  async add(manager: EntityManager, event: NewEvent): Promise<void> {
    if (!manager.queryRunner?.isTransactionActive) {
      throw new Error(
        'OutboxService.add must run inside the transaction that changes the data',
      );
    }
    // save() of a new entity = one INSERT (insert() can't type a jsonb Record column)
    await manager.save(
      manager.create(OutboxEvent, {
        topic: event.topic,
        key: event.key,
        type: event.type,
        payload: event.payload,
        requestId: event.requestId ?? currentRequestId() ?? null,
      }),
    );
  }
}
