/**
 * Admissions events and the discharge saga.
 *
 * admission.changed: full current state of an admission (compacted, keyed by admissionId).
 * The patients service uses it for the visitor lookup ("where is my mother?"): ward and room
 * only, and only for patients who didn't ask to stay hidden.
 */
export const ADMISSIONS_TOPIC = 'admissions.admissions';
export const ADMISSION_CHANGED = 'admission.changed';

export type AdmissionStatus = 'active' | 'discharging' | 'discharged';

export interface AdmissionChanged {
  admissionId: string;
  patientId: string;
  encounterId: string;
  status: AdmissionStatus;
  /** Current bed; null once discharged. */
  ward: { id: string; code: string; name: string } | null;
  roomCode: string | null;
  bedCode: string | null;
  admittedAt: string;
  dischargedAt: string | null;
  version: number;
}

/** A ward and how many beds it has in service (for occupancy rates). No patients. */
export const WARDS_TOPIC = 'admissions.wards';
export const WARD_CHANGED = 'ward.changed';

export interface WardChanged {
  wardId: string;
  code: string;
  name: string;
  activeBeds: number;
}

/**
 * "Something changed in this ward's beds" (admit, move, discharge, a baby in a cot): ward id
 * ONLY, no bed, no patient. The live service pushes it to every open ward board of that ward,
 * which then reloads through the normal API (and its rules on who sees which names). Plain
 * topic (a signal, not state), keyed by wardId. Beds put in or out of service already show up
 * as ward.changed on the wards topic.
 */
export const BEDS_TOPIC = 'admissions.beds';
export const BED_CHANGED = 'bed.changed';

export interface BedChanged {
  wardId: string;
}

/**
 * Discharge saga, ORCHESTRATED by admissions, one step at a time, keyed by admissionId (one
 * partition per saga = in order):
 *
 *   admissions --close_encounter.requested--> clinical
 *              <--close_encounter.done | .failed--
 *   (only after done)
 *   admissions --stop_medication.requested--> medication
 *              <--stop_medication.done--
 *   admissions: bed freed, admission discharged
 *
 * The only step that can fail on business grounds (unsigned notes) runs FIRST, so nothing done
 * by another service ever has to be undone: on failure admissions just goes back to active.
 * Every handler is idempotent (same request twice = same answer, nothing done twice).
 */
export const DISCHARGE_TOPIC = 'admissions.discharge';

export const CLOSE_ENCOUNTER_REQUESTED = 'discharge.close_encounter.requested';
export const CLOSE_ENCOUNTER_DONE = 'discharge.close_encounter.done';
export const CLOSE_ENCOUNTER_FAILED = 'discharge.close_encounter.failed';
export const STOP_MEDICATION_REQUESTED = 'discharge.stop_medication.requested';
export const STOP_MEDICATION_DONE = 'discharge.stop_medication.done';

export interface DischargeStepRequest {
  admissionId: string;
  patientId: string;
  encounterId: string;
  /** The doctor who asked for the discharge: recorded as the actor in each service. */
  requestedBy: string;
}

export interface DischargeStepReply {
  admissionId: string;
  /** Why it failed, as a code the UI can explain (unsigned_notes, encounter_cancelled...). */
  reason?: string;
  details?: Record<string, unknown>;
}

/** Appointment state (ids and times only), for reporting and reminders later. */
export const APPOINTMENTS_TOPIC = 'admissions.appointments';
export const APPOINTMENT_CHANGED = 'appointment.changed';

export interface AppointmentChanged {
  appointmentId: string;
  patientId: string;
  doctorId: string;
  startsAt: string;
  endsAt: string;
  visitType: string;
  status: 'booked' | 'cancelled' | 'completed' | 'no_show';
  version: number;
}
