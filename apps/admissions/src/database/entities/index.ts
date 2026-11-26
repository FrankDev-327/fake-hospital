/**
 * Every admissions-service entity, listed explicitly. orm.ts uses this list for the app and
 * the TypeORM CLI. A new entity must be added here.
 */
import { ACCESS_ENTITIES } from '@hospital/access';
import { OutboxEvent, ProcessedEvent } from '@hospital/events';
import {
  Admission,
  BedStay,
  DischargeStepRow,
  EncounterCopy,
} from './admission.entities.js';
import { Bed, Room, Ward } from './ward.entities.js';
import { APPOINTMENT_ENTITIES } from './appointment.entities.js';
import { DELIVERY_ENTITIES } from './delivery.entities.js';

export const ENTITIES = [
  Ward,
  Room,
  Bed,
  Admission,
  BedStay,
  DischargeStepRow,
  EncounterCopy,
  ...APPOINTMENT_ENTITIES,
  ...DELIVERY_ENTITIES,
  OutboxEvent,
  ProcessedEvent,
  ...ACCESS_ENTITIES,
];

export { Admission, Bed, BedStay, DischargeStepRow, EncounterCopy, Room, Ward };
