import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { z } from 'zod';
import { AuditPublisher } from '@hospital/audit-client';
import type { RequestMeta } from '@hospital/audit-client';
import type { AuthUser } from '@hospital/contracts';
import { ChartKeys } from '@hospital/crypto';
import type { RecordKey } from '@hospital/crypto';
import { uuidv7 } from '@hospital/db';
import { EncounterCopy } from '../database/entities/copies.entity.js';
import { Medication } from '../database/entities/medication.entity.js';
import {
  DOSE_UNITS,
  Prescription,
  ROUTES,
} from '../database/entities/prescription.entity.js';
import { PrescribingChecks } from './prescribing-checks.js';
import { prescribingChecks, prescribingOutcomes } from '../metrics.js';

export const INSTRUCTIONS_FIELD = 'prescriptions.instructions';
const reason = z.string().trim().min(3).max(200);
const MAX_DURATION_DAYS = 365;

export const PrescribeBody = z
  .object({
    encounterId: z.uuid(),
    medicationId: z.uuid(),
    doseAmount: z.number().positive().max(100_000),
    doseUnit: z.enum(DOSE_UNITS),
    route: z.enum(ROUTES),
    intervalHours: z.number().int().min(1).max(168).nullable().default(null),
    asNeeded: z.boolean().default(false),
    instructions: z.string().trim().min(1).max(1000).nullable().default(null),
    startsAt: z.coerce.date().optional(),
    endsAt: z.coerce.date().nullable().default(null),
    /** Prescribe despite a BLOCKING check (allergy match, stale allergy data): why. */
    overrideReason: reason.nullable().default(null),
    /** "I've seen the warnings" (duplicate therapy, allergies to check by hand). */
    acknowledgeWarnings: z.boolean().default(false),
  })
  .superRefine((b, ctx) => {
    if (!b.asNeeded && b.intervalHours === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['intervalHours'],
        message: 'required unless asNeeded',
      });
    }
    const start = b.startsAt?.getTime() ?? Date.now();
    if (start < Date.now() - 60 * 60_000) {
      ctx.addIssue({
        code: 'custom',
        path: ['startsAt'],
        message: 'can not start more than 1 hour ago',
      });
    }
    if (b.endsAt) {
      if (b.endsAt.getTime() <= start)
        ctx.addIssue({
          code: 'custom',
          path: ['endsAt'],
          message: 'must be after startsAt',
        });
      if (b.endsAt.getTime() > start + MAX_DURATION_DAYS * 86_400_000) {
        ctx.addIssue({
          code: 'custom',
          path: ['endsAt'],
          message: `at most ${MAX_DURATION_DAYS} days`,
        });
      }
    }
  });
export type PrescribeBody = z.infer<typeof PrescribeBody>;

export const StopBody = z.object({ reason });
export type StopBody = z.infer<typeof StopBody>;

