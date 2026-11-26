import { Injectable } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import {
  BIRTH_OPEN_ENCOUNTER_REQUESTED,
  BIRTH_STEP_DONE,
  BIRTHS_TOPIC,
} from '@hospital/contracts';
import type {
  BirthOpenEncounterRequest,
  BirthStepReply,
} from '@hospital/contracts';
import { EventConsumer, OutboxService } from '@hospital/events';
import { EncountersService } from './encounters.service.js';

/**
 * Clinical's part of the birth saga: open the newborn's inpatient visit (so vitals, Apgar,
 * notes and prescriptions have somewhere to go), then reply to admissions.
 */
@Injectable()
export class BirthEncounterHandler implements OnModuleInit {
  constructor(
    private readonly consumer: EventConsumer,
    private readonly encounters: EncountersService,
    private readonly outbox: OutboxService,
  ) {}

  onModuleInit() {
    this.consumer.on<BirthOpenEncounterRequest>(
      BIRTHS_TOPIC,
      BIRTH_OPEN_ENCOUNTER_REQUESTED,
      'birth-open-encounter',
      async (event, m) => {
        await this.encounters.openForBirth(m, event.payload, event.requestId);
        const reply: BirthStepReply = {
          babyPatientId: event.payload.babyPatientId,
          step: 'open_encounter',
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
