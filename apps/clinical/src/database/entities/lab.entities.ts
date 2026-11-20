import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import type { Relation } from 'typeorm';
import { Encounter } from './encounter.entity.js';

export const LAB_PRIORITIES = ['routine', 'urgent'] as const;
export type LabPriority = (typeof LAB_PRIORITIES)[number];
export const LAB_ORDER_STATUSES = [
  'ordered',
  'collected',
  'resulted',
  'cancelled',
] as const;
export type LabOrderStatus = (typeof LAB_ORDER_STATUSES)[number];
export const LAB_FLAGS = [
  'normal',
  'low',
  'high',
  'critical_low',
  'critical_high',
] as const;
export type LabFlag = (typeof LAB_FLAGS)[number];

/**
 * Lab test catalog (LOINC codes), seeded. One adult reference range per test (real labs vary
 * by age/sex/method: later). critical_* = call-the-doctor limits.
 */
@Entity('lab_tests')
export class LabTest {
  @PrimaryColumn('text')
  code: string;

  @Column('text')
  name: string;

  @Column('text')
  unit: string;

  @Column({ type: 'numeric', nullable: true })
  refLow: string | null;

  @Column({ type: 'numeric', nullable: true })
  refHigh: string | null;

  @Column({ type: 'numeric', nullable: true })
  criticalLow: string | null;

  @Column({ type: 'numeric', nullable: true })
  criticalHigh: string | null;
}

/** ordered -> collected -> resulted (every test has a result); cancelled before resulted. */
@Entity('lab_orders')
@Check('CHK_lab_orders_priority', `"priority" IN ('routine', 'urgent')`)
@Check(
  'CHK_lab_orders_status',
  `"status" IN ('ordered', 'collected', 'resulted', 'cancelled')`,
)
@Check(
  'CHK_lab_orders_collected',
  `"status" IN ('ordered', 'cancelled') OR "collected_at" IS NOT NULL`,
)
@Check('CHK_lab_orders_source', `"source" IN ('internal', 'external')`)
@Check(
  'CHK_lab_orders_encounter',
  `"source" = 'external' OR "encounter_id" IS NOT NULL`,
)
@Check(
  'CHK_lab_orders_source_document',
  `"source" = 'internal' OR "source_document_id" IS NOT NULL`,
)
@Index('IDX_lab_orders_patient_id', ['patientId'])
@Index('IDX_lab_orders_worklist', ['status', 'priority', 'orderedAt'], {
  where: `"status" IN ('ordered', 'collected')`,
})
export class LabOrder {
  @PrimaryColumn({ type: 'uuid', default: () => 'uuidv7()' })
  id: string;

  /** null only for external (imported) results: they weren't ordered in a visit here. */
  @Column({ type: 'uuid', nullable: true })
  encounterId: string | null;

  @ManyToOne(() => Encounter, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({ name: 'encounter_id' })
  encounter: Relation<Encounter> | null;

  /** internal: ordered here. external: values from another lab's report, accepted by a doctor. */
  @Column({ type: 'text', default: 'internal' })
  source: 'internal' | 'external';

  /** The documents-service document an external result was read from. */
  @Column({ type: 'uuid', nullable: true })
  sourceDocumentId: string | null;

  @Column('uuid')
  patientId: string;

  @Column('uuid')
  orderedBy: string;

  @Column('text')
  priority: LabPriority;

  @Column({ type: 'text', default: 'ordered' })
  status: LabOrderStatus;

  @CreateDateColumn({ type: 'timestamptz' })
  orderedAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  collectedAt: Date | null;

  @Column({ type: 'uuid', nullable: true })
  collectedBy: string | null;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;

  @VersionColumn({ type: 'int' })
  version: number;
}

@Entity('lab_order_tests')
export class LabOrderTest {
  @PrimaryColumn('uuid')
  labOrderId: string;

  @ManyToOne(() => LabOrder, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'lab_order_id' })
  labOrder: Relation<LabOrder>;

  @PrimaryColumn('text')
  testCode: string;

  @ManyToOne(() => LabTest, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'test_code', referencedColumnName: 'code' })
  test: Relation<LabTest>;
}

/**
 * Append-only (trigger). A correction is a new row with correctsId (unique: one correction per
 * row, the history is a straight line). Current result of a test = the row nobody corrects.
 * Value encrypted with the patient's key (health data); flag plain (critical counts, worklists).
 */
@Entity('lab_results')
@Check(
  'CHK_lab_results_value',
  '"value_enc" IS NOT NULL OR "value_text_enc" IS NOT NULL',
)
@Check(
  'CHK_lab_results_flag',
  `"flag" IS NULL OR "flag" IN ('normal', 'low', 'high', 'critical_low', 'critical_high')`,
)
@Check(
  'CHK_lab_results_correction',
  '"corrects_id" IS NULL OR "correction_reason" IS NOT NULL',
)
@Index('IDX_lab_results_lab_order_id', ['labOrderId'])
@Index('IDX_lab_results_patient_test_time', [
  'patientId',
  'testCode',
  'resultedAt',
])
@Index('UQ_lab_results_corrects_id', ['correctsId'], {
  unique: true,
  where: '"corrects_id" IS NOT NULL',
})
export class LabResult {
  @PrimaryColumn('uuid')
  id: string;

  @Column('uuid')
  labOrderId: string;

  @ManyToOne(() => LabOrder, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'lab_order_id' })
  labOrder: Relation<LabOrder>;

  @Column('uuid')
  patientId: string;

  @Column('text')
  testCode: string;

  @ManyToOne(() => LabTest, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'test_code', referencedColumnName: 'code' })
  test: Relation<LabTest>;

  @Column({ type: 'bytea', nullable: true })
  valueEnc: Buffer | null;

  /** For non-numeric results ("negative", "see comment"). */
  @Column({ type: 'bytea', nullable: true })
  valueTextEnc: Buffer | null;

  @Column('text')
  unit: string;

  /** null for text results (no range to compare with). */
  @Column({ type: 'text', nullable: true })
  flag: LabFlag | null;

  @Column({ type: 'uuid', nullable: true })
  correctsId: string | null;

  @ManyToOne(() => LabResult, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({ name: 'corrects_id' })
  corrects: Relation<LabResult> | null;

  @Column({ type: 'text', nullable: true })
  correctionReason: string | null;

  @Column('uuid')
  resultedBy: string;

  @CreateDateColumn({ type: 'timestamptz' })
  resultedAt: Date;
}

/**
 * A doctor saw a critical result. Its own table (lab_results is append-only), one row per
 * result. Time from resultedAt to acknowledgedAt = how fast criticals reach a doctor (metric).
 */
@Entity('critical_result_acks')
export class CriticalResultAck {
  @PrimaryColumn('uuid')
  labResultId: string;

  @ManyToOne(() => LabResult, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'lab_result_id' })
  labResult: Relation<LabResult>;

  @Column('uuid')
  acknowledgedBy: string;

  @CreateDateColumn({ type: 'timestamptz' })
  acknowledgedAt: Date;
}

export const LAB_ENTITIES = [
  LabTest,
  LabOrder,
  LabOrderTest,
  LabResult,
  CriticalResultAck,
];
