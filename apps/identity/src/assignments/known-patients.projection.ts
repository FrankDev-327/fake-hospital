import { Injectable } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import { PATIENT_REGISTERED, PATIENTS_TOPIC } from '@hospital/contracts';
import type { PatientRegistered } from '@hospital/contracts';
import { EventConsumer } from '@hospital/events';

/** Fills known_patients from the patients service. Duplicates are harmless (DO NOTHING + inbox). */
@Injectable()
export class KnownPatientsProjection implements OnModuleInit {
  constructor(private readonly consumer: EventConsumer) {}

  onModuleInit() {
    this.consumer.on<PatientRegistered>(
      PATIENTS_TOPIC,
      PATIENT_REGISTERED,
      'known-patients',
      async (event, m) => {
        await m.query(
          `INSERT INTO known_patients (patient_id, mrn, registered_at)
           VALUES ($1, $2, $3)
           ON CONFLICT (patient_id) DO NOTHING`,
          [event.payload.patientId, event.payload.mrn, event.occurredAt],
        );
      },
    );
  }
}
