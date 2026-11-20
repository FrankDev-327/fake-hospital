/** ChartKeys (per-patient key + row-bound sealing) lives in @hospital/crypto. */
export { ChartKeys } from '@hospital/crypto';

/** Field names in the AAD. Never rename once data exists. */
export const FIELDS = {
  encounterReason: 'encounters.reason',
  noteBody: 'clinical_notes.body',
  diagnosisNote: 'diagnoses.note',
  allergySubstance: 'allergies.substance',
  allergyReaction: 'allergies.reaction',
} as const;
