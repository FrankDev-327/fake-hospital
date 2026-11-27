import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { z } from 'zod';
import { AuditPublisher } from '@hospital/audit-client';
import type { RequestMeta } from '@hospital/audit-client';
import {
  LAB_RESULT_ACKNOWLEDGED,
  LAB_RESULT_CRITICAL,
  LAB_TOPIC,
} from '@hospital/contracts';
import type {
  AuthUser,
  LabResultAcknowledged,
  LabResultCritical,
} from '@hospital/contracts';
import type { RecordKey } from '@hospital/crypto';
import { uniqueViolation, uuidv7 } from '@hospital/db';
import { OutboxService } from '@hospital/events';

import { ChartKeys } from '../common/chart-keys.js';
import {
  CriticalResultAck,
  LAB_PRIORITIES,
  LabOrder,
  LabOrderTest,
  LabResult,
  LabTest,
} from '../database/entities/lab.entities.js';
import { EncountersService } from '../encounters/encounters.service.js';
import { flagFor, isCritical } from './lab-flags.js';
import { criticalResults } from '../metrics.js';

const VALUE = 'lab_results.value';
const VALUE_TEXT = 'lab_results.value_text';

const testCode = z
  .string()
  .trim()
  .regex(/^\d{1,7}-\d$/, 'LOINC code like 718-7');

export const OrderLabBody = z.object({
  tests: z.array(testCode).min(1).max(30),
  priority: z.enum(LAB_PRIORITIES).default('routine'),
});
export type OrderLabBody = z.infer<typeof OrderLabBody>;

const resultValue = {
  value: z.number().optional(),
  valueText: z.string().trim().min(1).max(500).optional(),
};
const oneValue = (r: { value?: number; valueText?: string }) =>
  (r.value === undefined) !== (r.valueText === undefined);

export const EnterResultsBody = z.object({
  results: z
    .array(
      z
        .object({ testCode, ...resultValue })
        .refine(oneValue, 'give value OR valueText'),
    )
    .min(1)
    .max(30),
});
export type EnterResultsBody = z.infer<typeof EnterResultsBody>;

export const ExternalResultBody = z
  .object({
    testCode,
    ...resultValue,
    /** When the sample was taken (from the external report). */
    takenAt: z.coerce
      .date()
      .refine((d) => d.getTime() <= Date.now(), 'is in the future'),
    sourceDocumentId: z.uuid(),
  })
  .refine(oneValue, 'give value OR valueText');
export type ExternalResultBody = z.infer<typeof ExternalResultBody>;

export const CorrectResultBody = z
  .object({ ...resultValue, reason: z.string().trim().min(3).max(200) })
  .refine(oneValue, 'give value OR valueText');
export type CorrectResultBody = z.infer<typeof CorrectResultBody>;

/**
 * Lab: doctor orders -> nurse or lab collects -> lab enters results -> the doctor reads them.
 *
 * Critical results (outside the critical limits) publish lab_result.critical in the same
 * transaction (documents emails the ordering doctor: "open the app", no value, no name), and
 * show up in the doctor's views until acknowledged (critical_result_acks).
 *
 * The lab works from a worklist across all patients (role based, no doctor assignment): it
 * sees order ids, tests and patient ids, not charts. Every action is audited with the patient.
 */
