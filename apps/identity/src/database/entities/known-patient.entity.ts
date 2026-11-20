import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * Patient ids that exist, copied from the patients service's patient.registered events.
 * Only ids and MRN: identity never holds names or other personal data.
 * Used to reject an assignment to a patient id that doesn't exist (a typo would otherwise
 * create an assignment nobody can ever use).
 */
@Entity('known_patients')
export class KnownPatient {
  @PrimaryColumn('uuid')
  patientId: string;

  @Column('bigint')
  mrn: string;

  @Column({ type: 'timestamptz' })
  registeredAt: Date;
}
