import { Column, Entity, Index, PrimaryColumn } from 'typeorm';
import type {
  AllergySeverity,
  AllergyStatus,
  EncounterChanged,
} from '@hospital/contracts';

/**
 * Local copies of clinical data this service needs, kept from clinical's events, so prescribing
 * works with clinical down. Each row holds the latest version seen; older events are ignored.
 */

/** Allergies (from allergy.changed): only what the prescribing check uses, no free text. */
@Entity('allergy_copy')
@Index('IDX_allergy_copy_patient_id', ['patientId'])
export class AllergyCopy {
  @PrimaryColumn('uuid')
  allergyId: string;

  @Column('uuid')
  patientId: string;

  @Column({ type: 'text', nullable: true })
  atcCode: string | null;

  @Column('text')
  severity: AllergySeverity;

  @Column('text')
  status: AllergyStatus;

  @Column('int')
  version: number;
}

/** Visits (from encounter.changed): prescribing needs an open one. */
@Entity('encounter_copy')
@Index('IDX_encounter_copy_patient_id', ['patientId'])
export class EncounterCopy {
  @PrimaryColumn('uuid')
  encounterId: string;

  @Column('uuid')
  patientId: string;

  @Column('text')
  type: EncounterChanged['type'];

  @Column('text')
  status: EncounterChanged['status'];

  @Column('int')
  version: number;
}

/**
 * How fresh each copied feed is. 'allergies' = time of the last heartbeat received: the allergy
 * copy is complete up to that moment. Too old = prescribing blocked.
 */
@Entity('feed_state')
export class FeedState {
  @PrimaryColumn('text')
  feed: string;

  @Column('timestamptz')
  lastEventAt: Date;
}
