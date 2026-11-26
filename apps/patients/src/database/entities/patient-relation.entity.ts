import { Check, Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import type { Relation } from 'typeorm';
import { BaseRow } from '@hospital/db';
import { Patient } from './patient.entity.js';

export const RELATION_KINDS = ['mother'] as const;
export type RelationKind = (typeof RELATION_KINDS)[number];

/**
 * A family link between two patients: patientId's <kind> is relatedPatientId.
 * Today only "mother", written by the birth saga. Permanent: it doesn't depend on who treats
 * whom, or on where either of them lies.
 */
@Entity('patient_relations')
@Check('CHK_patient_relations_kind', `"kind" IN ('mother')`)
@Check('CHK_patient_relations_not_self', `"patient_id" <> "related_patient_id"`)
@Index('UQ_patient_relations_patient_kind', ['patientId', 'kind'], {
  unique: true,
})
export class PatientRelation extends BaseRow {
  @Column('uuid')
  patientId: string;

  @ManyToOne(() => Patient, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'patient_id' })
  patient: Relation<Patient>;

  @Index('IDX_patient_relations_related_patient_id')
  @Column('uuid')
  relatedPatientId: string;

  @ManyToOne(() => Patient, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'related_patient_id' })
  relatedPatient: Relation<Patient>;

  @Column('text')
  kind: RelationKind;

  @Column('uuid')
  createdBy: string;
}
