import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, IsNull } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { z } from 'zod';
import { AuditPublisher } from '@hospital/audit-client';
import type { RequestMeta } from '@hospital/audit-client';
import {
  ADMISSION_CHANGED,
  ADMISSIONS_TOPIC,
  BED_CHANGED,
  BEDS_TOPIC,
  CLOSE_ENCOUNTER_REQUESTED,
  DISCHARGE_TOPIC,
} from '@hospital/contracts';
import type {
  AdmissionChanged,
  AuthUser,
  BedChanged,
  DischargeStepRequest,
} from '@hospital/contracts';
import { uniqueViolation } from '@hospital/db';
import { OutboxService } from '@hospital/events';
import {
  Admission,
  BedStay,
  DischargeStepRow,
  EncounterCopy,
} from '../database/entities/admission.entities.js';
import { Bed } from '../database/entities/ward.entities.js';

const reason = z.string().trim().min(3).max(200);
export const AdmitBody = z.object({ encounterId: z.uuid(), bedId: z.uuid() });
export type AdmitBody = z.infer<typeof AdmitBody>;
export const TransferBody = z.object({
  bedId: z.uuid(),
  reason: reason.nullable().default(null),
});
export type TransferBody = z.infer<typeof TransferBody>;

interface CurrentBed {
  ward_id: string;
  ward_code: string;
  ward_name: string;
  room_code: string;
  bed_code: string;
  bed_id: string;
}

