import { Injectable } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import {
  CLOSE_ENCOUNTER_DONE,
  CLOSE_ENCOUNTER_FAILED,
  CLOSE_ENCOUNTER_REQUESTED,
  DISCHARGE_TOPIC,
} from '@hospital/contracts';
import type {
  DischargeStepReply,
  DischargeStepRequest,
} from '@hospital/contracts';
import { EventConsumer, OutboxService } from '@hospital/events';
import { EncountersService } from './encounters.service.js';

/**
 * Clinical's part of the discharge saga: close the inpatient visit, then reply to admissions.
 * The visit change, its encounter.changed event and the reply commit together (consumer's
 * transaction + outbox).
 */
@Injectable()
export class DischargeHandler implements OnModuleInit {
  constructor(
    private readonly consumer: EventConsumer,
    private readonly encounters: EncountersService,
    private readonly outbox: OutboxService,
  ) {}

  onModuleInit() {
    this.consumer.on<DischargeStepRequest>(
      DISCHARGE_TOPIC,
      CLOSE_ENCOUNTER_REQUESTED,
      'discharge-close-encounter',
      async (event, m) => {
        const r = event.payload;
        const result = await this.encounters.finishForDischarge(
          m,
          r.patientId,
          r.encounterId,
          r.requestedBy,
          event.requestId,
        );
        const reply: DischargeStepReply = result.ok
          ? { admissionId: r.admissionId }
          : {
              admissionId: r.admissionId,
              reason: result.reason,
              details: result.details,
            };
        await this.outbox.add(m, {
          topic: DISCHARGE_TOPIC,
          key: r.admissionId,
          type: result.ok ? CLOSE_ENCOUNTER_DONE : CLOSE_ENCOUNTER_FAILED,
          payload: reply as unknown as Record<string, unknown>,
          requestId: event.requestId,
        });
      },
    );
  }
}
