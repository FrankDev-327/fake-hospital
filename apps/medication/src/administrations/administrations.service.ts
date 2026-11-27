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
import { DOSE_RECORDED, DOSE_STATS_TOPIC } from '@hospital/contracts';
import type { AuthUser, DoseRecorded } from '@hospital/contracts';
import { ChartKeys } from '@hospital/crypto';
import type { RecordKey } from '@hospital/crypto';
import { uniqueViolation, uuidv7 } from '@hospital/db';
import { OutboxService } from '@hospital/events';
import {
  MedicationAdministration,
  ADMINISTRATION_STATUSES,
} from '../database/entities/medication-administration.entity.js';
import { Medication } from '../database/entities/medication.entity.js';
import { Prescription } from '../database/entities/prescription.entity.js';
import { doses } from '../metrics.js';

const NOTE_FIELD = 'medication_administrations.note';

export const RecordDoseBody = z
  .object({
    /** Made by the device for this tap; the same key again = the same dose, never a second one. */
    idempotencyKey: z.uuid(),
    status: z.enum(ADMINISTRATION_STATUSES),
    doseAmount: z.number().positive().max(100_000).optional(),
    doseUnit: z.string().optional(),
    administeredAt: z.coerce.date().optional(),
    scheduledFor: z.coerce.date().nullable().default(null),
    note: z.string().trim().min(3).max(1000).nullable().default(null),
    /** The nurse confirms giving a dose earlier than the schedule allows (note required). */
    confirmEarlyDose: z.boolean().default(false),
  })
  .superRefine((b, ctx) => {
    if (b.status === 'given' && b.doseAmount === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['doseAmount'],
        message: 'required when given',
      });
    }
    if (b.status !== 'given' && !b.note) {
      ctx.addIssue({
        code: 'custom',
        path: ['note'],
        message: 'say why the dose was skipped or refused',
      });
    }
    const at = b.administeredAt?.getTime() ?? Date.now();
    if (at > Date.now() + 60_000)
      ctx.addIssue({
        code: 'custom',
        path: ['administeredAt'],
        message: 'is in the future',
      });
    if (at < Date.now() - 24 * 3600_000) {
      ctx.addIssue({
        code: 'custom',
        path: ['administeredAt'],
        message: 'more than 24 hours ago',
      });
    }
  });
export type RecordDoseBody = z.infer<typeof RecordDoseBody>;

/**
 * Recording a dose (digital MAR). Rules, all inside one transaction that locks the prescription
 * (two nurses recording the same drug at once are serialized, so the "too soon" check holds):
 *   - same idempotencyKey again: the first record is returned, nothing new is written
 *   - the prescription must be active and running at that time
 *   - given: unit must match the order; a different amount needs a note
 *   - given too soon (less than half the interval since the last given dose): 409 unless
 *     confirmEarlyDose + note. As-needed drugs have no interval, so no check
 * The table is append-only; corrections come later as correction rows.
 */
