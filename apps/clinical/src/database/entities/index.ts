/**
 * Every clinical-service entity, listed explicitly. orm.ts uses this list for the app and the
 * TypeORM CLI. A new entity must be added here.
 */
import { ACCESS_ENTITIES } from '@hospital/access';
import { PatientKey } from '@hospital/crypto';
import { OutboxEvent, ProcessedEvent } from '@hospital/events';
import { Allergy } from './allergy.entity.js';
import { ClinicalNote } from './clinical-note.entity.js';
import { Diagnosis } from './diagnosis.entity.js';
import { Encounter } from './encounter.entity.js';
import { Icd10Code } from './icd10-code.entity.js';
import { Observation } from './observation.entity.js';
import { LAB_ENTITIES } from './lab.entities.js';

export const ENTITIES = [
  PatientKey,
  Encounter,
  Icd10Code,
  Diagnosis,
  ClinicalNote,
  Allergy,
  Observation,
  ...LAB_ENTITIES,
  OutboxEvent,
  ProcessedEvent,
  ...ACCESS_ENTITIES,
];

export {
  Observation,
  Allergy,
  ClinicalNote,
  Diagnosis,
  Encounter,
  Icd10Code,
  PatientKey,
};
