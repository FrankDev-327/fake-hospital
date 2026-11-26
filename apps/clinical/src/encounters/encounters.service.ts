import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { z } from 'zod';
import { AuditPublisher } from '@hospital/audit-client';
import type { RequestMeta } from '@hospital/audit-client';
import { ENCOUNTER_CHANGED, ENCOUNTERS_TOPIC } from '@hospital/contracts';
import type {
  AuthUser,
  BirthOpenEncounterRequest,
  EncounterChanged,
} from '@hospital/contracts';
import { uuidv7 } from '@hospital/db';
import { OutboxService } from '@hospital/events';
import type { RecordKey } from '@hospital/crypto';
import { ChartKeys, FIELDS } from '../common/chart-keys.js';
import {
  Encounter,
  ENCOUNTER_TYPES,
} from '../database/entities/encounter.entity.js';

export const StartEncounterBody = z.object({
  type: z.enum(ENCOUNTER_TYPES),
  reason: z.string().trim().min(2).max(2000).nullable().default(null),
  departmentId: z.uuid().nullable().default(null),
});
export type StartEncounterBody = z.infer<typeof StartEncounterBody>;

const LIST_LIMIT = 100;

@Injectable()
export class EncountersService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly keys: ChartKeys,
    private readonly audit: AuditPublisher,
    private readonly outbox: OutboxService,
  ) {}

  /** The doctor who starts the visit is its attending doctor. */
  async start(
    patientId: string,
    body: StartEncounterBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.dataSource.transaction(async (m) => {
      const key = await this.keys.forWrite(m, patientId);
      const id = uuidv7();
      await m.insert(Encounter, {
        id,
        patientId,
        doctorId: actor.id,
        departmentId: body.departmentId,
        type: body.type,
        reasonEnc: this.keys.sealOptional(
          key,
          FIELDS.encounterReason,
          id,
          body.reason,
        ),
      });
      await this.audit.record(m, meta, {
        action: 'create',
        actorId: actor.id,
        actorRole: actor.role,
        entityType: 'encounter',
        entityId: id,
        patientId,
        metadata: { type: body.type },
      });
      const encounter = await m.findOneByOrFail(Encounter, { id });
      await this.publish(m, encounter);
      return this.toView(encounter, key);
    });
  }

  /**
   * Birth saga step, inside the consumer's transaction: the newborn's inpatient visit, with the
   * id admissions made (its admission already points at it). The primary doctor is the
   * attending doctor. Idempotent: the visit already there = done.
   */
  async openForBirth(
    m: EntityManager,
    r: BirthOpenEncounterRequest,
    requestId: string | null,
  ) {
    if (await m.existsBy(Encounter, { id: r.encounterId })) return;
    const key = await this.keys.forWrite(m, r.babyPatientId);
    await m.insert(Encounter, {
      id: r.encounterId,
      patientId: r.babyPatientId,
      doctorId: r.doctorId,
      departmentId: r.departmentId,
      type: 'inpatient',
      reasonEnc: this.keys.seal(
        key,
        FIELDS.encounterReason,
        r.encounterId,
        'Newborn',
      ),
    });
    await this.audit.record(
      m,
      { ip: null, userAgent: null, requestId },
      {
        action: 'create',
        actorId: r.requestedBy,
        actorRole: null,
        entityType: 'encounter',
        entityId: r.encounterId,
        patientId: r.babyPatientId,
        metadata: { type: 'inpatient', via: 'birth' },
      },
    );
    await this.publish(
      m,
      await m.findOneByOrFail(Encounter, { id: r.encounterId }),
    );
  }

  async list(patientId: string) {
    const rows = await this.dataSource.getRepository(Encounter).find({
      where: { patientId },
      order: { startedAt: 'DESC' },
      take: LIST_LIMIT,
    });
    const key = rows.length ? await this.keys.forRead(patientId) : null;
    return { items: rows.map((e) => this.toView(e, key)) };
  }

  async get(patientId: string, encounterId: string) {
    const e = await this.dataSource
      .getRepository(Encounter)
      .findOneBy({ id: encounterId, patientId });
    if (!e) throw new NotFoundException({ error: 'encounter_not_found' });
    return this.toView(e, await this.keys.forRead(patientId));
  }

  /**
   * Closes the visit. Refused while it still has unsigned notes: a finished visit with drafts
   * nobody signs is a hole in the record.
   */
  async finish(
    patientId: string,
    encounterId: string,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.close(
      patientId,
      encounterId,
      'finished',
      actor,
      meta,
      async (m) => {
        const [{ drafts }] = (await m.query(
          `SELECT count(*)::int AS drafts FROM clinical_notes WHERE encounter_id = $1 AND status = 'draft'`,
          [encounterId],
        )) as { drafts: number }[];
        if (drafts > 0)
          throw new ConflictException({ error: 'unsigned_notes', drafts });
      },
    );
  }

  /**
   * Discharge saga step (called by the consumer, inside its transaction): finish the visit with
   * the same rule as finish(), but answer with a reason instead of throwing, so admissions can
   * tell the doctor what to fix. Idempotent: an already finished visit is "ok" again.
   */
  async finishForDischarge(
    m: EntityManager,
    patientId: string,
    encounterId: string,
    requestedBy: string,
    requestId: string | null,
  ): Promise<
    | { ok: true }
    | { ok: false; reason: string; details?: Record<string, unknown> }
  > {
    const e = await m.findOne(Encounter, {
      where: { id: encounterId, patientId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!e) return { ok: false, reason: 'encounter_not_found' };
    if (e.status === 'finished') return { ok: true };
    if (e.status === 'cancelled')
      return { ok: false, reason: 'encounter_cancelled' };
    const [{ drafts }] = (await m.query(
      `SELECT count(*)::int AS drafts FROM clinical_notes WHERE encounter_id = $1 AND status = 'draft'`,
      [encounterId],
    )) as { drafts: number }[];
    if (drafts > 0)
      return { ok: false, reason: 'unsigned_notes', details: { drafts } };

    await m
      .createQueryBuilder()
      .update(Encounter)
      .set({
        status: 'finished',
        endedAt: () => 'now()',
        version: () => 'version + 1',
      })
      .where({ id: encounterId })
      .execute();
    await this.audit.record(
      m,
      { ip: null, userAgent: null, requestId },
      {
        action: 'finish',
        actorId: requestedBy,
        actorRole: 'doctor',
        entityType: 'encounter',
        entityId: encounterId,
        patientId,
        metadata: { via: 'discharge' },
      },
    );
    await this.publish(
      m,
      await m.findOneByOrFail(Encounter, { id: encounterId }),
    );
    return { ok: true };
  }

  /** For a visit opened by mistake: only while nothing was signed or diagnosed in it. */
  async cancel(
    patientId: string,
    encounterId: string,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.close(
      patientId,
      encounterId,
      'cancelled',
      actor,
      meta,
      async (m) => {
        const [{ records }] = (await m.query(
          `SELECT (SELECT count(*) FROM clinical_notes WHERE encounter_id = $1 AND status <> 'draft')
              + (SELECT count(*) FROM diagnoses WHERE encounter_id = $1) AS records`,
          [encounterId],
        )) as { records: string }[];
        if (Number(records) > 0)
          throw new ConflictException({ error: 'encounter_has_records' });
      },
    );
  }

  /** Locks an open encounter of this patient for a change; 404 / 409 otherwise. */
  async lockOpen(
    m: EntityManager,
    patientId: string,
    encounterId: string,
  ): Promise<Encounter> {
    const e = await m.findOne(Encounter, {
      where: { id: encounterId, patientId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!e) throw new NotFoundException({ error: 'encounter_not_found' });
    if (e.status !== 'in_progress')
      throw new ConflictException({
        error: 'encounter_closed',
        status: e.status,
      });
    return e;
  }

  private async close(
    patientId: string,
    encounterId: string,
    status: 'finished' | 'cancelled',
    actor: AuthUser,
    meta: RequestMeta,
    precondition: (m: EntityManager) => Promise<void>,
  ) {
    return this.dataSource.transaction(async (m) => {
      await this.lockOpen(m, patientId, encounterId);
      await precondition(m);
      await m
        .createQueryBuilder()
        .update(Encounter)
        .set({ status, endedAt: () => 'now()', version: () => 'version + 1' })
        .where({ id: encounterId })
        .execute();
      await this.audit.record(m, meta, {
        action: status === 'finished' ? 'finish' : 'cancel',
        actorId: actor.id,
        actorRole: actor.role,
        entityType: 'encounter',
        entityId: encounterId,
        patientId,
      });
      const encounter = await m.findOneByOrFail(Encounter, { id: encounterId });
      await this.publish(m, encounter);
      return this.toView(encounter, await this.keys.forRead(patientId, m));
    });
  }

  /** Visit state for other services (medication only prescribes in an open visit). No text. */
  private publish(m: EntityManager, e: Encounter) {
    const payload: EncounterChanged = {
      encounterId: e.id,
      patientId: e.patientId,
      type: e.type,
      status: e.status,
      version: e.version,
    };
    return this.outbox.add(m, {
      topic: ENCOUNTERS_TOPIC,
      key: e.id,
      type: ENCOUNTER_CHANGED,
      payload: payload as unknown as Record<string, unknown>,
    });
  }

  private toView(e: Encounter, key: RecordKey | null) {
    return {
      id: e.id,
      patientId: e.patientId,
      doctorId: e.doctorId,
      departmentId: e.departmentId,
      type: e.type,
      status: e.status,
      reason: this.keys.openOptional(
        key,
        FIELDS.encounterReason,
        e.id,
        e.reasonEnc,
      ),
      startedAt: e.startedAt,
      endedAt: e.endedAt,
      version: e.version,
    };
  }
}
