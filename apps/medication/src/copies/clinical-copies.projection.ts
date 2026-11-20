import { Injectable } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import {
  ALLERGIES_TOPIC,
  ALLERGY_CHANGED,
  ALLERGY_FEED_HEARTBEAT,
  ENCOUNTER_CHANGED,
  ENCOUNTERS_TOPIC,
} from '@hospital/contracts';
import type { AllergyChanged, EncounterChanged } from '@hospital/contracts';
import { EventConsumer } from '@hospital/events';

export const ALLERGY_FEED = 'allergies';

/**
 * Keeps allergy_copy, encounter_copy and the allergy feed's freshness up to date from
 * clinical's events. Upserts keep the highest version, so a late or repeated event never
 * puts an old state back.
 */
@Injectable()
export class ClinicalCopiesProjection implements OnModuleInit {
  constructor(private readonly consumer: EventConsumer) {}

  onModuleInit() {
    this.consumer.on<AllergyChanged>(
      ALLERGIES_TOPIC,
      ALLERGY_CHANGED,
      'allergy-copy',
      async (event, m) => {
        const a = event.payload;
        await m.query(
          `INSERT INTO allergy_copy (allergy_id, patient_id, atc_code, severity, status, version)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (allergy_id) DO UPDATE
           SET patient_id = EXCLUDED.patient_id, atc_code = EXCLUDED.atc_code,
               severity = EXCLUDED.severity, status = EXCLUDED.status, version = EXCLUDED.version
         WHERE allergy_copy.version < EXCLUDED.version`,
          [
            a.allergyId,
            a.patientId,
            a.atcCode,
            a.severity,
            a.status,
            a.version,
          ],
        );
      },
    );

    // The heartbeat time says "the allergy copy is complete up to here".
    this.consumer.on(
      ALLERGIES_TOPIC,
      ALLERGY_FEED_HEARTBEAT,
      'allergy-feed-heartbeat',
      async (event, m) => {
        await m.query(
          `INSERT INTO feed_state (feed, last_event_at) VALUES ($1, $2)
         ON CONFLICT (feed) DO UPDATE SET last_event_at = EXCLUDED.last_event_at
         WHERE feed_state.last_event_at < EXCLUDED.last_event_at`,
          [ALLERGY_FEED, event.occurredAt],
        );
      },
    );

    this.consumer.on<EncounterChanged>(
      ENCOUNTERS_TOPIC,
      ENCOUNTER_CHANGED,
      'encounter-copy',
      async (event, m) => {
        const e = event.payload;
        await m.query(
          `INSERT INTO encounter_copy (encounter_id, patient_id, type, status, version)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (encounter_id) DO UPDATE
           SET patient_id = EXCLUDED.patient_id, type = EXCLUDED.type,
               status = EXCLUDED.status, version = EXCLUDED.version
         WHERE encounter_copy.version < EXCLUDED.version`,
          [e.encounterId, e.patientId, e.type, e.status, e.version],
        );
      },
    );
  }
}
