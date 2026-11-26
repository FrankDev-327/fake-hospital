import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, IsNull, MoreThan } from 'typeorm';
import type { EntityManager, FindOptionsWhere } from 'typeorm';
import { AuditPublisher } from '@hospital/audit-client';
import type { RequestMeta } from '@hospital/audit-client';
import {
  ACCESS_TOPIC,
  DOCTOR_NURSE_CHANGED,
  DOCTOR_PATIENT_CHANGED,
  NURSE_PATIENT_CHANGED,
} from '@hospital/contracts';
import type {
  AuthUser,
  BirthGrantAccessRequest,
  DoctorNurseChanged,
  DoctorPatientChanged,
  NursePatientChanged,
  StaffRole,
} from '@hospital/contracts';
import type { AssignmentKind } from '@hospital/contracts';
import { uniqueViolation } from '@hospital/db';
import { OutboxService } from '@hospital/events';
import { BreakGlassReview } from '../database/entities/break-glass-review.entity.js';
import { DoctorNurse } from '../database/entities/doctor-nurse.entity.js';
import { DoctorPatient } from '../database/entities/doctor-patient.entity.js';
import { KnownPatient } from '../database/entities/known-patient.entity.js';
import { NursePatient } from '../database/entities/nurse-patient.entity.js';
import { Staff } from '../database/entities/staff.entity.js';
import type {
  AssignDoctorBody,
  AssignNurseBody,
  HandoverBody,
  ListDoctorNurseQuery,
  ListDoctorPatientQuery,
} from './assignments.schemas.js';
import { breakGlassUses } from '../metrics.js';

const LIST_LIMIT = 200;
/** How long a break-the-glass access lasts before it ends by itself. */
export const BREAK_GLASS_HOURS = 4;

/** Active = ended in the future or not ended. Same rule as the access check in every service. */
const activeWhere = <
  T extends { endsAt: Date | null },
>(): FindOptionsWhere<T>[] =>
  [
    { endsAt: IsNull() },
    { endsAt: MoreThan(new Date()) },
  ] as FindOptionsWhere<T>[];

/**
 * Starting and ending assignments. Every change, in ONE transaction:
 *   1. the assignment row (times come from Postgres now(), so copies with slightly different
 *      clocks can't break the "ends after it starts" CHECK)
 *   2. a *.changed event with the full assignment state (outbox -> Kafka -> every service's
 *      patient_access copy)
 *   3. an audit record
 */
@Injectable()
export class AssignmentsService {
  private readonly logger = new Logger(AssignmentsService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly outbox: OutboxService,
    private readonly audit: AuditPublisher,
  ) {}

  // ---------- doctor ↔ patient ----------

  /**
   * The patient must exist: checked against known_patients, identity's copy of the patients
   * service's patient.registered events. A patient registered a second ago may not be there
   * yet (Kafka delay): the error says so, retrying shortly works.
   */
  async assignDoctor(
    body: AssignDoctorBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    try {
      return await this.dataSource.transaction(async (m) => {
        await this.requireKnownPatient(m, body.patientId);
        await this.requireActive(m, body.doctorId, 'doctor');
        const row = await this.insertDoctorPatient(
          m,
          body.patientId,
          body.doctorId,
          body.kind,
          body.reason,
          actor,
          body.endsAt,
        );
        await this.publishDoctorPatient(m, row, meta);
        await this.audit.record(m, meta, {
          action: 'assignment_started',
          actorId: actor.id,
          actorRole: actor.role,
          entityType: 'doctor_patient',
          entityId: row.id,
          patientId: row.patientId,
          metadata: { doctorId: row.doctorId, kind: row.kind },
        });
        return row;
      });
    } catch (error) {
      if (uniqueViolation(error) === 'UQ_doctor_patient_active_primary') {
        throw new ConflictException({
          error: 'patient_has_primary_doctor',
          hint: 'use handover',
        });
      }
      throw error;
    }
  }

