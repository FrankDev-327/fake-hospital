import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import type { Relation } from 'typeorm';
import { Encounter } from './encounter.entity.js';

/** Each vital sign with its fixed unit: the unit is never typed by hand. */
export const OBSERVATION_UNITS = {
  bp: 'mmHg', // value = systolic, value2 = diastolic
  pulse: '/min',
  resp_rate: '/min',
  temperature: '°C',
  spo2: '%',
  weight: 'kg',
  height: 'cm',
  pain: '0-10',
  glucose: 'mmol/L',
  // newborn's Apgar score at 1, 5 and 10 minutes after birth
  apgar_1: '0-10',
  apgar_5: '0-10',
  apgar_10: '0-10',
} as const;
export type ObservationType = keyof typeof OBSERVATION_UNITS;
export const OBSERVATION_TYPES = Object.keys(
  OBSERVATION_UNITS,
) as ObservationType[];

/**
 * Vital signs. The biggest table in the system (every few hours for every inpatient), so it is
 * PARTITIONED BY RANGE (recorded_at), one partition per month (created by raw SQL in the
 * migration; next months by partitionMaintenance). The partition key must be in the primary key.
 *
 * Values are encrypted with the patient's key (health data), bound to the row id.
 * Never edited or deleted (trigger): a wrong reading becomes entered_in_error with a reason.
 */
@Entity('observations')
@Check(
  'CHK_observations_type',
  `"type" IN ('bp', 'pulse', 'resp_rate', 'temperature', 'spo2', 'weight', 'height', 'pain', 'glucose', 'apgar_1', 'apgar_5', 'apgar_10')`,
)
@Check('CHK_observations_status', `"status" IN ('active', 'entered_in_error')`)
@Check(
  'CHK_observations_value2',
  `("type" = 'bp') = ("value2_enc" IS NOT NULL)`,
)
@Check(
  'CHK_observations_error_reason',
  `"status" = 'active' OR "error_reason" IS NOT NULL`,
)
@Index('IDX_observations_patient_type_time', [
  'patientId',
  'type',
  'recordedAt',
])
@Index('IDX_observations_encounter_id', ['encounterId'])
export class Observation {
  @PrimaryColumn('uuid')
  id: string;

  /** Partition key, so part of the primary key. */
  @PrimaryColumn('timestamptz')
  recordedAt: Date;

  @Column('uuid')
  encounterId: string;

  @ManyToOne(() => Encounter, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'encounter_id' })
  encounter: Relation<Encounter>;

  @Column('uuid')
  patientId: string;

  @Column('text')
  type: ObservationType;

  @Column('bytea')
  valueEnc: Buffer;

  /** Diastolic, for bp only. */
  @Column({ type: 'bytea', nullable: true })
  value2Enc: Buffer | null;

  @Column('text')
  unit: string;

  @Column({ type: 'text', default: 'active' })
  status: 'active' | 'entered_in_error';

  @Column({ type: 'text', nullable: true })
  errorReason: string | null;

  @Column('uuid')
  recordedBy: string;
}