@Injectable()
export class PrescriptionsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly keys: ChartKeys,
    private readonly checks: PrescribingChecks,
    private readonly audit: AuditPublisher,
  ) {}

  /**
   * Prescribing, in one transaction:
   *   1. the visit is open (local copy of clinical's encounters)
   *   2. the drug is in the catalog and active
   *   3. safety checks; 409 with every issue unless overridden / acknowledged
   *   4. the prescription + audit record (an override is its own audit action)
   */
  async prescribe(
    patientId: string,
    input: PrescribeBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.dataSource.transaction(async (m) => {
      const encounter = await m.findOneBy(EncounterCopy, {
        encounterId: input.encounterId,
        patientId,
      });
      if (!encounter || encounter.status !== 'in_progress') {
        throw new ConflictException({
          error: 'encounter_not_open',
          status: encounter?.status ?? null,
          hint: encounter
            ? undefined
            : 'if the visit was just started, retry in a few seconds',
        });
      }
      const drug = await m.findOneBy(Medication, {
        id: input.medicationId,
        isActive: true,
      });
      if (!drug) throw new BadRequestException({ error: 'unknown_medication' });

      const result = await this.checks.run(m, patientId, drug.atcCode);
      for (const b of result.blocking)
        prescribingChecks.inc({ code: b.code, kind: 'blocking' });
      for (const w of result.warnings)
        prescribingChecks.inc({ code: w.code, kind: 'warning' });
      if (result.blocking.length && !input.overrideReason) {
        prescribingOutcomes.inc({ outcome: 'blocked' });
        throw new ConflictException({
          error: 'prescription_blocked',
          ...result,
          hint: 'give overrideReason to prescribe anyway',
        });
      }
      if (result.warnings.length && !input.acknowledgeWarnings) {
        prescribingOutcomes.inc({ outcome: 'needs_acknowledgement' });
        throw new ConflictException({
          error: 'warnings_need_acknowledgement',
          ...result,
        });
      }

      const key = await this.keys.forWrite(m, patientId);
      const id = uuidv7();
      await m.insert(Prescription, {
        id,
        encounterId: input.encounterId,
        patientId,
        medicationId: drug.id,
        prescribedBy: actor.id,
        doseAmount: String(input.doseAmount),
        doseUnit: input.doseUnit,
        route: input.route,
        intervalHours: input.intervalHours,
        asNeeded: input.asNeeded,
        instructionsEnc: this.keys.sealOptional(
          key,
          INSTRUCTIONS_FIELD,
          id,
          input.instructions,
        ),
        ...(input.startsAt ? { startsAt: input.startsAt } : {}),
        endsAt: input.endsAt,
        // stored only when it actually overrode something
        overrideReason: result.blocking.length ? input.overrideReason : null,
      });
      await this.record(m, meta, actor, 'create', id, patientId, {
        atcCode: drug.atcCode,
        warnings: result.warnings.map((w) => w.code),
      });
      if (result.blocking.length) {
        await this.record(
          m,
          meta,
          actor,
          'prescribing_override',
          id,
          patientId,
          {
            overridden: result.blocking.map((b) => b.code),
          },
        );
      }
      prescribingOutcomes.inc({
        outcome: result.blocking.length ? 'overridden' : 'prescribed',
      });
      const saved = await m.findOneOrFail(Prescription, {
        where: { id },
        relations: { medication: true },
      });
      return {
        prescription: this.toView(saved, key),
        warnings: result.warnings,
        overridden: result.blocking,
      };
    });
  }

  async stop(
    patientId: string,
    id: string,
    input: StopBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.changeStatus(
      patientId,
      id,
      'stopped',
      input.reason,
      actor,
      meta,
      async () => undefined,
    );
  }

  /** Prescribed by mistake: only the prescriber, and only while no dose was given. */
  async void(
    patientId: string,
    id: string,
    input: StopBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.changeStatus(
      patientId,
      id,
      'entered_in_error',
      input.reason,
      actor,
      meta,
      async (m, p) => {
        if (p.prescribedBy !== actor.id)
          throw new ForbiddenException({
            error: 'only_the_prescriber_can_void',
          });
        const [{ given }] = (await m.query(
          `SELECT count(*)::int AS given FROM medication_administrations WHERE prescription_id = $1 AND status = 'given'`,
          [p.id],
        )) as { given: number }[];
        if (given > 0)
          throw new ConflictException({
            error: 'doses_already_given',
            given,
            hint: 'stop it instead',
          });
      },
    );
  }

  /**
   * The patient's prescriptions with the last given dose. activeOnly: current ones only
   * (active and not past their end), the nurse's working list.
   */
  async list(patientId: string, activeOnly: boolean) {
    const qb = this.dataSource
      .getRepository(Prescription)
      .createQueryBuilder('p')
      .leftJoinAndSelect('p.medication', 'd')
      .where('p.patient_id = :patientId', { patientId })
      .orderBy('p.created_at', 'DESC')
      .take(200);
    if (activeOnly)
      qb.andWhere(
        `p.status = 'active' AND (p.ends_at IS NULL OR p.ends_at > now())`,
      );
    const rows = await qb.getMany();
    if (!rows.length) return { items: [] };

    const last = (await this.dataSource.query(
      `SELECT prescription_id AS "prescriptionId", max(administered_at) AS "lastGivenAt"
         FROM medication_administrations
        WHERE prescription_id = ANY($1::uuid[]) AND status = 'given'
        GROUP BY prescription_id`,
      [rows.map((r) => r.id)],
    )) as { prescriptionId: string; lastGivenAt: Date }[];
    const lastBy = new Map(last.map((l) => [l.prescriptionId, l.lastGivenAt]));
    const key = await this.keys.forRead(patientId);
    return {
      items: rows.map((p) => ({
        ...this.toView(p, key),
        lastGivenAt: lastBy.get(p.id) ?? null,
      })),
    };
  }

  async get(patientId: string, id: string) {
    const p = await this.dataSource
      .getRepository(Prescription)
      .findOne({ where: { id, patientId }, relations: { medication: true } });
    if (!p) throw new NotFoundException({ error: 'prescription_not_found' });
    return this.toView(p, await this.keys.forRead(patientId));
  }

  private async changeStatus(
    patientId: string,
    id: string,
    status: 'stopped' | 'entered_in_error',
    reasonText: string,
    actor: AuthUser,
    meta: RequestMeta,
    precondition: (m: EntityManager, p: Prescription) => Promise<void>,
  ) {
    return this.dataSource.transaction(async (m) => {
      const p = await m.findOne(Prescription, {
        where: { id, patientId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!p) throw new NotFoundException({ error: 'prescription_not_found' });
      if (p.status !== 'active')
        throw new ConflictException({
          error: 'prescription_not_active',
          status: p.status,
        });
      await precondition(m, p);
      await m
        .createQueryBuilder()
        .update(Prescription)
        .set({
          status,
          stoppedBy: actor.id,
          stoppedAt: () => 'now()',
          stopReason: reasonText,
        })
        .where({ id })
        .execute();
      await this.record(
        m,
        meta,
        actor,
        status === 'stopped' ? 'stop' : 'void',
        id,
        patientId,
      );
      const saved = await m.findOneOrFail(Prescription, {
        where: { id },
        relations: { medication: true },
      });
      return this.toView(saved, await this.keys.forRead(patientId, m));
    });
  }

  private record(
    m: EntityManager,
    meta: RequestMeta,
    actor: AuthUser,
    action: string,
    prescriptionId: string,
    patientId: string,
    metadata: Record<string, unknown> | null = null,
  ) {
    return this.audit.record(m, meta, {
      action,
      actorId: actor.id,
      actorRole: actor.role,
      entityType: 'prescription',
      entityId: prescriptionId,
      patientId,
      metadata,
    });
  }

  toView(p: Prescription, key: RecordKey | null) {
    return {
      id: p.id,
      encounterId: p.encounterId,
      medication: p.medication
        ? {
            id: p.medication.id,
            name: p.medication.name,
            atcCode: p.medication.atcCode,
            form: p.medication.form,
            strength: p.medication.strength,
          }
        : { id: p.medicationId },
      prescribedBy: p.prescribedBy,
      doseAmount: p.doseAmount,
      doseUnit: p.doseUnit,
      route: p.route,
      intervalHours: p.intervalHours,
      asNeeded: p.asNeeded,
      instructions: this.keys.openOptional(
        key,
        INSTRUCTIONS_FIELD,
        p.id,
        p.instructionsEnc,
      ),
      startsAt: p.startsAt,
      endsAt: p.endsAt,
      status: p.status,
      isCurrent: p.status === 'active' && (!p.endsAt || p.endsAt > new Date()),
      overrideReason: p.overrideReason,
      stoppedBy: p.stoppedBy,
      stoppedAt: p.stoppedAt,
      stopReason: p.stopReason,
      createdAt: p.createdAt,
      version: p.version,
    };
  }
}
