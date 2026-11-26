import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { z } from 'zod';
import { AccessService } from '@hospital/access';
import { AuditPublisher } from '@hospital/audit-client';
import type { RequestMeta } from '@hospital/audit-client';
import { WARD_CHANGED, WARDS_TOPIC } from '@hospital/contracts';
import type { AuthUser, WardChanged } from '@hospital/contracts';
import { OutboxService } from '@hospital/events';
import { gauge } from '@hospital/metrics';
import { foreignKeyViolation, uniqueViolation } from '@hospital/db';
import {
  Bed,
  Room,
  Ward,
  WARD_KINDS,
} from '../database/entities/ward.entities.js';

const code = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9-]{1,20}$/);
export const CreateWardBody = z.object({
  code,
  name: z.string().trim().min(2).max(100),
  departmentId: z.uuid().nullable().default(null),
  kind: z.enum(WARD_KINDS).default('general'),
});
export type CreateWardBody = z.infer<typeof CreateWardBody>;
export const CreateCodeBody = z.object({ code });
export type CreateCodeBody = z.infer<typeof CreateCodeBody>;

interface BoardRow {
  bed_id: string;
  bed_code: string;
  bed_active: boolean;
  room_id: string;
  room_code: string;
  admission_id: string | null;
  patient_id: string | null;
  since: Date | null;
  visible: boolean | null;
}

