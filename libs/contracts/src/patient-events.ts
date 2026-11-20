/**
 * Patient events, published by the patients service. Ids only: names, OIB and the rest stay
 * in the patients service; anyone who needs them asks it (with an access check).
 */
export const PATIENTS_TOPIC = 'patients.patient';

export const PATIENT_REGISTERED = 'patient.registered';

export interface PatientRegistered {
  patientId: string;
  mrn: string;
}
