/**
 * Births, ORCHESTRATED by admissions (it owns deliveries, beds and the baby's admission).
 * One topic, keyed by the baby's patient id (one saga = one partition = in order).
 *
 * A nurse or doctor registers the birth in admissions. In ONE transaction admissions makes the
 * ids (baby patient id, baby visit id), puts the baby in a cot (its admission + bed stay: the
 * only step that can fail on business grounds, so it runs first and locally), records the
 * delivery team and sends three commands AT ONCE (they don't depend on each other):
 *
 *   admissions --register_patient.requested--> patients   baby's record + link to the mother
 *              --grant_access.requested-----> identity    primary doctor + team for 1 hour
 *              --open_encounter.requested---> clinical    the baby's inpatient visit
 *              <--birth.step.done (step)----- each of them
 *
 * Every handler is idempotent by the ids it was given (same command twice = nothing new), so
 * a retry after a timeout is always safe and nothing ever has to be undone.
 *
 * No names, no OIB in any payload. bornAt and sex do travel to patients: for a newborn the
 * admission time (admission.changed, admittedAt) already says when it was born, and patients
 * stores both encrypted (born_at_enc) or as it stores sex for everyone.
 */
export const BIRTHS_TOPIC = 'admissions.births';

export const BIRTH_REGISTER_PATIENT_REQUESTED =
  'birth.register_patient.requested';
export const BIRTH_GRANT_ACCESS_REQUESTED = 'birth.grant_access.requested';
export const BIRTH_OPEN_ENCOUNTER_REQUESTED = 'birth.open_encounter.requested';
export const BIRTH_STEP_DONE = 'birth.step.done';
export const BIRTH_STEP_FAILED = 'birth.step.failed';

export const BIRTH_STEPS = [
  'register_patient',
  'grant_access',
  'open_encounter',
] as const;
export type BirthStep = (typeof BIRTH_STEPS)[number];

export type NewbornSex = 'female' | 'male' | 'unknown';

export interface BirthRegisterPatientRequest {
  babyPatientId: string;
  motherPatientId: string;
  /** 1, 2, 3...: twins are "A" and "B" until they have names. */
  birthOrder: number;
  sex: NewbornSex;
  bornAt: string;
  requestedBy: string;
}

export interface BirthGrantAccessRequest {
  babyPatientId: string;
  /** Becomes the baby's primary doctor (unless the baby already has one). */
  primaryDoctorId: string;
  /** The delivery team: each gets kind 'delivery' access until accessEndsAt. */
  doctorIds: string[];
  nurseIds: string[];
  accessEndsAt: string;
  requestedBy: string;
}

export interface BirthOpenEncounterRequest {
  babyPatientId: string;
  /** Made by admissions: the baby's admission already points at it. */
  encounterId: string;
  /** Attending doctor of the visit = the primary doctor. */
  doctorId: string;
  departmentId: string | null;
  requestedBy: string;
}

export interface BirthStepReply {
  babyPatientId: string;
  step: BirthStep;
  /** Only on failed: a code the UI can show (mother_not_found...). */
  reason?: string;
}

/**
 * A delivery changed (labor started, baby born, cancelled). Ids and status only, for live
 * screens following the mother. patientId = the mother.
 */
export const DELIVERY_CHANGED = 'delivery.changed';

export type DeliveryStatus = 'in_labor' | 'delivered' | 'cancelled';

export interface DeliveryChanged {
  deliveryId: string;
  patientId: string;
  status: DeliveryStatus;
  babies: number;
  version: number;
}
