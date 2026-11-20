/**
 * Every medication-service entity, listed explicitly. orm.ts uses this list for the app and
 * the TypeORM CLI. A new entity must be added here.
 */
import { ACCESS_ENTITIES } from '@hospital/access';
import { PatientKey } from '@hospital/crypto';
import { OutboxEvent, ProcessedEvent } from '@hospital/events';
import { AllergyCopy, EncounterCopy, FeedState } from './copies.entity.js';
import { MedicationAdministration } from './medication-administration.entity.js';
import { Medication } from './medication.entity.js';
import { Prescription } from './prescription.entity.js';

export const ENTITIES = [
  Medication,
  Prescription,
  MedicationAdministration,
  AllergyCopy,
  EncounterCopy,
  FeedState,
  PatientKey,
  OutboxEvent,
  ProcessedEvent,
  ...ACCESS_ENTITIES,
];

export {
  AllergyCopy,
  EncounterCopy,
  FeedState,
  Medication,
  MedicationAdministration,
  Prescription,
};
