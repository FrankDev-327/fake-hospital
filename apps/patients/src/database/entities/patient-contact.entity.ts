import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import type { Relation } from 'typeorm';
import { BaseRow } from '@hospital/db';
import { Patient } from './patient.entity.js';

/**
 * Emergency contact / next of kin. Encrypted with the PATIENT's data key (no key of its own):
 * a contact is part of the patient's record, and one key per patient keeps one KMS unwrap per
 * patient. relationship stays plain ("mother", "spouse") so it can be shown in lists.
 */
@Entity('patient_contacts')
export class PatientContact extends BaseRow {
  @Index('IDX_patient_contacts_patient_id')
  @Column('uuid')
  patientId: string;

  @ManyToOne(() => Patient, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'patient_id' })
  patient: Relation<Patient>;

  @Column('text')
  relationship: string;

  @Column('bytea')
  nameEnc: Buffer;

  @Column('bytea')
  phoneEnc: Buffer;

  @Column('uuid')
  createdBy: string;
}