  /** Main doctor changes: old primary ends and new one starts at the same instant. */
  async handover(body: HandoverBody, actor: AuthUser, meta: RequestMeta) {
    return this.dataSource.transaction(async (m) => {
      await this.requireActive(m, body.toDoctorId, 'doctor');
      // FOR UPDATE: two handovers of the same patient at once can't both end the same row
      const current = await m.findOne(DoctorPatient, {
        where: { patientId: body.patientId, kind: 'primary', endsAt: IsNull() },
        lock: { mode: 'pessimistic_write' },
      });
      if (!current)
        throw new NotFoundException({
          error: 'no_primary_doctor',
          hint: 'assign one first',
        });
      if (current.doctorId === body.toDoctorId)
        throw new ConflictException({ error: 'already_primary_doctor' });

      const ended = await this.endRow(m, DoctorPatient, current.id);
      const started = await this.insertDoctorPatient(
        m,
        body.patientId,
        body.toDoctorId,
        'primary',
        body.reason,
        actor,
        null,
      );
      await this.publishDoctorPatient(m, ended, meta);
      await this.publishDoctorPatient(m, started, meta);
      await this.audit.record(m, meta, {
        action: 'handover',
        actorId: actor.id,
        actorRole: actor.role,
        entityType: 'doctor_patient',
        entityId: started.id,
        patientId: body.patientId,
        metadata: {
          fromDoctorId: ended.doctorId,
          toDoctorId: started.doctorId,
          endedAssignmentId: ended.id,
        },
      });
      return { ended, started };
    });
  }

  async endDoctorPatient(id: string, actor: AuthUser, meta: RequestMeta) {
    return this.dataSource.transaction(async (m) => {
      await this.requireActiveRow(m, DoctorPatient, id);
      const row = await this.endRow(m, DoctorPatient, id);
      await this.publishDoctorPatient(m, row, meta);
      await this.audit.record(m, meta, {
        action: 'assignment_ended',
        actorId: actor.id,
        actorRole: actor.role,
        entityType: 'doctor_patient',
        entityId: row.id,
        patientId: row.patientId,
      });
      return row;
    });
  }

  listDoctorPatient(q: ListDoctorPatientQuery) {
    const base: FindOptionsWhere<DoctorPatient> = {};
    if (q.patientId) base.patientId = q.patientId;
    if (q.doctorId) base.doctorId = q.doctorId;
    const where = q.includeEnded
      ? base
      : activeWhere<DoctorPatient>().map((w) => ({ ...base, ...w }));
    return this.dataSource
      .getRepository(DoctorPatient)
      .find({ where, order: { startsAt: 'DESC' }, take: LIST_LIMIT });
  }

  // ---------- break-the-glass ----------

  /**
   * Emergency access to a patient who isn't yours (unconscious patient in the ER, the treating
   * doctor unreachable). The doctor gives it to themself, with a written reason:
   *   - an 'emergency' assignment that ends after 4 hours by itself
   *   - published like any assignment, so every service lets the doctor in within seconds
   *   - audited as break_glass (with the reason), logged as a warning, and put in the admin's
   *     review queue: each use is checked afterwards (justified / unjustified)
   * Not for patients the doctor can already see (409): nothing to break.
   */
  async breakGlass(
    patientId: string,
    reason: string,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.dataSource.transaction(async (m) => {
      await this.requireKnownPatient(m, patientId);
      await this.requireActive(m, actor.id, 'doctor');
      const [already] = (await m.query(
        `SELECT 1 FROM doctor_patient
          WHERE doctor_id = $1 AND patient_id = $2
            AND starts_at <= now() AND (ends_at IS NULL OR ends_at > now())`,
        [actor.id, patientId],
      )) as unknown[];
      if (already) throw new ConflictException({ error: 'already_has_access' });

      const endsAt = new Date(Date.now() + BREAK_GLASS_HOURS * 3600_000);
      const row = await this.insertDoctorPatient(
        m,
        patientId,
        actor.id,
        'emergency',
        reason,
        actor,
        endsAt,
      );
      await this.publishDoctorPatient(m, row, meta);
      await this.audit.record(m, meta, {
        action: 'break_glass',
        actorId: actor.id,
        actorRole: actor.role,
        entityType: 'doctor_patient',
        entityId: row.id,
        patientId,
        reason,
        metadata: { endsAt: endsAt.toISOString() },
      });
      breakGlassUses.inc();
      this.logger.warn(
        `BREAK-THE-GLASS by doctor ${actor.id} on patient ${patientId} (assignment ${row.id})`,
      );
      return row;
    });
  }