@Injectable()
export class AdmissionsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly outbox: OutboxService,
    private readonly audit: AuditPublisher,
  ) {}

  /**
   * Admit into a bed. Needs an open INPATIENT visit (local copy of clinical's encounters).
   * Database rules do the hard part: a taken bed or a patient already admitted fails the
   * insert (partial unique indexes), even with two nurses clicking at the same moment.
   */
  async admit(
    patientId: string,
    input: AdmitBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    try {
      return await this.dataSource.transaction(async (m) => {
        const encounter = await m.findOneBy(EncounterCopy, {
          encounterId: input.encounterId,
          patientId,
        });
        if (
          !encounter ||
          encounter.status !== 'in_progress' ||
          encounter.type !== 'inpatient'
        ) {
          throw new ConflictException({
            error: 'needs_open_inpatient_visit',
            encounter: encounter
              ? { type: encounter.type, status: encounter.status }
              : null,
            hint: encounter
              ? undefined
              : 'if the visit was just started, retry in a few seconds',
          });
        }
        await this.requireActiveBed(m, input.bedId);
        const { identifiers } = await m.insert(Admission, {
          patientId,
          encounterId: input.encounterId,
          admittedBy: actor.id,
        });
        const admissionId = identifiers[0].id as string;
        await m.insert(BedStay, {
          admissionId,
          bedId: input.bedId,
          movedBy: actor.id,
        });
        await this.record(m, meta, actor, 'admit', admissionId, patientId, {
          bedId: input.bedId,
        });
        return this.publishAndView(m, admissionId);
      });
    } catch (error) {
      const c = uniqueViolation(error);
      if (c === 'UQ_bed_stays_bed_current')
        throw new ConflictException({ error: 'bed_occupied' });
      if (c === 'UQ_admissions_patient_open')
        throw new ConflictException({ error: 'patient_already_admitted' });
      if (c === 'UQ_admissions_encounter_id')
        throw new ConflictException({
          error: 'visit_already_has_an_admission',
        });
      throw error;
    }
  }

  /** Move to another bed: the old stay ends and the new one starts in the same transaction. */
  async transfer(
    patientId: string,
    admissionId: string,
    input: TransferBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    try {
      return await this.dataSource.transaction(async (m) => {
        const admission = await this.lockAdmission(m, patientId, admissionId);
        if (admission.status !== 'active')
          throw new ConflictException({
            error: 'admission_not_active',
            status: admission.status,
          });
        const current = await m.findOneBy(BedStay, {
          admissionId,
          endsAt: IsNull(),
        });
        if (current?.bedId === input.bedId)
          throw new ConflictException({ error: 'already_in_this_bed' });
        await this.requireActiveBed(m, input.bedId);
        if (current) {
          await m
            .createQueryBuilder()
            .update(BedStay)
            .set({ endsAt: () => 'now()' })
            .where({ id: current.id })
            .execute();
        }
        await m.insert(BedStay, {
          admissionId,
          bedId: input.bedId,
          movedBy: actor.id,
          reason: input.reason,
        });
        await this.record(m, meta, actor, 'transfer', admissionId, patientId, {
          from: current?.bedId,
          to: input.bedId,
        });
        return this.publishAndView(m, admissionId);
      });
    } catch (error) {
      if (uniqueViolation(error) === 'UQ_bed_stays_bed_current')
        throw new ConflictException({ error: 'bed_occupied' });
      throw error;
    }
  }

  /**
   * Starts the discharge saga: admission -> discharging, steps recorded, first command sent
   * (clinical: close the visit). The patient keeps the bed until every step is done; if a step
   * fails, the admission goes back to active with the reason (see DischargeSaga).
   */
  async requestDischarge(
    patientId: string,
    admissionId: string,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.dataSource.transaction(async (m) => {
      const admission = await this.lockAdmission(m, patientId, admissionId);
      if (admission.status !== 'active')
        throw new ConflictException({
          error: 'admission_not_active',
          status: admission.status,
        });
      const [labor] = (await m.query(
        `SELECT id FROM deliveries WHERE mother_admission_id = $1 AND status = 'in_labor'`,
        [admissionId],
      )) as { id: string }[];
      if (labor)
        throw new ConflictException({
          error: 'in_labor',
          deliveryId: labor.id,
          hint: 'register the birth or cancel the labor first',
        });
      await m
        .createQueryBuilder()
        .update(Admission)
        .set({
          status: 'discharging',
          dischargeRequestedBy: actor.id,
          dischargeRequestedAt: () => 'now()',
          dischargeFailure: null,
        })
        .where({ id: admissionId })
        .execute();
      // a previous failed attempt leaves rows: start clean
      await m.delete(DischargeStepRow, { admissionId });
      await m.insert(DischargeStepRow, [
        { admissionId, step: 'close_encounter', status: 'pending' },
        // not sent until clinical has closed the visit: its timeout clock starts then
        { admissionId, step: 'stop_medication', status: 'waiting' },
      ]);
      const command: DischargeStepRequest = {
        admissionId,
        patientId,
        encounterId: admission.encounterId,
        requestedBy: actor.id,
      };
      await this.outbox.add(m, {
        topic: DISCHARGE_TOPIC,
        key: admissionId,
        type: CLOSE_ENCOUNTER_REQUESTED,
        payload: command as unknown as Record<string, unknown>,
      });
      await this.record(
        m,
        meta,
        actor,
        'discharge_requested',
        admissionId,
        patientId,
      );
      return this.publishAndView(m, admissionId);
    });
  }

  async list(patientId: string) {
    const rows = await this.dataSource
      .getRepository(Admission)
      .find({ where: { patientId }, order: { admittedAt: 'DESC' }, take: 50 });
    return {
      items: await Promise.all(
        rows.map((a) => this.view(this.dataSource.manager, a)),
      ),
    };
  }

  async get(patientId: string, admissionId: string) {
    const a = await this.dataSource
      .getRepository(Admission)
      .findOneBy({ id: admissionId, patientId });
    if (!a) throw new NotFoundException({ error: 'admission_not_found' });
    return this.view(this.dataSource.manager, a);
  }

  /** admission.changed with the full state (used here and by the saga). Returns the view. */
  async publishAndView(m: EntityManager, admissionId: string) {
    const a = await m.findOneByOrFail(Admission, { id: admissionId });
    const bed = await this.currentBed(m, admissionId);
    const payload: AdmissionChanged = {
      admissionId: a.id,
      patientId: a.patientId,
      encounterId: a.encounterId,
      status: a.status,
      ward: bed
        ? { id: bed.ward_id, code: bed.ward_code, name: bed.ward_name }
        : null,
      roomCode: bed?.room_code ?? null,
      bedCode: bed?.bed_code ?? null,
      admittedAt: new Date(a.admittedAt).toISOString(),
      dischargedAt: a.dischargedAt
        ? new Date(a.dischargedAt).toISOString()
        : null,
      version: a.version,
    };
    await this.outbox.add(m, {
      topic: ADMISSIONS_TOPIC,
      key: a.id,
      type: ADMISSION_CHANGED,
      payload: payload as unknown as Record<string, unknown>,
    });
    await this.publishWardSignals(m, a.id);
    return this.view(m, a, bed);
  }

  /**
   * bed.changed for every ward this admission touched IN THIS TRANSACTION: the ward of its
   * current bed, and the ward of a stay that ended now (moved away, discharged). now() is the
   * transaction's start time, so "ends_at = now()" is exactly the stays ended by this change.
   * Open ward boards of those wards reload at once instead of waiting for their poll.
   */
  private async publishWardSignals(m: EntityManager, admissionId: string) {
    const wards = (await m.query(
      `SELECT DISTINCT r.ward_id
         FROM bed_stays s
         JOIN beds b ON b.id = s.bed_id
         JOIN rooms r ON r.id = b.room_id
        WHERE s.admission_id = $1 AND (s.ends_at IS NULL OR s.ends_at = now())`,
      [admissionId],
    )) as { ward_id: string }[];
    for (const { ward_id } of wards) {
      const signal: BedChanged = { wardId: ward_id };
      await this.outbox.add(m, {
        topic: BEDS_TOPIC,
        key: ward_id,
        type: BED_CHANGED,
        payload: signal as unknown as Record<string, unknown>,
      });
    }
  }

  private async view(m: EntityManager, a: Admission, bed?: CurrentBed | null) {
    const current = bed === undefined ? await this.currentBed(m, a.id) : bed;
    const steps = await m.findBy(DischargeStepRow, { admissionId: a.id });
    return {
      id: a.id,
      patientId: a.patientId,
      encounterId: a.encounterId,
      status: a.status,
      bed: current
        ? {
            bedId: current.bed_id,
            ward: {
              id: current.ward_id,
              code: current.ward_code,
              name: current.ward_name,
            },
            room: current.room_code,
            bed: current.bed_code,
          }
        : null,
      admittedBy: a.admittedBy,
      admittedAt: a.admittedAt,
      discharge: a.dischargeRequestedAt
        ? {
            requestedBy: a.dischargeRequestedBy,
            requestedAt: a.dischargeRequestedAt,
            failure: a.dischargeFailure,
            steps: steps.map((s) => ({
              step: s.step,
              status: s.status,
              detail: s.detail,
            })),
          }
        : null,
      dischargedAt: a.dischargedAt,
      version: a.version,
    };
  }

  private async currentBed(
    m: EntityManager,
    admissionId: string,
  ): Promise<CurrentBed | null> {
    const [row] = (await m.query(
      `SELECT w.id AS ward_id, w.code AS ward_code, w.name AS ward_name,
              r.code AS room_code, b.code AS bed_code, b.id AS bed_id
         FROM bed_stays s
         JOIN beds b ON b.id = s.bed_id
         JOIN rooms r ON r.id = b.room_id
         JOIN wards w ON w.id = r.ward_id
        WHERE s.admission_id = $1 AND s.ends_at IS NULL`,
      [admissionId],
    )) as CurrentBed[];
    return row ?? null;
  }

  private async lockAdmission(
    m: EntityManager,
    patientId: string,
    admissionId: string,
  ) {
    const a = await m.findOne(Admission, {
      where: { id: admissionId, patientId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!a) throw new NotFoundException({ error: 'admission_not_found' });
    return a;
  }

  private async requireActiveBed(m: EntityManager, bedId: string) {
    const bed = await m.findOneBy(Bed, { id: bedId });
    if (!bed) throw new BadRequestException({ error: 'bed_not_found' });
    if (!bed.isActive)
      throw new ConflictException({ error: 'bed_out_of_service' });
  }

  private record(
    m: EntityManager,
    meta: RequestMeta,
    actor: AuthUser,
    action: string,
    admissionId: string,
    patientId: string,
    metadata: Record<string, unknown> | null = null,
  ) {
    return this.audit.record(m, meta, {
      action,
      actorId: actor.id,
      actorRole: actor.role,
      entityType: 'admission',
      entityId: admissionId,
      patientId,
      metadata,
    });
  }
}
