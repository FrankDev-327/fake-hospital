import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { AuditPublisher } from '@hospital/audit-client';
import type { RequestMeta } from '@hospital/audit-client';
import type { AuthUser } from '@hospital/contracts';
import type { RecordKey } from '@hospital/crypto';
import { uuidv7 } from '@hospital/db';
import { ChartKeys } from '../common/chart-keys.js';
import {
  Observation,
  OBSERVATION_TYPES,
  OBSERVATION_UNITS,
} from '../database/entities/observation.entity.js';
import type { ObservationType } from '../database/entities/observation.entity.js';
import { EncountersService } from '../encounters/encounters.service.js';

const VALUE = 'observations.value';
const VALUE2 = 'observations.value2';

/**
 * Plausible ranges: catches typos (37.5 typed as 375) before they reach the chart. Not
 * "normal" ranges: an alarming but real value (temperature 41) must still be recordable.
 */
const RANGES: Record<ObservationType, [number, number]> = {
  bp: [40, 300], // systolic; diastolic checked below
  pulse: [20, 300],
  resp_rate: [4, 80],
  temperature: [25, 45],
  spo2: [50, 100],
  weight: [0.3, 500],
  height: [20, 250],
  pain: [0, 10],
  glucose: [0.5, 50],
  apgar_1: [0, 10],
  apgar_5: [0, 10],
  apgar_10: [0, 10],
};

/** Scores counted in whole points. */
const WHOLE_NUMBERS = new Set<ObservationType>([
  'pain',
  'apgar_1',
  'apgar_5',
  'apgar_10',
]);

const Reading = z
  .object({
    type: z.enum(OBSERVATION_TYPES as [ObservationType, ...ObservationType[]]),
    value: z.number(),
    /** Diastolic, only for bp. */
    value2: z.number().optional(),
  })
  .superRefine((r, ctx) => {
    const [min, max] = RANGES[r.type];
    if (r.value < min || r.value > max) {
      ctx.addIssue({
        code: 'custom',
        path: ['value'],
        message: `${r.type} must be between ${min} and ${max}`,
      });
    }
    if (WHOLE_NUMBERS.has(r.type) && !Number.isInteger(r.value)) {
      ctx.addIssue({
        code: 'custom',
        path: ['value'],
        message: `${r.type} is a whole number 0-10`,
      });
    }
    if (r.type === 'bp') {
      if (
        r.value2 === undefined ||
        r.value2 < 20 ||
        r.value2 > 200 ||
        r.value2 >= r.value
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['value2'],
          message: 'diastolic 20-200 and lower than systolic',
        });
      }
    } else if (r.value2 !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['value2'],
        message: 'only for bp',
      });
    }
  });

export const RecordVitalsBody = z
  .object({
    /** One round at the bedside: several readings, one time. */
    readings: z.array(Reading).min(1).max(20),
    recordedAt: z.coerce.date().optional(),
  })
  .superRefine((b, ctx) => {
    const at = b.recordedAt?.getTime() ?? Date.now();
    if (at > Date.now() + 60_000)
      ctx.addIssue({
        code: 'custom',
        path: ['recordedAt'],
        message: 'is in the future',
      });
    if (at < Date.now() - 24 * 3600_000)
      ctx.addIssue({
        code: 'custom',
        path: ['recordedAt'],
        message: 'more than 24 hours ago',
      });
  });
export type RecordVitalsBody = z.infer<typeof RecordVitalsBody>;

export const VitalsQuery = z.object({
  type: z
    .enum(OBSERVATION_TYPES as [ObservationType, ...ObservationType[]])
    .optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});
export type VitalsQuery = z.infer<typeof VitalsQuery>;

export const VoidVitalBody = z.object({
  reason: z.string().trim().min(3).max(200),
});
export type VoidVitalBody = z.infer<typeof VoidVitalBody>;

const SERIES_LIMIT = 1000;