@Injectable()
export class LabService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly keys: ChartKeys,
    private readonly encounters: EncountersService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditPublisher,
  ) {}

  /**
   * The test catalog (LOINC code, name, unit, reference and critical limits) for the order
   * form, test names on every list and the live High/Low/Critical preview while typing results.
   * No patient data. Limits as numbers (pg returns numeric as strings).
   */
  async catalog() {
    const n = (v: string | null) => (v === null ? null : Number(v));
    const tests = await this.dataSource
      .getRepository(LabTest)
      .find({ order: { name: 'ASC' } });
    return tests.map((t) => ({
      code: t.code,
      name: t.name,
      unit: t.unit,
      refLow: n(t.refLow),
      refHigh: n(t.refHigh),
      criticalLow: n(t.criticalLow),
      criticalHigh: n(t.criticalHigh),
    }));
  }

  // ---------- doctor / nurse ----------

  async order(
    patientId: string,
    encounterId: string,
    input: OrderLabBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    const codes = [...new Set(input.tests)];
    return this.dataSource.transaction(async (m) => {
      await this.encounters.lockOpen(m, patientId, encounterId);
      const known = await m.findBy(LabTest, { code: In(codes) });
      const unknown = codes.filter((c) => !known.some((t) => t.code === c));
      if (unknown.length)
        throw new BadRequestException({
          error: 'unknown_lab_tests',
          tests: unknown,
        });

      const { identifiers } = await m.insert(LabOrder, {
        encounterId,
        patientId,
        orderedBy: actor.id,
        priority: input.priority,
      });
      const orderId = identifiers[0].id as string;
      await m.insert(
        LabOrderTest,
        codes.map((testCode) => ({ labOrderId: orderId, testCode })),
      );
      await this.record(
        m,
        meta,
        actor,
        'create',
        'lab_order',
        orderId,
        patientId,
        { tests: codes, priority: input.priority },
      );
      return this.orderView(
        m,
        await m.findOneByOrFail(LabOrder, { id: orderId }),
        null,
      );
    });
  }

  /** Sample taken. Nurse on the ward (patient route) or lab (lab route). */
  async collect(
    orderId: string,
    patientId: string | null,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.dataSource.transaction(async (m) => {
      const order = await this.lockOrder(m, orderId, patientId);
      if (order.status !== 'ordered')
        throw new ConflictException({
          error: 'order_not_waiting_for_collection',
          status: order.status,
        });
      await m
        .createQueryBuilder()
        .update(LabOrder)
        .set({
          status: 'collected',
          collectedAt: () => 'now()',
          collectedBy: actor.id,
        })
        .where({ id: orderId })
        .execute();
      await this.record(
        m,
        meta,
        actor,
        'collect',
        'lab_order',
        orderId,
        order.patientId,
      );
      return this.orderView(
        m,
        await m.findOneByOrFail(LabOrder, { id: orderId }),
        null,
      );
    });
  }

  async cancel(
    orderId: string,
    patientId: string,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.dataSource.transaction(async (m) => {
      const order = await this.lockOrder(m, orderId, patientId);
      if (order.status === 'resulted' || order.status === 'cancelled') {
        throw new ConflictException({
          error: 'order_closed',
          status: order.status,
        });
      }
      const [{ results }] = (await m.query(
        `SELECT count(*)::int AS results FROM lab_results WHERE lab_order_id = $1`,
        [orderId],
      )) as { results: number }[];
      if (results > 0)
        throw new ConflictException({ error: 'order_has_results' });
      await m
        .createQueryBuilder()
        .update(LabOrder)
        .set({ status: 'cancelled' })
        .where({ id: orderId })
        .execute();
      await this.record(
        m,
        meta,
        actor,
        'cancel',
        'lab_order',
        orderId,
        patientId,
      );
      return this.orderView(
        m,
        await m.findOneByOrFail(LabOrder, { id: orderId }),
        null,
      );
    });
  }

  /** The patient's orders with tests and CURRENT results (corrections applied), newest first. */
  async listOrders(patientId: string) {
    const orders = await this.dataSource
      .getRepository(LabOrder)
      .find({ where: { patientId }, order: { orderedAt: 'DESC' }, take: 100 });
    if (!orders.length) return { items: [] };
    const key = await this.keys.forRead(patientId);
    return {
      items: await Promise.all(
        orders.map((o) => this.orderView(this.dataSource.manager, o, key)),
      ),
    };
  }

  /** One test's trend (current results only) for charts. */
  async series(patientId: string, code: string) {
    const rows = (await this.dataSource
      .getRepository(LabResult)
      .createQueryBuilder('r')
      .where('r.patient_id = :patientId AND r.test_code = :code', {
        patientId,
        code,
      })
      .andWhere(
        'NOT EXISTS (SELECT 1 FROM lab_results c WHERE c.corrects_id = r.id)',
      )
      .orderBy('r.resulted_at', 'DESC')
      .take(500)
      .getMany()) as LabResult[];
    const key = rows.length ? await this.keys.forRead(patientId) : null;
    return { items: rows.map((r) => this.resultView(r, key, false)) };
  }

  /** "I've seen this critical result." Once per result; only critical, current results. */
  async acknowledge(
    patientId: string,
    resultId: string,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    try {
      return await this.dataSource.transaction(async (m) => {
        const r = await m.findOneBy(LabResult, { id: resultId, patientId });
        if (!r) throw new NotFoundException({ error: 'lab_result_not_found' });
        if (!isCritical(r.flag))
          throw new ConflictException({ error: 'not_a_critical_result' });
        await m.insert(CriticalResultAck, {
          labResultId: resultId,
          acknowledgedBy: actor.id,
        });
        // stops the escalation emails (documents service)
        const ack: LabResultAcknowledged = {
          labResultId: resultId,
          acknowledgedBy: actor.id,
        };
        await this.outbox.add(m, {
          topic: LAB_TOPIC,
          key: patientId,
          type: LAB_RESULT_ACKNOWLEDGED,
          payload: ack as unknown as Record<string, unknown>,
        });
        await this.record(
          m,
          meta,
          actor,
          'acknowledge_critical',
          'lab_result',
          resultId,
          patientId,
        );
        return m.findOneByOrFail(CriticalResultAck, { labResultId: resultId });
      });
    } catch (error) {
      if (uniqueViolation(error))
        throw new ConflictException({ error: 'already_acknowledged' });
      throw error;
    }
  }

  /**
   * A value from another lab's report (email intake), accepted by a doctor: stored as an
   * EXTERNAL order, already resulted, with the source document. Flags are computed against our
   * ranges like any result. Audited as an import.
   */
  async importExternal(
    patientId: string,
    input: ExternalResultBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.dataSource.transaction(async (m) => {
      const test = await m.findOneBy(LabTest, { code: input.testCode });
      if (!test)
        throw new BadRequestException({
          error: 'unknown_lab_tests',
          tests: [input.testCode],
        });
      const { identifiers } = await m.insert(LabOrder, {
        encounterId: null,
        patientId,
        orderedBy: actor.id,
        priority: 'routine',
        status: 'resulted',
        source: 'external',
        sourceDocumentId: input.sourceDocumentId,
        collectedAt: input.takenAt,
        collectedBy: actor.id,
      });
      const orderId = identifiers[0].id as string;
      await m.insert(LabOrderTest, {
        labOrderId: orderId,
        testCode: test.code,
      });
      const order = await m.findOneByOrFail(LabOrder, { id: orderId });
      const key = await this.keys.forWrite(m, patientId);
      const result = await this.insertResult(
        m,
        key,
        order,
        test,
        input,
        null,
        null,
        actor,
      );
      await this.record(
        m,
        meta,
        actor,
        'import_external_result',
        'lab_result',
        result.id,
        patientId,
        {
          testCode: test.code,
          sourceDocumentId: input.sourceDocumentId,
        },
      );
      return this.resultView(result, key, false);
    });
  }

  // ---------- lab ----------

  /** Open orders for the lab, urgent first, then oldest. No chart data, just what to do. */
  async worklist(status: 'ordered' | 'collected') {
    const orders = await this.dataSource.getRepository(LabOrder).find({
      where: { status },
      order: { priority: 'DESC', orderedAt: 'ASC' }, // 'urgent' > 'routine'
      take: 100,
    });
    if (!orders.length) return { items: [] };
    const tests = await this.dataSource
      .getRepository(LabOrderTest)
      .findBy({ labOrderId: In(orders.map((o) => o.id)) });
    return {
      items: orders.map((o) => ({
        id: o.id,
        patientId: o.patientId,
        priority: o.priority,
        status: o.status,
        orderedAt: o.orderedAt,
        collectedAt: o.collectedAt,
        tests: tests
          .filter((t) => t.labOrderId === o.id)
          .map((t) => t.testCode),
      })),
    };
  }

  /**
   * Results for a collected order. Each test once (a fix is a correction); when every ordered
   * test has a result the order becomes "resulted". Criticals publish an event in the same
   * transaction.
   */
  async enterResults(
    orderId: string,
    input: EnterResultsBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.dataSource.transaction(async (m) => {
      const order = await this.lockOrder(m, orderId, null);
      if (order.status !== 'collected')
        throw new ConflictException({
          error: 'order_not_collected',
          status: order.status,
        });

      const ordered = (
        await m.findBy(LabOrderTest, { labOrderId: orderId })
      ).map((t) => t.testCode);
      const already = (await m.findBy(LabResult, { labOrderId: orderId })).map(
        (r) => r.testCode,
      );
      const codes = input.results.map((r) => r.testCode);
      const notOrdered = codes.filter((c) => !ordered.includes(c));
      if (notOrdered.length)
        throw new BadRequestException({
          error: 'tests_not_in_order',
          tests: notOrdered,
        });
      const twice = codes.filter(
        (c, i) => already.includes(c) || codes.indexOf(c) !== i,
      );
      if (twice.length)
        throw new ConflictException({
          error: 'result_already_entered',
          tests: twice,
          hint: 'use correct',
        });

      const tests = await m.findBy(LabTest, { code: In(codes) });
      const key = await this.keys.forWrite(m, order.patientId);
      const saved: LabResult[] = [];
      for (const input1 of input.results) {
        const test = tests.find((t) => t.code === input1.testCode)!;
        saved.push(
          await this.insertResult(
            m,
            key,
            order,
            test,
            input1,
            null,
            null,
            actor,
          ),
        );
      }
      const remaining = ordered.filter(
        (c) => !already.includes(c) && !codes.includes(c),
      );
      if (!remaining.length) {
        await m
          .createQueryBuilder()
          .update(LabOrder)
          .set({ status: 'resulted' })
          .where({ id: orderId })
          .execute();
      }
      await this.record(
        m,
        meta,
        actor,
        'result',
        'lab_order',
        orderId,
        order.patientId,
        {
          tests: codes,
          critical: saved
            .filter((r) => isCritical(r.flag))
            .map((r) => r.testCode),
        },
      );
      return {
        orderStatus: remaining.length ? 'collected' : 'resulted',
        results: saved.map((r) => this.resultView(r, key, false)),
      };
    });
  }

  /** A wrong result: new row correcting it (the old one stays, marked as corrected). */
  async correct(
    resultId: string,
    input: CorrectResultBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    try {
      return await this.dataSource.transaction(async (m) => {
        const old = await m.findOneBy(LabResult, { id: resultId });
        if (!old)
          throw new NotFoundException({ error: 'lab_result_not_found' });
        const order = await m.findOneByOrFail(LabOrder, { id: old.labOrderId });
        const test = await m.findOneByOrFail(LabTest, { code: old.testCode });
        const key = await this.keys.forWrite(m, old.patientId);
        const fixed = await this.insertResult(
          m,
          key,
          order,
          test,
          input,
          old.id,
          input.reason,
          actor,
        );
        await this.record(
          m,
          meta,
          actor,
          'correct',
          'lab_result',
          fixed.id,
          old.patientId,
          { corrects: old.id },
        );
        return this.resultView(fixed, key, false);
      });
    } catch (error) {
      if (uniqueViolation(error) === 'UQ_lab_results_corrects_id') {
        throw new ConflictException({
          error: 'result_already_corrected',
          hint: 'correct the latest one',
        });
      }
      throw error;
    }
  }

  // ---------- helpers ----------

  private async insertResult(
    m: EntityManager,
    key: RecordKey,
    order: LabOrder,
    test: LabTest,
    input: { value?: number; valueText?: string },
    correctsId: string | null,
    correctionReason: string | null,
    actor: AuthUser,
  ) {
    const id = uuidv7();
    const flag = input.value === undefined ? null : flagFor(test, input.value);
    await m.insert(LabResult, {
      id,
      labOrderId: order.id,
      patientId: order.patientId,
      testCode: test.code,
      valueEnc:
        input.value === undefined
          ? null
          : this.keys.seal(key, VALUE, id, String(input.value)),
      valueTextEnc:
        input.valueText === undefined
          ? null
          : this.keys.seal(key, VALUE_TEXT, id, input.valueText),
      unit: test.unit,
      flag,
      correctsId,
      correctionReason,
      resultedBy: actor.id,
    });
    // imported results are old news the accepting doctor is looking at: no critical alert
    if (isCritical(flag) && order.source === 'internal') {
      criticalResults.inc({ flag });
      const event: LabResultCritical = {
        labResultId: id,
        labOrderId: order.id,
        patientId: order.patientId,
        orderedBy: order.orderedBy,
        testCode: test.code,
        flag,
      };
      await this.outbox.add(m, {
        topic: LAB_TOPIC,
        key: order.patientId,
        type: LAB_RESULT_CRITICAL,
        payload: event as unknown as Record<string, unknown>,
      });
    }
    return m.findOneByOrFail(LabResult, { id });
  }

  /** Locks the order; with patientId, it must be that patient's (patient routes). */
  private async lockOrder(
    m: EntityManager,
    orderId: string,
    patientId: string | null,
  ) {
    const order = await m.findOne(LabOrder, {
      where: patientId ? { id: orderId, patientId } : { id: orderId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!order) throw new NotFoundException({ error: 'lab_order_not_found' });
    return order;
  }

  private async orderView(
    m: EntityManager,
    o: LabOrder,
    key: RecordKey | null,
  ) {
    const ordered = await m.findBy(LabOrderTest, { labOrderId: o.id });
    // names, units and ranges too: what a reader (or a printed report) needs next to a value
    const tests = await m.findBy(LabTest, {
      code: In(ordered.map((t) => t.testCode)),
    });
    const results = (await m
      .getRepository(LabResult)
      .createQueryBuilder('r')
      .where('r.lab_order_id = :id', { id: o.id })
      .andWhere(
        'NOT EXISTS (SELECT 1 FROM lab_results c WHERE c.corrects_id = r.id)',
      )
      .getMany()) as LabResult[];
    const acks = results.length
      ? await m.findBy(CriticalResultAck, {
          labResultId: In(results.map((r) => r.id)),
        })
      : [];
    return {
      id: o.id,
      encounterId: o.encounterId,
      orderedBy: o.orderedBy,
      priority: o.priority,
      status: o.status,
      orderedAt: o.orderedAt,
      collectedAt: o.collectedAt,
      tests: tests.map((t) => ({
        code: t.code,
        name: t.name,
        unit: t.unit,
        refLow: t.refLow === null ? null : Number(t.refLow),
        refHigh: t.refHigh === null ? null : Number(t.refHigh),
      })),
      results: results.map((r) =>
        this.resultView(
          r,
          key,
          acks.some((a) => a.labResultId === r.id),
        ),
      ),
    };
  }

  private resultView(
    r: LabResult,
    key: RecordKey | null,
    acknowledged: boolean,
  ) {
    const value = r.valueEnc
      ? Number(this.keys.openOptional(key, VALUE, r.id, r.valueEnc))
      : null;
    return {
      id: r.id,
      labOrderId: r.labOrderId,
      testCode: r.testCode,
      value,
      valueText: this.keys.openOptional(key, VALUE_TEXT, r.id, r.valueTextEnc),
      unit: r.unit,
      flag: r.flag,
      critical: isCritical(r.flag),
      acknowledged: isCritical(r.flag) ? acknowledged : undefined,
      correctsId: r.correctsId,
      correctionReason: r.correctionReason,
      resultedBy: r.resultedBy,
      resultedAt: r.resultedAt,
    };
  }

  private record(
    m: EntityManager,
    meta: RequestMeta,
    actor: AuthUser,
    action: string,
    entityType: string,
    entityId: string,
    patientId: string,
    metadata: Record<string, unknown> | null = null,
  ) {
    return this.audit.record(m, meta, {
      action,
      actorId: actor.id,
      actorRole: actor.role,
      entityType,
      entityId,
      patientId,
      metadata,
    });
  }
}
