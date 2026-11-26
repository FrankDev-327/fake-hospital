import { Table } from 'typeorm';
import { index, nullable, text, timestamp, uuid } from '@hospital/db';

/** For each consuming service's migration. Never change these; add new functions instead. */
export const accessDoctorPatientTable = () =>
  new Table({
    name: 'access_doctor_patient',
    columns: [
      { ...uuid('assignment_id'), isPrimary: true },
      uuid('patient_id'),
      uuid('doctor_id'),
      text('kind'),
      timestamp('starts_at'),
      timestamp('ends_at', nullable),
      timestamp('event_at'),
    ],
    indices: [
      index('IDX_access_doctor_patient_doctor_patient', [
        'doctor_id',
        'patient_id',
      ]),
      index('IDX_access_doctor_patient_patient_id', ['patient_id']),
    ],
  });

export const accessDoctorNurseTable = () =>
  new Table({
    name: 'access_doctor_nurse',
    columns: [
      { ...uuid('assignment_id'), isPrimary: true },
      uuid('doctor_id'),
      uuid('nurse_id'),
      timestamp('starts_at'),
      timestamp('ends_at', nullable),
      timestamp('event_at'),
    ],
    indices: [
      index('IDX_access_doctor_nurse_nurse_doctor', ['nurse_id', 'doctor_id']),
    ],
  });

/** Added with births (nurse's own time-limited access). Every consuming service migrates it. */
export const accessNursePatientTable = () =>
  new Table({
    name: 'access_nurse_patient',
    columns: [
      { ...uuid('assignment_id'), isPrimary: true },
      uuid('patient_id'),
      uuid('nurse_id'),
      text('kind'),
      timestamp('starts_at'),
      timestamp('ends_at'),
      timestamp('event_at'),
    ],
    indices: [
      index('IDX_access_nurse_patient_nurse_patient', [
        'nurse_id',
        'patient_id',
      ]),
      index('IDX_access_nurse_patient_patient_id', ['patient_id']),
    ],
  });
