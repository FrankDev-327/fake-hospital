/**
 * Every identity entity, listed explicitly. orm.ts uses this list for the app and the
 * TypeORM CLI. A new entity must be added here.
 */
import { OutboxEvent, ProcessedEvent } from '@hospital/events';
import { BreakGlassReview } from './break-glass-review.entity.js';
import { Department } from './department.entity.js';
import { DoctorNurse } from './doctor-nurse.entity.js';
import { DoctorPatient } from './doctor-patient.entity.js';
import { KnownPatient } from './known-patient.entity.js';
import { NursePatient } from './nurse-patient.entity.js';
import { RefreshToken } from './refresh-token.entity.js';
import { Staff } from './staff.entity.js';

export const ENTITIES = [
  Department,
  BreakGlassReview,
  Staff,
  RefreshToken,
  DoctorNurse,
  DoctorPatient,
  NursePatient,
  KnownPatient,
  OutboxEvent,
  ProcessedEvent,
];

export {
  Department,
  DoctorNurse,
  DoctorPatient,
  KnownPatient,
  NursePatient,
  RefreshToken,
  Staff,
};
