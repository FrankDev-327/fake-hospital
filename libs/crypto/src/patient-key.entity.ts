import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  Table,
} from 'typeorm';

/**
 * One data key per patient for ALL of their free-text health data in a service (notes, doses,
 * allergies, visit reasons). Wrapped by this service's KMS key.
 *
 * Why per patient and not per row: opening a chart with 50 notes is one KMS unwrap (cold
 * cache), not 50. And deleting this one row makes all of a patient's clinical text unreadable
 * (crypto-shredding), if erasure is ever legally required.
 * Created on the patient's first clinical write.
 */
@Entity('patient_keys')
export class PatientKey {
  @PrimaryColumn('uuid')
  patientId: string;

  @Column('bytea')
  dekEnc: Buffer;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}

/** For each service's migration. Never change it; add a new function instead. */
export const patientKeysTable = () =>
  new Table({
    name: 'patient_keys',
    columns: [
      { name: 'patient_id', type: 'uuid', isPrimary: true },
      { name: 'dek_enc', type: 'bytea' },
      { name: 'created_at', type: 'timestamptz', default: 'now()' },
    ],
  });
