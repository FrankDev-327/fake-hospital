import { Injectable } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import {
  BIRTH_GRANT_ACCESS_REQUESTED,
  BIRTH_STEP_DONE,
  BIRTHS_TOPIC,
} from '@hospital/contracts';
import type {
  BirthGrantAccessRequest,
  BirthStepReply,
} from '@hospital/contracts';
import { EventConsumer, OutboxService } from '@hospital/events';
import { AssignmentsService } from './assignments.service.js';

/**
 * Identity's part of the birth saga: the newborn's primary doctor and the delivery team's
 * first-hour access, then the reply to admissions. Rows, their access events and the reply
 * commit together (consumer's transaction + outbox).
 */
@Injectable()
export class BirthAccessHandler implements OnModuleInit {
  constructor(
    private readonly consumer: EventConsumer,
    private readonly assignments: AssignmentsService,
    private readonly outbox: OutboxService,
  ) {}

  onModuleInit() {
    this.consumer.on<BirthGrantAccessRequest>(
      BIRTHS_TOPIC,
      BIRTH_GRANT_ACCESS_REQUESTED,
      'birth-grant-access',
      async (event, m) => {
        await this.assignments.grantBirthAccess(
          m,
          event.payload,
          event.requestId,
        );
        const reply: BirthStepReply = {
          babyPatientId: event.payload.babyPatientId,
          step: 'grant_access',
        };
        await this.outbox.add(m, {
          topic: BIRTHS_TOPIC,
          key: event.payload.babyPatientId,
          type: BIRTH_STEP_DONE,
          payload: reply as unknown as Record<string, unknown>,
          requestId: event.requestId,
        });
      },
    );
  }
}