/** Ward layout (admin) and the bed board. */
@Injectable()
export class WardsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly access: AccessService,
    private readonly audit: AuditPublisher,
    private readonly outbox: OutboxService,
  ) {
    const ds = this.dataSource;
    gauge({
      name: 'beds',
      help: 'Beds by state (in_service, occupied), whole hospital',
      labelNames: ['state'] as const,
      async collect() {
        const [r] = (await ds.query(
          `SELECT (SELECT count(*) FROM beds WHERE is_active)::int AS in_service,
                  (SELECT count(*) FROM bed_stays WHERE ends_at IS NULL)::int AS occupied`,
        )) as { in_service: number; occupied: number }[];
        this.set({ state: 'in_service' }, r?.in_service ?? 0);
        this.set({ state: 'occupied' }, r?.occupied ?? 0);
      },
    });
  }

  /**
   * ward.changed with the number of beds in service, after any change to the ward or its beds
   * (occupancy rates in reporting). In the same transaction as the change.
   */
  private async publishWard(m: EntityManager, wardId: string) {
    const [w] = (await m.query(
      `SELECT w.id, w.code, w.name,
              (SELECT count(*)::int FROM beds b JOIN rooms r ON r.id = b.room_id
                WHERE r.ward_id = w.id AND b.is_active) AS active_beds
         FROM wards w WHERE w.id = $1`,
      [wardId],
    )) as { id: string; code: string; name: string; active_beds: number }[];
    if (!w) return;
    const payload: WardChanged = {
      wardId: w.id,
      code: w.code,
      name: w.name,
      activeBeds: w.active_beds,
    };
    await this.outbox.add(m, {
      topic: WARDS_TOPIC,
      key: w.id,
      type: WARD_CHANGED,
      payload: payload as unknown as Record<string, unknown>,
    });
  }

  listWards() {
    return this.dataSource
      .getRepository(Ward)
      .find({ where: { isActive: true }, order: { code: 'ASC' } });
  }

  async createWard(body: CreateWardBody, actor: AuthUser, meta: RequestMeta) {
    return this.create(actor, meta, 'ward', async (m) => {
      const { identifiers } = await m.insert(Ward, body);
      await this.publishWard(m, identifiers[0].id as string);
      return m.findOneByOrFail(Ward, { id: identifiers[0].id as string });
    });
  }

  async createRoom(
    wardId: string,
    body: CreateCodeBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.create(actor, meta, 'room', async (m) => {
      const { identifiers } = await m.insert(Room, { wardId, code: body.code });
      return m.findOneByOrFail(Room, { id: identifiers[0].id as string });
    });
  }

  async createBed(
    roomId: string,
    body: CreateCodeBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.create(actor, meta, 'bed', async (m) => {
      const { identifiers } = await m.insert(Bed, { roomId, code: body.code });
      const room = await m.findOneByOrFail(Room, { id: roomId });
      await this.publishWard(m, room.wardId);
      return m.findOneByOrFail(Bed, { id: identifiers[0].id as string });
    });
  }

  /** Out of service (broken, deep cleaning). Only an empty bed. */
  async setBedActive(
    bedId: string,
    isActive: boolean,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.dataSource.transaction(async (m) => {
      const bed = await m.findOne(Bed, {
        where: { id: bedId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!bed) throw new NotFoundException({ error: 'bed_not_found' });
      if (!isActive) {
        const [{ occupied }] = (await m.query(
          `SELECT EXISTS (SELECT 1 FROM bed_stays WHERE bed_id = $1 AND ends_at IS NULL) AS occupied`,
          [bedId],
        )) as { occupied: boolean }[];
        if (occupied) throw new ConflictException({ error: 'bed_occupied' });
      }
      await m.update(Bed, { id: bedId }, { isActive });
      const room = await m.findOneByOrFail(Room, { id: bed.roomId });
      await this.publishWard(m, room.wardId);
      await this.audit.record(m, meta, {
        action: isActive ? 'bed_activated' : 'bed_deactivated',
        actorId: actor.id,
        actorRole: actor.role,
        entityType: 'bed',
        entityId: bedId,
      });
      return m.findOneByOrFail(Bed, { id: bedId });
    });
  }

  /**
   * Every bed of a ward: free / occupied / out of service. Who lies in a bed (patient id,
   * admission) is shown only to a doctor or nurse who may see that patient; everyone else
   * (reception, admin, other teams) sees "occupied".
   */
  async board(wardId: string, user: AuthUser) {
    const ward = await this.dataSource
      .getRepository(Ward)
      .findOneBy({ id: wardId });
    if (!ward) throw new NotFoundException({ error: 'ward_not_found' });
    const scope = this.access.scope(user, 'a.patient_id', 2);
    const rows = (await this.dataSource.query(
      `SELECT b.id AS bed_id, b.code AS bed_code, b.is_active AS bed_active,
              r.id AS room_id, r.code AS room_code,
              a.id AS admission_id, a.patient_id, s.starts_at AS since,
              ${scope ? `(a.id IS NOT NULL AND ${scope.sql})` : 'false'} AS visible
         FROM beds b
         JOIN rooms r ON r.id = b.room_id
         LEFT JOIN bed_stays s ON s.bed_id = b.id AND s.ends_at IS NULL
         LEFT JOIN admissions a ON a.id = s.admission_id
        WHERE r.ward_id = $1
        ORDER BY r.code, b.code`,
      [wardId, ...(scope?.params ?? [])],
    )) as BoardRow[];
    return {
      ward,
      beds: rows.map((r) => ({
        bedId: r.bed_id,
        bed: r.bed_code,
        room: r.room_code,
        state: !r.bed_active
          ? 'out_of_service'
          : r.admission_id
            ? 'occupied'
            : 'free',
        ...(r.visible
          ? {
              admissionId: r.admission_id,
              patientId: r.patient_id,
              since: r.since,
            }
          : {}),
      })),
    };
  }

  private async create<T extends { id: string }>(
    actor: AuthUser,
    meta: RequestMeta,
    entityType: string,
    work: (m: EntityManager) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.dataSource.transaction(async (m) => {
        const row = await work(m);
        await this.audit.record(m, meta, {
          action: 'create',
          actorId: actor.id,
          actorRole: actor.role,
          entityType,
          entityId: row.id,
        });
        return row;
      });
    } catch (error) {
      if (uniqueViolation(error))
        throw new ConflictException({ error: `${entityType}_code_taken` });
      if (foreignKeyViolation(error))
        throw new NotFoundException({ error: 'parent_not_found' });
      throw error;
    }
  }
}
