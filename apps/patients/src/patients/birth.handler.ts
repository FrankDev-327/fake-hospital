import { Injectable } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import {
  BIRTH_REGISTER_PATIENT_REQUESTED,
  BIRTH_STEP_DONE,
  BIRTH_STEP_FAILED,
  BIRTHS_TOPIC,
} from '@hospital/contracts';
import type {
  BirthRegisterPatientRequest,
  BirthStepReply,
} from '@hospital/contracts';
import { EventConsumer, OutboxService } from '@hospital/events';
import { PatientsService } from './patients.service.js';

/**
 * Patients' part of the birth saga: the newborn's record + the link to the mother, then the
 * reply to admissions. All in the consumer's transaction (with the outbox).
 */
@Injectable()
export class BirthHandler implements OnModuleInit {
  constructor(
    private readonly consumer: EventConsumer,
    private readonly patients: PatientsService,
    private readonly outbox: OutboxService,
  ) {}

  onModuleInit() {
    this.consumer.on<BirthRegisterPatientRequest>(
      BIRTHS_TOPIC,
      BIRTH_REGISTER_PATIENT_REQUESTED,
      'birth-register-patient',
      async (event, m) => {
        const r = event.payload;
        const result = await this.patients.registerNewborn(
          m,
          r,
          event.requestId,
        );
        const reply: BirthStepReply = result.ok
          ? { babyPatientId: r.babyPatientId, step: 'register_patient' }
          : {
              babyPatientId: r.babyPatientId,
              step: 'register_patient',
              reason: result.reason,
            };
        await this.outbox.add(m, {
          topic: BIRTHS_TOPIC,
          key: r.babyPatientId,
          type: result.ok ? BIRTH_STEP_DONE : BIRTH_STEP_FAILED,
          payload: reply as unknown as Record<string, unknown>,
          requestId: event.requestId,
        });
      },
    );
  }
}
