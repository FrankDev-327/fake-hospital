import {
  BadRequestException,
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
import {
  BIRTH_GRANT_ACCESS_REQUESTED,
  BIRTH_OPEN_ENCOUNTER_REQUESTED,
  BIRTH_RECORDED,
  BIRTH_REGISTER_PATIENT_REQUESTED,
  BIRTH_STATS_TOPIC,
  BIRTH_STEPS,
  BIRTHS_TOPIC,
  DELIVERY_CHANGED,
} from '@hospital/contracts';
import type {
  AuthUser,
  BirthGrantAccessRequest,
  BirthOpenEncounterRequest,
  BirthRecorded,
  BirthRegisterPatientRequest,
  BirthStep,
  DeliveryChanged,
} from '@hospital/contracts';
import { uniqueViolation, uuidv7 } from '@hospital/db';
import { OutboxService } from '@hospital/events';
import { Admission, BedStay } from '../database/entities/admission.entities.js';
import { StaffCopy } from '../database/entities/appointment.entities.js';
import {
  Birth,
  BirthStepRow,
  Delivery,
  DeliveryTeamMember,
} from '../database/entities/delivery.entities.js';
import { AdmissionsService } from '../admissions/admissions.service.js';
import { births } from '../metrics.js';

/** The delivery team sees the newborn for this long after the birth is registered. */
export const DELIVERY_ACCESS_MINUTES = 60;
const LIST_LIMIT = 200;
/** Wards a newborn's cot may be in: rooming in with the mother, the nursery, or intensive care. */
const NEWBORN_WARDS = ['maternity', 'nursery', 'nicu'];

const reason = z.string().trim().min(3).max(200);
const staffIds = z.array(z.uuid()).max(10).default([]);

export const RegisterBirthBody = z
  .object({
    sex: z.enum(['female', 'male', 'unknown']),
    /** When the baby was born; default now. */
    bornAt: z.coerce.date().optional(),
    /** The cot: a bed in a maternity (rooming in), nursery or NICU ward. */
    cotBedId: z.uuid(),
    /** Becomes the baby's main doctor (a pediatrician / neonatologist on duty). */
    primaryDoctorId: z.uuid(),
    /** Who helped. The person registering is added automatically. */
    team: z
      .object({ doctorIds: staffIds, nurseIds: staffIds })
      .default({ doctorIds: [], nurseIds: [] }),
  })
  .superRefine((b, ctx) => {
    const at = b.bornAt?.getTime() ?? Date.now();
    if (at > Date.now() + 60_000)
      ctx.addIssue({
        code: 'custom',
        path: ['bornAt'],
        message: 'is in the future',
      });
    if (at < Date.now() - 24 * 3600_000)
      ctx.addIssue({
        code: 'custom',
        path: ['bornAt'],
        message: 'more than 24 hours ago',
      });
  });
export type RegisterBirthBody = z.infer<typeof RegisterBirthBody>;

export const CancelDeliveryBody = z.object({ reason });
export type CancelDeliveryBody = z.infer<typeof CancelDeliveryBody>;

export const ListDeliveriesQuery = z.object({
  status: z.enum(['in_labor', 'delivered', 'cancelled']).default('in_labor'),
});
export type ListDeliveriesQuery = z.infer<typeof ListDeliveriesQuery>;

const letter = (order: number) =>
  order <= 26 ? String.fromCharCode(64 + order) : String(order);

/**
 * Labor and births (the delivery ward).
 *
 *   start:    the mother lies in a DELIVERY ward -> delivery "in_labor" (filterable list)
 *   birth:    one transaction: the baby's ids, its admission in a cot, the delivery team,
 *             the delivery "delivered", and the three saga commands (see BIRTHS_TOPIC)
 *   cancel:   false alarm, only while no baby was born
 *
 * Every route checks the mother's access (the care team of the mother). The baby gets its own
 * access from identity through the saga, a few seconds later.
 */
@Injectable()
export class DeliveriesService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly access: AccessService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditPublisher,
    private readonly admissions: AdmissionsService,
  ) {}

  // ---------- labor ----------

  async start(motherId: string, actor: AuthUser, meta: RequestMeta) {
    try {
      return await this.dataSource.transaction(async (m) => {
        const admission = await m.findOne(Admission, {
          where: { patientId: motherId, status: 'active' },
          lock: { mode: 'pessimistic_write' },
        });
        if (!admission)
          throw new ConflictException({
            error: 'not_admitted',
            hint: 'admit her to a delivery ward first',
          });
        const [bed] = (await m.query(
          `SELECT w.kind FROM bed_stays s
             JOIN beds b ON b.id = s.bed_id JOIN rooms r ON r.id = b.room_id
             JOIN wards w ON w.id = r.ward_id
            WHERE s.admission_id = $1 AND s.ends_at IS NULL`,
          [admission.id],
        )) as { kind: string }[];
        if (bed?.kind !== 'delivery')
          throw new ConflictException({
            error: 'not_in_delivery_ward',
            hint: 'transfer her to a delivery room first',
          });
        const { identifiers } = await m.insert(Delivery, {
          motherPatientId: motherId,
          motherAdmissionId: admission.id,
          startedBy: actor.id,
        });
        const id = identifiers[0].id as string;
        await this.record(m, meta, actor, 'labor_started', id, motherId);
        await this.publish(m, id);
        return this.view(m, id);
      });
    } catch (error) {
      if (uniqueViolation(error) === 'UQ_deliveries_mother_in_labor')
        throw new ConflictException({ error: 'already_in_labor' });
      throw error;
    }
  }

  /** False alarm: back to "not in labor". Only while no baby was born of it. */
  async cancel(
    id: string,
    body: CancelDeliveryBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.dataSource.transaction(async (m) => {
      const d = await this.lockDelivery(m, id, actor);
      if (d.status !== 'in_labor')
        throw new ConflictException({
          error: 'not_in_labor',
          status: d.status,
        });
      await m
        .createQueryBuilder()
        .update(Delivery)
        .set({
          status: 'cancelled',
          cancelledAt: () => 'now()',
          cancelReason: body.reason,
        })
        .where({ id })
        .execute();
      await this.record(
        m,
        meta,
        actor,
        'labor_cancelled',
        id,
        d.motherPatientId,
      );
      await this.publish(m, id);
      return this.view(m, id);
    });
  }

  /**
   * The ward's list: deliveries in a status (default in_labor), with where the mother lies.
   * Only mothers the caller may see (her care team).
   */
  async list(query: ListDeliveriesQuery, user: AuthUser) {
    const scope = this.access.scope(user, 'd.mother_patient_id', 2);
    if (!scope) return { items: [] };
    const rows = (await this.dataSource.query(
      `SELECT d.id, d.mother_patient_id AS "motherPatientId", d.status,
              d.started_at AS "startedAt", d.delivered_at AS "deliveredAt",
              w.code AS "wardCode", r.code AS "room", b.code AS "bed",
              (SELECT count(*)::int FROM births x WHERE x.delivery_id = d.id) AS babies
         FROM deliveries d
         LEFT JOIN bed_stays s ON s.admission_id = d.mother_admission_id AND s.ends_at IS NULL
         LEFT JOIN beds b ON b.id = s.bed_id
         LEFT JOIN rooms r ON r.id = b.room_id
         LEFT JOIN wards w ON w.id = r.ward_id
        WHERE d.status = $1 AND ${scope.sql}
        ORDER BY d.started_at
        LIMIT ${LIST_LIMIT}`,
      [query.status, ...scope.params],
    )) as unknown[];
    return { items: rows };
  }

  async get(id: string, user: AuthUser) {
    const d = await this.dataSource.getRepository(Delivery).findOneBy({ id });
    if (!d) throw new NotFoundException({ error: 'delivery_not_found' });
    await this.access.require(user, d.motherPatientId);
    return this.view(this.dataSource.manager, id);
  }

  // ---------- birth ----------

  /**
   * A baby is born. 202: the baby's record, access and visit are made by other services (the
   * saga); births[].status turns "ready" within seconds (or GET the delivery again).
   *
   * Everything that can fail runs HERE first, in one transaction, so the saga never has to
   * undo anything: the delivery is open, the cot is a free newborn bed (unique index), the
   * doctors and nurses are active staff of the right role (staff_copy).
   */
  async registerBirth(
    deliveryId: string,
    body: RegisterBirthBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    const team = {
      doctorIds: new Set(body.team.doctorIds),
      nurseIds: new Set(body.team.nurseIds),
    };
    // whoever registers the birth was there: they need to see the baby too
    if (actor.role === 'doctor') team.doctorIds.add(actor.id);
    if (actor.role === 'nurse') team.nurseIds.add(actor.id);
    try {
      return await this.dataSource.transaction(async (m) => {
        const d = await this.lockDelivery(m, deliveryId, actor);
        if (d.status === 'cancelled')
          throw new ConflictException({ error: 'delivery_cancelled' });

        await this.requireCot(m, body.cotBedId);
        await this.requireStaff(m, [body.primaryDoctorId], 'doctor');
        await this.requireStaff(m, [...team.doctorIds], 'doctor');
        await this.requireStaff(m, [...team.nurseIds], 'nurse');

        const [{ n }] = (await m.query(
          `SELECT count(*)::int AS n FROM births WHERE delivery_id = $1`,
          [deliveryId],
        )) as { n: number }[];
        const birthOrder = n + 1;
        const babyPatientId = uuidv7();
        const encounterId = uuidv7();
        const bornAt = body.bornAt ?? new Date();

        // the baby's stay, in its cot (unique index: a taken cot fails here)
        const { identifiers } = await m.insert(Admission, {
          patientId: babyPatientId,
          encounterId,
          admittedBy: actor.id,
        });
        const babyAdmissionId = identifiers[0].id as string;
        await m.insert(BedStay, {
          admissionId: babyAdmissionId,
          bedId: body.cotBedId,
          movedBy: actor.id,
          reason: 'newborn',
        });
        await m.insert(Birth, {
          babyPatientId,
          deliveryId,
          birthOrder,
          sex: body.sex,
          bornAt,
          primaryDoctorId: body.primaryDoctorId,
          babyAdmissionId,
          registeredBy: actor.id,
        });
        await m.insert(
          BirthStepRow,
          BIRTH_STEPS.map((step) => ({
            babyPatientId,
            step,
            status: 'pending' as const,
          })),
        );
        // twins: the team is recorded once, the second birth adds only new people
        await m
          .createQueryBuilder()
          .insert()
          .into(DeliveryTeamMember)
          .values([
            ...[...team.doctorIds].map((staffId) => ({
              deliveryId,
              staffId,
              role: 'doctor' as const,
              addedBy: actor.id,
            })),
            ...[...team.nurseIds].map((staffId) => ({
              deliveryId,
              staffId,
              role: 'nurse' as const,
              addedBy: actor.id,
            })),
          ])
          .orIgnore()
          .execute();
        if (d.status === 'in_labor') {
          await m
            .createQueryBuilder()
            .update(Delivery)
            .set({ status: 'delivered', deliveredAt: () => 'now()' })
            .where({ id: deliveryId })
            .execute();
        }

        const birth = await m.findOneByOrFail(Birth, { babyPatientId });
        // de-identified fact for reporting (births by sex): the baby's admission, not the baby
        const fact: BirthRecorded = {
          admissionId: babyAdmissionId,
          sex: birth.sex,
          bornAt: birth.bornAt.toISOString(),
        };
        await this.outbox.add(m, {
          topic: BIRTH_STATS_TOPIC,
          key: babyAdmissionId,
          type: BIRTH_RECORDED,
          payload: fact as unknown as Record<string, unknown>,
        });
        for (const step of BIRTH_STEPS)
          await this.sendStep(m, step, birth, d.motherPatientId);

        await this.audit.record(m, meta, {
          action: 'birth_registered',
          actorId: actor.id,
          actorRole: actor.role,
          entityType: 'birth',
          entityId: babyPatientId,
          patientId: babyPatientId,
          metadata: {
            deliveryId,
            motherId: d.motherPatientId,
            birthOrder,
            cotBedId: body.cotBedId,
          },
        });
        await this.publish(m, deliveryId);
        await this.admissions.publishAndView(m, babyAdmissionId);
        births.inc({ outcome: 'registered' });
        return {
          babyPatientId,
          birthOrder,
          label: letter(birthOrder),
          babyAdmissionId,
          delivery: await this.view(m, deliveryId),
        };
      });
    } catch (error) {
      if (uniqueViolation(error) === 'UQ_bed_stays_bed_current')
        throw new ConflictException({ error: 'cot_occupied' });
      throw error;
    }
  }

  /** Resend the steps that timed out or failed (every handler is idempotent: safe). */
  async retryBirth(
    deliveryId: string,
    babyPatientId: string,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.dataSource.transaction(async (m) => {
      const d = await this.lockDelivery(m, deliveryId, actor);
      const birth = await m.findOne(Birth, {
        where: { babyPatientId, deliveryId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!birth) throw new NotFoundException({ error: 'birth_not_found' });
      const stuck = await m.find(BirthStepRow, {
        where: [
          { babyPatientId, status: 'timed_out' },
          { babyPatientId, status: 'failed' },
        ],
      });
      if (!stuck.length)
        throw new ConflictException({
          error: 'nothing_to_retry',
          hint: 'no step has timed out or failed',
        });
      for (const s of stuck) {
        await m.update(
          BirthStepRow,
          { babyPatientId, step: s.step },
          { status: 'pending', detail: 'retried' },
        );
        await this.sendStep(m, s.step, birth, d.motherPatientId);
      }
      await m.update(
        Birth,
        { babyPatientId },
        { status: 'registering', failure: null },
      );
      await this.audit.record(m, meta, {
        action: 'birth_retried',
        actorId: actor.id,
        actorRole: actor.role,
        entityType: 'birth',
        entityId: babyPatientId,
        patientId: babyPatientId,
        metadata: { steps: stuck.map((s) => s.step) },
      });
      return this.view(m, deliveryId);
    });
  }

  /**
   * The command for one step, rebuilt from what is stored (so a retry sends exactly the same).
   * The team's access ends DELIVERY_ACCESS_MINUTES after the birth was registered.
   */
  private async sendStep(
    m: EntityManager,
    step: BirthStep,
    birth: Birth,
    motherPatientId: string,
  ) {
    const send = (type: string, payload: object) =>
      this.outbox.add(m, {
        topic: BIRTHS_TOPIC,
        key: birth.babyPatientId,
        type,
        payload: payload as Record<string, unknown>,
      });
    if (step === 'register_patient') {
      const r: BirthRegisterPatientRequest = {
        babyPatientId: birth.babyPatientId,
        motherPatientId,
        birthOrder: birth.birthOrder,
        sex: birth.sex,
        bornAt: new Date(birth.bornAt).toISOString(),
        requestedBy: birth.registeredBy,
      };
      return send(BIRTH_REGISTER_PATIENT_REQUESTED, r);
    }
    if (step === 'grant_access') {
      const team = await m.findBy(DeliveryTeamMember, {
        deliveryId: birth.deliveryId,
      });
      const r: BirthGrantAccessRequest = {
        babyPatientId: birth.babyPatientId,
        primaryDoctorId: birth.primaryDoctorId,
        doctorIds: team
          .filter((t) => t.role === 'doctor')
          .map((t) => t.staffId),
        nurseIds: team.filter((t) => t.role === 'nurse').map((t) => t.staffId),
        accessEndsAt: new Date(
          new Date(birth.createdAt).getTime() +
            DELIVERY_ACCESS_MINUTES * 60_000,
        ).toISOString(),
        requestedBy: birth.registeredBy,
      };
      return send(BIRTH_GRANT_ACCESS_REQUESTED, r);
    }
    const admission = await m.findOneByOrFail(Admission, {
      id: birth.babyAdmissionId,
    });
    const [ward] = (await m.query(
      `SELECT w.department_id FROM bed_stays s
         JOIN beds b ON b.id = s.bed_id JOIN rooms r ON r.id = b.room_id
         JOIN wards w ON w.id = r.ward_id
        WHERE s.admission_id = $1 ORDER BY s.starts_at LIMIT 1`,
      [admission.id],
    )) as { department_id: string | null }[];
    const r: BirthOpenEncounterRequest = {
      babyPatientId: birth.babyPatientId,
      encounterId: admission.encounterId,
      doctorId: birth.primaryDoctorId,
      departmentId: ward?.department_id ?? null,
      requestedBy: birth.registeredBy,
    };
    return send(BIRTH_OPEN_ENCOUNTER_REQUESTED, r);
  }

  // ---------- helpers ----------

  /** The delivery, locked, after the caller's access to the mother is checked (404 otherwise). */
  private async lockDelivery(m: EntityManager, id: string, actor: AuthUser) {
    const d = await m.findOne(Delivery, {
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
    if (!d) throw new NotFoundException({ error: 'delivery_not_found' });
    await this.access.require(actor, d.motherPatientId);
    return d;
  }

  private async requireCot(m: EntityManager, bedId: string) {
    const [bed] = (await m.query(
      `SELECT b.is_active, w.kind FROM beds b
         JOIN rooms r ON r.id = b.room_id JOIN wards w ON w.id = r.ward_id
        WHERE b.id = $1`,
      [bedId],
    )) as { is_active: boolean; kind: string }[];
    if (!bed) throw new BadRequestException({ error: 'bed_not_found' });
    if (!bed.is_active)
      throw new ConflictException({ error: 'bed_out_of_service' });
    if (!NEWBORN_WARDS.includes(bed.kind))
      throw new ConflictException({
        error: 'not_a_newborn_bed',
        hint: `a cot in a ${NEWBORN_WARDS.join(' / ')} ward`,
        wardKind: bed.kind,
      });
  }

  /** Every id is an active staff member with this role (admissions' copy of identity's staff). */
  private async requireStaff(
    m: EntityManager,
    ids: string[],
    role: 'doctor' | 'nurse',
  ) {
    if (!ids.length) return;
    const found = await m.findBy(
      StaffCopy,
      ids.map((staffId) => ({ staffId })),
    );
    for (const id of ids) {
      const s = found.find((f) => f.staffId === id);
      if (!s || s.role !== role || !s.isActive)
        throw new BadRequestException({
          error: `not_an_active_${role}`,
          staffId: id,
        });
    }
  }

  /** delivery.changed (ids and status only) for live screens following the mother. */
  private async publish(m: EntityManager, id: string) {
    const d = await m.findOneByOrFail(Delivery, { id });
    const [{ n }] = (await m.query(
      `SELECT count(*)::int AS n FROM births WHERE delivery_id = $1`,
      [id],
    )) as { n: number }[];
    const payload: DeliveryChanged = {
      deliveryId: d.id,
      patientId: d.motherPatientId,
      status: d.status,
      babies: n,
      version: d.version,
    };
    await this.outbox.add(m, {
      topic: BIRTHS_TOPIC,
      key: d.id,
      type: DELIVERY_CHANGED,
      payload: payload as unknown as Record<string, unknown>,
    });
  }

  private async view(m: EntityManager, id: string) {
    const d = await m.findOneByOrFail(Delivery, { id });
    const team = await m.find(DeliveryTeamMember, {
      where: { deliveryId: id },
      order: { addedAt: 'ASC' },
    });
    const babies = await m.find(Birth, {
      where: { deliveryId: id },
      order: { birthOrder: 'ASC' },
    });
    const steps = babies.length
      ? await m.find(BirthStepRow, {
          where: babies.map((b) => ({ babyPatientId: b.babyPatientId })),
        })
      : [];
    return {
      id: d.id,
      motherPatientId: d.motherPatientId,
      motherAdmissionId: d.motherAdmissionId,
      status: d.status,
      startedBy: d.startedBy,
      startedAt: d.startedAt,
      deliveredAt: d.deliveredAt,
      cancelledAt: d.cancelledAt,
      cancelReason: d.cancelReason,
      team: team.map((t) => ({
        staffId: t.staffId,
        role: t.role,
        addedAt: t.addedAt,
      })),
      births: babies.map((b) => ({
        babyPatientId: b.babyPatientId,
        birthOrder: b.birthOrder,
        label: letter(b.birthOrder),
        sex: b.sex,
        bornAt: b.bornAt,
        primaryDoctorId: b.primaryDoctorId,
        babyAdmissionId: b.babyAdmissionId,
        status: b.status,
        failure: b.failure,
        steps: steps
          .filter((s) => s.babyPatientId === b.babyPatientId)
          .map((s) => ({ step: s.step, status: s.status, detail: s.detail })),
      })),
      version: d.version,
    };
  }

  private record(
    m: EntityManager,
    meta: RequestMeta,
    actor: AuthUser,
    action: string,
    deliveryId: string,
    motherId: string,
  ) {
    return this.audit.record(m, meta, {
      action,
      actorId: actor.id,
      actorRole: actor.role,
      entityType: 'delivery',
      entityId: deliveryId,
      patientId: motherId,
    });
  }
}
