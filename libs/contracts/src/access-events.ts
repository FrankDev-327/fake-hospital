/**
 * Assignment events: who may see which patient. Published by identity, consumed by every
 * service that holds patient data, to keep its local patient_access copy (decision: option A).
 *
 * Each event carries the FULL current state of one assignment (not a diff), keyed by the
 * assignment id. A consumer just upserts by assignmentId, so a replay or a duplicate is harmless,
 * and the topic can be compacted (Kafka keeps the latest event per assignment forever), which
 * lets a brand new service rebuild its copy from the start of the topic.
 *
 * "Active" is decided by time, not by the event type: a shared assignment ends at its endsAt
 * without any event. The access check is: startsAt <= now() AND (endsAt IS NULL OR endsAt > now()).
 */
export const ACCESS_TOPIC = 'identity.access';

export const DOCTOR_PATIENT_CHANGED = 'doctor_patient.changed';
export const DOCTOR_NURSE_CHANGED = 'doctor_nurse.changed';

/** primary: main doctor. shared: a consultant, time-limited. emergency: break-the-glass, 4 h, audited and reviewed. */
export type AssignmentKind = 'primary' | 'shared' | 'emergency';

export interface DoctorPatientChanged {
  assignmentId: string;
  patientId: string;
  doctorId: string;
  kind: AssignmentKind;
  startsAt: string;
  endsAt: string | null;
}

export interface DoctorNurseChanged {
  assignmentId: string;
  doctorId: string;
  nurseId: string;
  startsAt: string;
  endsAt: string | null;
}