@Injectable()
export class AdministrationsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly keys: ChartKeys,
    private readonly audit: AuditPublisher,
    private readonly outbox: OutboxService,
  ) {}

  async record(
    patientId: string,
    prescriptionId: string,
    input: RecordDoseBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    const replay = await this.findReplay(
      patientId,
      prescriptionId,
      input.idempotencyKey,
    );
    if (replay) return replay;

    try {
      return await this.dataSource.transaction(async (m) => {
        const p = await m.findOne(Prescription, {
          where: { id: prescriptionId, patientId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!p)
          throw new NotFoundException({ error: 'prescription_not_found' });
        const at = input.administeredAt ?? new Date();
        if (
          p.status !== 'active' ||
          at < p.startsAt ||
          (p.endsAt && at > p.endsAt)
        ) {
          throw new ConflictException({
            error: 'prescription_not_running',
            status: p.status,
            startsAt: p.startsAt,
            endsAt: p.endsAt,
          });
        }
        if (input.status === 'given')
          await this.checkGivenDose(m, p, input, at);

        const key = await this.keys.forWrite(m, patientId);
        const id = uuidv7();
        await m.insert(MedicationAdministration, {
          id,
          prescriptionId,
          patientId,
          administeredBy: actor.id,
          status: input.status,
          doseAmount:
            input.status === 'given' ? String(input.doseAmount) : null,
          doseUnit:
            input.status === 'given' ? (input.doseUnit ?? p.doseUnit) : null,
          scheduledFor: input.scheduledFor,
          administeredAt: at,
          noteEnc: this.keys.sealOptional(key, NOTE_FIELD, id, input.note),
          idempotencyKey: input.idempotencyKey,
        });
        doses.inc({ status: input.status });
        await this.publishDoseFact(m, id, p.medicationId, input.status, at);
        await this.audit.record(m, meta, {
          action: `dose_${input.status}`,
          actorId: actor.id,
          actorRole: actor.role,
          entityType: 'medication_administration',
          entityId: id,
          patientId,
          metadata: {
            prescriptionId,
            ...(input.confirmEarlyDose ? { early: true } : {}),
          },
        });
        return {
          replayed: false,
          administration: this.toView(
            await m.findOneByOrFail(MedicationAdministration, { id }),
            key,
          ),
        };
      });
    } catch (error) {
      // a double tap that raced past the first lookup: the unique key let only one in
      if (
        uniqueViolation(error) ===
        'UQ_medication_administrations_idempotency_key'
      ) {
        const first = await this.findReplay(
          patientId,
          prescriptionId,
          input.idempotencyKey,
        );
        if (first) return first;
      }
      throw error;
    }
  }

  /**
   * De-identified fact for reporting (doses per day, most given drugs): which catalog drug
   * and what happened, in the same transaction as the dose. No patient, amount, note or nurse.
   */
  private async publishDoseFact(
    m: EntityManager,
    administrationId: string,
    medicationId: string,
    status: DoseRecorded['status'],
    at: Date,
  ) {
    const drug = await m.findOneByOrFail(Medication, { id: medicationId });
    const fact: DoseRecorded = {
      administrationId,
      medicationId,
      medicationName: drug.name,
      atcCode: drug.atcCode,
      status,
      administeredAt: at.toISOString(),
    };
    await this.outbox.add(m, {
      topic: DOSE_STATS_TOPIC,
      key: administrationId,
      type: DOSE_RECORDED,
      payload: fact as unknown as Record<string, unknown>,
    });
  }

  async list(patientId: string, prescriptionId: string) {
    const exists = await this.dataSource
      .getRepository(Prescription)
      .existsBy({ id: prescriptionId, patientId });
    if (!exists)
      throw new NotFoundException({ error: 'prescription_not_found' });
    const rows = await this.dataSource
      .getRepository(MedicationAdministration)
      .find({
        where: { prescriptionId },
        order: { administeredAt: 'DESC' },
        take: 500,
      });
    const key = rows.length ? await this.keys.forRead(patientId) : null;
    return { items: rows.map((r) => this.toView(r, key)) };
  }

  private async checkGivenDose(
    m: EntityManager,
    p: Prescription,
    input: RecordDoseBody,
    at: Date,
  ) {
    const unit = input.doseUnit ?? p.doseUnit;
    if (unit !== p.doseUnit) {
      throw new ConflictException({
        error: 'dose_unit_mismatch',
        ordered: p.doseUnit,
        given: unit,
      });
    }
    if (Number(input.doseAmount) !== Number(p.doseAmount) && !input.note) {
      throw new ConflictException({
        error: 'dose_differs_from_order',
        ordered: p.doseAmount,
        given: input.doseAmount,
        hint: 'add a note explaining the different dose',
      });
    }
    if (p.intervalHours) {
      const [last] = (await m.query(
        `SELECT max(administered_at) AS at FROM medication_administrations
          WHERE prescription_id = $1 AND status = 'given' AND administered_at <= $2`,
        [p.id, at],
      )) as { at: Date | null }[];
      const minGapMs = (p.intervalHours * 3600_000) / 2;
      if (last?.at && at.getTime() - new Date(last.at).getTime() < minGapMs) {
        if (!input.confirmEarlyDose || !input.note) {
          doses.inc({ status: 'refused_too_soon' });
          throw new ConflictException({
            error: 'dose_too_soon',
            lastGivenAt: last.at,
            intervalHours: p.intervalHours,
            hint: 'confirmEarlyDose with a note to record it anyway',
          });
        }
      }
    }
  }

  /** Same key already recorded? Return it (only if it belongs to this prescription). */
  private async findReplay(
    patientId: string,
    prescriptionId: string,
    idempotencyKey: string,
  ) {
    const existing = await this.dataSource
      .getRepository(MedicationAdministration)
      .findOneBy({ idempotencyKey });
    if (!existing) return null;
    if (
      existing.prescriptionId !== prescriptionId ||
      existing.patientId !== patientId
    ) {
      throw new ConflictException({ error: 'idempotency_key_reused' });
    }
    return {
      replayed: true,
      administration: this.toView(existing, await this.keys.forRead(patientId)),
    };
  }

  private toView(a: MedicationAdministration, key: RecordKey | null) {
    return {
      id: a.id,
      prescriptionId: a.prescriptionId,
      administeredBy: a.administeredBy,
      status: a.status,
      doseAmount: a.doseAmount,
      doseUnit: a.doseUnit,
      scheduledFor: a.scheduledFor,
      administeredAt: a.administeredAt,
      note: this.keys.openOptional(key, NOTE_FIELD, a.id, a.noteEnc),
      createdAt: a.createdAt,
    };
  }
}