  /** The doctor is done early: their own emergency access ends now. */
  async endEmergency(assignmentId: string, actor: AuthUser, meta: RequestMeta) {
    return this.dataSource.transaction(async (m) => {
      const row = await m.findOne(DoctorPatient, {
        where: { id: assignmentId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!row || row.kind !== 'emergency' || row.doctorId !== actor.id) {
        throw new NotFoundException({ error: 'emergency_access_not_found' });
      }
      if (row.endsAt && row.endsAt <= new Date())
        throw new ConflictException({ error: 'assignment_already_ended' });
      const ended = await this.endRow(m, DoctorPatient, assignmentId);
      await this.publishDoctorPatient(m, ended, meta);
      await this.audit.record(m, meta, {
        action: 'break_glass_ended',
        actorId: actor.id,
        actorRole: actor.role,
        entityType: 'doctor_patient',
        entityId: assignmentId,
        patientId: row.patientId,
      });
      return ended;
    });
  }

  /** Admin: every emergency access not reviewed yet, oldest first, with the doctor's reason. */
  reviewQueue() {
    return this.dataSource.query(
      `SELECT dp.id, dp.doctor_id AS "doctorId", dp.patient_id AS "patientId", dp.reason,
              dp.starts_at AS "startsAt", dp.ends_at AS "endsAt"
         FROM doctor_patient dp
        WHERE dp.kind = 'emergency'
          AND NOT EXISTS (SELECT 1 FROM break_glass_reviews r WHERE r.assignment_id = dp.id)
        ORDER BY dp.starts_at
        LIMIT 200`,
    ) as Promise<unknown[]>;
  }

  async review(
    assignmentId: string,
    outcome: 'justified' | 'unjustified',
    note: string | null,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    try {
      return await this.dataSource.transaction(async (m) => {
        const row = await m.findOneBy(DoctorPatient, {
          id: assignmentId,
          kind: 'emergency',
        });
        if (!row)
          throw new NotFoundException({ error: 'emergency_access_not_found' });
        await m.insert(BreakGlassReview, {
          assignmentId,
          outcome,
          note,
          reviewedBy: actor.id,
        });
        await this.audit.record(m, meta, {
          action: 'break_glass_reviewed',
          actorId: actor.id,
          actorRole: actor.role,
          entityType: 'doctor_patient',
          entityId: assignmentId,
          patientId: row.patientId,
          metadata: { outcome, doctorId: row.doctorId },
        });
        return m.findOneByOrFail(BreakGlassReview, { assignmentId });
      });
    } catch (error) {
      if (uniqueViolation(error))
        throw new ConflictException({ error: 'already_reviewed' });
      throw error;
    }
  }

  // ---------- births ----------

  /**
   * Birth saga step (called by the consumer, inside its transaction): the newborn gets
   *   - a primary doctor (unless it already has one: a retried command)
   *   - 'delivery' access until accessEndsAt for every doctor and nurse of the delivery team
   * No known_patients check: the command comes from admissions' saga, and the patient record
   * is being created by patients at the same moment (its event may arrive after this one).
   * Idempotent: a retried command finds the rows already there and adds nothing.
   * Staff that is no longer active is skipped (logged), the rest still gets access.
   */
  async grantBirthAccess(
    m: EntityManager,
    r: BirthGrantAccessRequest,
    requestId: string | null,
  ) {
    const meta: RequestMeta = { ip: null, userAgent: null, requestId };
    const actor = { id: r.requestedBy } as AuthUser;
    const endsAt = new Date(r.accessEndsAt);
    const live = endsAt.getTime() > Date.now();
    const active = async (id: string, role: StaffRole) => {
      const s = await m.findOneBy(Staff, { id });
      const ok = !!s && s.role === role && s.isActive;
      if (!ok)
        this.logger.warn(
          `birth access: ${id} is not an active ${role}, skipped`,
        );
      return ok;
    };

    const primary = await m.findOneBy(DoctorPatient, {
      patientId: r.babyPatientId,
      kind: 'primary',
      endsAt: IsNull(),
    });
    if (!primary && (await active(r.primaryDoctorId, 'doctor'))) {
      const row = await this.insertDoctorPatient(
        m,
        r.babyPatientId,
        r.primaryDoctorId,
        'primary',
        'newborn',
        actor,
        null,
      );
      await this.publishDoctorPatient(m, row, meta);
      await this.recordBirthAccess(m, meta, r, row.id, 'doctor_patient', {
        doctorId: row.doctorId,
        kind: 'primary',
      });
    }
    // an access that would already be over (saga retried very late) is not created
    if (!live) return;

    for (const doctorId of new Set(r.doctorIds)) {
      const has = await m.existsBy(DoctorPatient, {
        patientId: r.babyPatientId,
        doctorId,
        kind: 'delivery',
      });
      if (has || !(await active(doctorId, 'doctor'))) continue;
      const row = await this.insertDoctorPatient(
        m,
        r.babyPatientId,
        doctorId,
        'delivery',
        'delivery team',
        actor,
        endsAt,
      );
      await this.publishDoctorPatient(m, row, meta);
      await this.recordBirthAccess(m, meta, r, row.id, 'doctor_patient', {
        doctorId,
        kind: 'delivery',
      });
    }
    for (const nurseId of new Set(r.nurseIds)) {
      const has = await m.existsBy(NursePatient, {
        patientId: r.babyPatientId,
        nurseId,
        kind: 'delivery',
      });
      if (has || !(await active(nurseId, 'nurse'))) continue;
      const { identifiers } = await m.insert(NursePatient, {
        patientId: r.babyPatientId,
        nurseId,
        kind: 'delivery',
        endsAt,
        assignedBy: r.requestedBy,
      });
      const row = await m.findOneByOrFail(NursePatient, {
        id: identifiers[0].id as string,
      });
      await this.publishNursePatient(m, row, meta);
      await this.recordBirthAccess(m, meta, r, row.id, 'nurse_patient', {
        nurseId,
        kind: 'delivery',
      });
    }
  }

  private recordBirthAccess(
    m: EntityManager,
    meta: RequestMeta,
    r: BirthGrantAccessRequest,
    entityId: string,
    entityType: 'doctor_patient' | 'nurse_patient',
    metadata: Record<string, unknown>,
  ) {
    return this.audit.record(m, meta, {
      action: 'assignment_started',
      actorId: r.requestedBy,
      actorRole: null,
      entityType,
      entityId,
      patientId: r.babyPatientId,
      metadata: { ...metadata, via: 'birth' },
    });
  }

  // ---------- doctor ↔ nurse ----------

  async assignNurse(body: AssignNurseBody, actor: AuthUser, meta: RequestMeta) {
    try {
      return await this.dataSource.transaction(async (m) => {
        await this.requireActive(m, body.doctorId, 'doctor');
        await this.requireActive(m, body.nurseId, 'nurse');
        const { identifiers } = await m.insert(DoctorNurse, {
          doctorId: body.doctorId,
          nurseId: body.nurseId,
          assignedBy: actor.id,
        });
        // re-read: gets the DB-made values (id, startsAt = now()) mapped to entity properties
        const row = await m.findOneByOrFail(DoctorNurse, {
          id: identifiers[0].id as string,
        });
        await this.publishDoctorNurse(m, row, meta);
        await this.audit.record(m, meta, {
          action: 'assignment_started',
          actorId: actor.id,
          actorRole: actor.role,
          entityType: 'doctor_nurse',
          entityId: row.id,
          metadata: { doctorId: row.doctorId, nurseId: row.nurseId },
        });
        return row;
      });
    } catch (error) {
      if (uniqueViolation(error) === 'UQ_doctor_nurse_active') {
        throw new ConflictException({
          error: 'nurse_already_assigned_to_doctor',
        });
      }
      throw error;
    }
  }

  async endDoctorNurse(id: string, actor: AuthUser, meta: RequestMeta) {
    return this.dataSource.transaction(async (m) => {
      await this.requireActiveRow(m, DoctorNurse, id);
      const row = await this.endRow(m, DoctorNurse, id);
      await this.publishDoctorNurse(m, row, meta);
      await this.audit.record(m, meta, {
        action: 'assignment_ended',
        actorId: actor.id,
        actorRole: actor.role,
        entityType: 'doctor_nurse',
        entityId: row.id,
      });
      return row;
    });
  }

  listDoctorNurse(q: ListDoctorNurseQuery) {
    const base: FindOptionsWhere<DoctorNurse> = {};
    if (q.doctorId) base.doctorId = q.doctorId;
    if (q.nurseId) base.nurseId = q.nurseId;
    const where = q.includeEnded
      ? base
      : activeWhere<DoctorNurse>().map((w) => ({ ...base, ...w }));
    return this.dataSource
      .getRepository(DoctorNurse)
      .find({ where, order: { startsAt: 'DESC' }, take: LIST_LIMIT });
  }

  // ---------- "mine" ----------

  /**
   * Patient ids the caller may see right now (ids only, names come from the patients service).
   * Doctor: their active assignments. Nurse: the active patients of their active doctors,
   * plus her own delivery-team access (newborns, first hour).
   */
  async mine(user: AuthUser) {
    if (user.role === 'doctor') {
      const rows = await this.dataSource.getRepository(DoctorPatient).find({
        where: activeWhere<DoctorPatient>().map((w) => ({
          ...w,
          doctorId: user.id,
        })),
        order: { startsAt: 'DESC' },
      });
      return {
        patients: rows.map((r) => ({
          patientId: r.patientId,
          kind: r.kind,
          endsAt: r.endsAt,
        })),
      };
    }
    // nurse (the controller only lets doctors and nurses in)
    const rows = (await this.dataSource.query(
      `SELECT DISTINCT dp.patient_id AS "patientId", dp.doctor_id AS "doctorId", NULL::timestamptz AS "endsAt"
         FROM doctor_nurse dn
         JOIN doctor_patient dp ON dp.doctor_id = dn.doctor_id
        WHERE dn.nurse_id = $1
          AND (dn.ends_at IS NULL OR dn.ends_at > now())
          AND (dp.ends_at IS NULL OR dp.ends_at > now())
       UNION ALL
       SELECT np.patient_id, NULL, np.ends_at
         FROM nurse_patient np
        WHERE np.nurse_id = $1 AND np.starts_at <= now() AND np.ends_at > now()`,
      [user.id],
    )) as { patientId: string; doctorId: string | null; endsAt: Date | null }[];
    return { patients: rows };
  }

  // ---------- helpers ----------

  private async requireKnownPatient(m: EntityManager, patientId: string) {
    if (!(await m.existsBy(KnownPatient, { patientId }))) {
      throw new BadRequestException({
        error: 'unknown_patient',
        hint: 'patient not found; if just registered, retry in a few seconds',
      });
    }
  }

  /** The staff member exists, is active and has the expected role (else 400, not 404: it's input). */
  private async requireActive(
    m: EntityManager,
    staffId: string,
    role: StaffRole,
  ) {
    const staff = await m.findOneBy(Staff, { id: staffId });
    if (!staff || staff.role !== role || !staff.isActive) {
      throw new BadRequestException({
        error: `not_an_active_${role}`,
        staffId,
      });
    }
  }

  /** Locks the row; 404 if missing, 409 if it already ended. */
  private async requireActiveRow(
    m: EntityManager,
    entity: typeof DoctorPatient | typeof DoctorNurse,
    id: string,
  ) {
    const row = await m.findOne(entity, {
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
    if (!row) throw new NotFoundException({ error: 'assignment_not_found' });
    if (row.endsAt && row.endsAt <= new Date())
      throw new ConflictException({ error: 'assignment_already_ended' });
  }

  /** Sets endsAt to the database's now() and returns the updated row. */
  private async endRow<E extends typeof DoctorPatient | typeof DoctorNurse>(
    m: EntityManager,
    entity: E,
    id: string,
  ): Promise<InstanceType<E>> {
    await m
      .createQueryBuilder()
      .update(entity)
      .set({ endsAt: () => 'now()' })
      .where('id = :id', { id })
      .execute();
    return (await m.findOneByOrFail(entity, { id })) as InstanceType<E>;
  }

  private async insertDoctorPatient(
    m: EntityManager,
    patientId: string,
    doctorId: string,
    kind: AssignmentKind,
    reason: string | null,
    actor: AuthUser,
    endsAt: Date | null,
  ) {
    const { identifiers } = await m.insert(DoctorPatient, {
      patientId,
      doctorId,
      kind,
      reason,
      endsAt,
      assignedBy: actor.id,
    });
    return m.findOneByOrFail(DoctorPatient, {
      id: identifiers[0].id as string,
    });
  }

  private publishDoctorPatient(
    m: EntityManager,
    row: DoctorPatient,
    meta: RequestMeta,
  ) {
    const payload: DoctorPatientChanged = {
      assignmentId: row.id,
      patientId: row.patientId,
      doctorId: row.doctorId,
      kind: row.kind,
      startsAt: new Date(row.startsAt).toISOString(),
      endsAt: row.endsAt ? new Date(row.endsAt).toISOString() : null,
    };
    return this.outbox.add(m, {
      topic: ACCESS_TOPIC,
      key: row.id, // per assignment: keeps its order, and compaction keeps its latest state
      type: DOCTOR_PATIENT_CHANGED,
      payload: payload as unknown as Record<string, unknown>,
      requestId: meta.requestId,
    });
  }

  private publishNursePatient(
    m: EntityManager,
    row: NursePatient,
    meta: RequestMeta,
  ) {
    const payload: NursePatientChanged = {
      assignmentId: row.id,
      patientId: row.patientId,
      nurseId: row.nurseId,
      kind: row.kind,
      startsAt: new Date(row.startsAt).toISOString(),
      endsAt: new Date(row.endsAt).toISOString(),
    };
    return this.outbox.add(m, {
      topic: ACCESS_TOPIC,
      key: row.id,
      type: NURSE_PATIENT_CHANGED,
      payload: payload as unknown as Record<string, unknown>,
      requestId: meta.requestId,
    });
  }

  private publishDoctorNurse(
    m: EntityManager,
    row: DoctorNurse,
    meta: RequestMeta,
  ) {
    const payload: DoctorNurseChanged = {
      assignmentId: row.id,
      doctorId: row.doctorId,
      nurseId: row.nurseId,
      startsAt: new Date(row.startsAt).toISOString(),
      endsAt: row.endsAt ? new Date(row.endsAt).toISOString() : null,
    };
    return this.outbox.add(m, {
      topic: ACCESS_TOPIC,
      key: row.id,
      type: DOCTOR_NURSE_CHANGED,
      payload: payload as unknown as Record<string, unknown>,
      requestId: meta.requestId,
    });
  }
}