@Injectable()
export class VitalsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly keys: ChartKeys,
    private readonly encounters: EncountersService,
    private readonly audit: AuditPublisher,
  ) {}

  /** A round of readings in an open visit, one transaction, one audit record. */
  async record(
    patientId: string,
    encounterId: string,
    input: RecordVitalsBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.dataSource.transaction(async (m) => {
      await this.encounters.lockOpen(m, patientId, encounterId);
      const key = await this.keys.forWrite(m, patientId);
      const recordedAt = input.recordedAt ?? new Date();
      const rows = input.readings.map((r) => {
        const id = uuidv7();
        return {
          id,
          recordedAt,
          encounterId,
          patientId,
          type: r.type,
          valueEnc: this.keys.seal(key, VALUE, id, String(r.value)),
          value2Enc:
            r.value2 === undefined
              ? null
              : this.keys.seal(key, VALUE2, id, String(r.value2)),
          unit: OBSERVATION_UNITS[r.type],
          recordedBy: actor.id,
        };
      });
      await m.insert(Observation, rows);
      await this.audit.record(m, meta, {
        action: 'create',
        actorId: actor.id,
        actorRole: actor.role,
        entityType: 'observations',
        entityId: encounterId,
        patientId,
        metadata: { types: input.readings.map((r) => r.type) },
      });
      return {
        items: rows.map((r, i) =>
          this.view(
            { ...r, status: 'active', errorReason: null } as Observation,
            key,
            input.readings[i],
          ),
        ),
      };
    });
  }

  /** Series for charts, newest first. Entered-in-error readings are included, marked. */
  async list(patientId: string, q: VitalsQuery) {
    const qb = this.dataSource
      .getRepository(Observation)
      .createQueryBuilder('o')
      .where('o.patient_id = :patientId', { patientId })
      .orderBy('o.recorded_at', 'DESC')
      .take(SERIES_LIMIT);
    if (q.type) qb.andWhere('o.type = :type', { type: q.type });
    // a time range lets Postgres skip whole monthly partitions
    if (q.from) qb.andWhere('o.recorded_at >= :from', { from: q.from });
    if (q.to) qb.andWhere('o.recorded_at < :to', { to: q.to });
    const rows = await qb.getMany();
    const key = rows.length ? await this.keys.forRead(patientId) : null;
    return { items: rows.map((o) => this.view(o, key)) };
  }

  async void(
    patientId: string,
    id: string,
    input: VoidVitalBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.dataSource.transaction(async (m) => {
      const o = await m.findOne(Observation, {
        where: { id, patientId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!o) throw new NotFoundException({ error: 'observation_not_found' });
      if (o.status !== 'active')
        throw new ConflictException({ error: 'already_entered_in_error' });
      await m
        .createQueryBuilder()
        .update(Observation)
        .set({ status: 'entered_in_error', errorReason: input.reason })
        .where({ id, recordedAt: o.recordedAt })
        .execute();
      await this.audit.record(m, meta, {
        action: 'void',
        actorId: actor.id,
        actorRole: actor.role,
        entityType: 'observation',
        entityId: id,
        patientId,
      });
      const saved = await m.findOneByOrFail(Observation, {
        id,
        recordedAt: o.recordedAt,
      });
      return this.view(saved, await this.keys.forRead(patientId, m));
    });
  }

  private view(
    o: Observation,
    key: RecordKey | null,
    plain?: { value: number; value2?: number },
  ) {
    const value = plain
      ? plain.value
      : Number(this.keys.openOptional(key, VALUE, o.id, o.valueEnc));
    const value2 = plain
      ? (plain.value2 ?? null)
      : o.value2Enc
        ? Number(this.keys.openOptional(key, VALUE2, o.id, o.value2Enc))
        : null;
    return {
      id: o.id,
      encounterId: o.encounterId,
      type: o.type,
      value,
      value2,
      unit: o.unit,
      status: o.status,
      errorReason: o.errorReason,
      recordedBy: o.recordedBy,
      recordedAt: o.recordedAt,
    };
  }
}
