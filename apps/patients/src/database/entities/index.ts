/**
 * Every patients-service entity, listed explicitly. orm.ts uses this list for the app and the
 * TypeORM CLI. A new entity must be added here.
 */
import { ACCESS_ENTITIES } from '@hospital/access';
import { OutboxEvent, ProcessedEvent } from '@hospital/events';
import { AdmittedCopy } from './admitted-copy.entity.js';
import { Consent } from './consent.entity.js';
import { PatientContact } from './patient-contact.entity.js';
import { Patient } from './patient.entity.js';
import { PatientRelation } from './patient-relation.entity.js';

export const ENTITIES = [
  Patient,
  PatientContact,
  PatientRelation,
  Consent,
  AdmittedCopy,
  OutboxEvent,
  ProcessedEvent,
  ...ACCESS_ENTITIES,
];

export { Consent, Patient, PatientContact, PatientRelation };
