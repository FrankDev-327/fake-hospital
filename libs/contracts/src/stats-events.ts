/**
 * De-identified facts for hospital statistics (reporting service), same idea as
 * diagnosis.recorded: NO patient id, no name, no free text. Each carries the id of the
 * THING (admission, administration), never of the person, so reporting can dedupe and follow
 * it without knowing who it was. All three topics are compacted (one event per key, kept),
 * so a new reporting database can be rebuilt from them.
 */
import type { NewbornSex } from './births-events.js';

/** Age at admission, in whole years. '0-1' = under one year old. */
export const AGE_GROUPS = [
  '0-1',
  '1-17',
  '18-39',
  '40-64',
  '65-79',
  '80+',
] as const;
export type AgeGroup = (typeof AGE_GROUPS)[number];

/** Whole years between two local dates (YYYY-MM-DD), then the group. */
export function ageGroupOn(dateOfBirth: string, onDay: string): AgeGroup {
  const [by, bm, bd] = dateOfBirth.split('-').map(Number);
  const [y, m, d] = onDay.split('-').map(Number);
  const years = y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
  if (years < 1) return '0-1';
  if (years < 18) return '1-17';
  if (years < 40) return '18-39';
  if (years < 65) return '40-64';
  if (years < 80) return '65-79';
  return '80+';
}

/**
 * Patients knows the date of birth, admissions knows the admission: when patients sees a new
 * admission (admission.changed), it publishes only the age GROUP for that admission id.
 * Keyed by admissionId.
 */
export const ADMISSION_STATS_TOPIC = 'patients.admission-stats';
export const ADMISSION_AGE_RECORDED = 'admission.age_group.recorded';

export interface AdmissionAgeRecorded {
  admissionId: string;
  ageGroup: AgeGroup;
}

/**
 * A baby was born here (admissions, in the birth's transaction). admissionId = the baby's own
 * admission (its cot), not the baby's patient id. Keyed by admissionId.
 */
export const BIRTH_STATS_TOPIC = 'admissions.birth-stats';
export const BIRTH_RECORDED = 'birth.recorded';

export interface BirthRecorded {
  admissionId: string;
  sex: NewbornSex;
  bornAt: string;
}

/**
 * A dose was given, skipped or refused (medication, in the same transaction). Drug from the
 * catalog (name + ATC), never the dose amount, the note or who. Keyed by administrationId.
 */
export const DOSE_STATS_TOPIC = 'medication.dose-stats';
export const DOSE_RECORDED = 'dose.recorded';

export interface DoseRecorded {
  administrationId: string;
  medicationId: string;
  medicationName: string;
  atcCode: string;
  status: 'given' | 'skipped' | 'refused';
  administeredAt: string;
}
