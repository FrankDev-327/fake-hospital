import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { z } from 'zod';
import { AuditPublisher } from '@hospital/audit-client';
import type { RequestMeta } from '@hospital/audit-client';
import { DIAGNOSIS_RECORDED, DIAGNOSIS_STATS_TOPIC } from '@hospital/contracts';
import type { AuthUser, DiagnosisRecorded } from '@hospital/contracts';
import { OutboxService } from '@hospital/events';
import { foreignKeyViolation, uniqueViolation, uuidv7 } from '@hospital/db';
import type { RecordKey } from '@hospital/crypto';
import { ChartKeys, FIELDS } from '../common/chart-keys.js';
import {
  Diagnosis,
  DIAGNOSIS_RANKS,
  DIAGNOSIS_STATUSES,
} from '../database/entities/diagnosis.entity.js';
import { EncountersService } from '../encounters/encounters.service.js';

const icd10 = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][0-9]{2}(\.[0-9A-Z]{1,4})?$/, 'ICD-10 code like I10 or E11.9');
const note = z.string().trim().min(1).max(2000);

export const AddDiagnosisBody = z.object({
  icd10Code: icd10,
  rank: z.enum(DIAGNOSIS_RANKS),
  status: z.enum(['provisional', 'confirmed']).default('provisional'),
  note: note.nullable().default(null),
});
export type AddDiagnosisBody = z.infer<typeof AddDiagnosisBody>;

/** Any field left out is copied from the diagnosis being revised. */
export const ReviseDiagnosisBody = z.object({
  icd10Code: icd10.optional(),
  rank: z.enum(DIAGNOSIS_RANKS).optional(),
  status: z.enum(DIAGNOSIS_STATUSES),
  note: note.nullable().optional(),
});
export type ReviseDiagnosisBody = z.infer<typeof ReviseDiagnosisBody>;

@Injectable()
export class DiagnosesService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly keys: ChartKeys,
    private readonly encounters: EncountersService,
    private readonly audit: AuditPublisher,
    private readonly outbox: OutboxService,
  ) {}

  async add(
    patientId: string,
    encounterId: string,
    input: AddDiagnosisBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.withCodeCheck(() =>
      this.dataSource.transaction(async (m) => {
        await this.encounters.lockOpen(m, patientId, encounterId);
        return this.insert(
          m,
          patientId,
          encounterId,
          input.icd10Code,
          input.rank,
          input.status,
          input.note,
          null,
          actor,
          meta,
        );
      }),
    );
  }

  /**
   * A change is a new row replacing the old one (the table is append-only). Works on finished
   * encounters too: a diagnosis is often confirmed or resolved later.
   */
  async revise(
    patientId: string,
    diagnosisId: string,
    input: ReviseDiagnosisBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    try {
      return await this.withCodeCheck(() =>
        this.dataSource.transaction(async (m) => {
          const old = await m.findOneBy(Diagnosis, {
            id: diagnosisId,
            patientId,
          });
          if (!old)
            throw new NotFoundException({ error: 'diagnosis_not_found' });
          if (old.status === 'entered_in_error') {
            throw new ConflictException({
              error: 'diagnosis_entered_in_error',
            });
          }
          const key = await this.keys.forWrite(m, patientId);
          const oldNote = this.keys.openOptional(
            key,
            FIELDS.diagnosisNote,
            old.id,
            old.noteEnc,
          );
          return this.insert(
            m,
            patientId,
            old.encounterId,
            input.icd10Code ?? old.icd10Code,
            input.rank ?? old.rank,
            input.status,
            input.note === undefined ? oldNote : input.note,
            old.id,
            actor,
            meta,
          );
        }),
      );
    } catch (error) {
      // someone revised it at the same moment: the unique replaces_id lets only one win
      if (uniqueViolation(error) === 'UQ_diagnoses_replaces_id') {
        throw new ConflictException({
          error: 'diagnosis_already_revised',
          hint: 'reload and revise the latest',
        });
      }
      throw error;
    }
  }

  /**
   * Current diagnoses = rows nobody replaced, without entered_in_error.
   * history=true: every row, oldest first, to see how the picture changed.
   */
  async list(patientId: string, history: boolean) {
    const rows = history
      ? await this.dataSource.getRepository(Diagnosis).find({
          where: { patientId },
          relations: { icd10: true },
          order: { diagnosedAt: 'ASC' },
        })
      : await this.dataSource
          .getRepository(Diagnosis)
          .createQueryBuilder('d')
          .leftJoinAndSelect('d.icd10', 'code')
          .where('d.patient_id = :patientId', { patientId })
          .andWhere(`d.status <> 'entered_in_error'`)
          .andWhere(
            'NOT EXISTS (SELECT 1 FROM diagnoses r WHERE r.replaces_id = d.id)',
          )
          .orderBy('d.diagnosed_at', 'DESC')
          .getMany();
    const key = rows.length ? await this.keys.forRead(patientId) : null;
    return { items: rows.map((d) => this.toView(d, key)) };
  }

  private async insert(
    m: EntityManager,
    patientId: string,
    encounterId: string,
    icd10Code: string,
    rank: Diagnosis['rank'],
    status: Diagnosis['status'],
    noteText: string | null,
    replacesId: string | null,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    const key = await this.keys.forWrite(m, patientId);
    const id = uuidv7();
    await m.insert(Diagnosis, {
      id,
      encounterId,
      patientId,
      icd10Code,
      rank,
      status,
      noteEnc: this.keys.sealOptional(key, FIELDS.diagnosisNote, id, noteText),
      replacesId,
      diagnosedBy: actor.id,
    });
    // de-identified fact for hospital statistics: no patient, no encounter, no note
    const stat: DiagnosisRecorded = {
      diagnosisId: id,
      replacesId,
      icd10Code,
      rank,
      status,
      diagnosedAt: new Date().toISOString(),
    };
    await this.outbox.add(m, {
      topic: DIAGNOSIS_STATS_TOPIC,
      key: replacesId ?? id,
      type: DIAGNOSIS_RECORDED,
      payload: stat as unknown as Record<string, unknown>,
    });
    await this.audit.record(m, meta, {
      action: replacesId ? 'revise' : 'create',
      actorId: actor.id,
      actorRole: actor.role,
      entityType: 'diagnosis',
      entityId: id,
      patientId,
      metadata: { status, ...(replacesId ? { replaces: replacesId } : {}) },
    });
    return this.toView(
      await m.findOneOrFail(Diagnosis, {
        where: { id },
        relations: { icd10: true },
      }),
      key,
    );
  }

  /** An unknown ICD-10 code hits the FK: a clear 400 instead of a 500. */
  private async withCodeCheck<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (foreignKeyViolation(error))
        throw new BadRequestException({ error: 'unknown_icd10_code' });
      throw error;
    }
  }

  private toView(d: Diagnosis, key: RecordKey | null) {
    return {
      id: d.id,
      encounterId: d.encounterId,
      icd10Code: d.icd10Code,
      // the code's title, for screens and printed letters
      icd10Title: d.icd10?.title ?? null,
      rank: d.rank,
      status: d.status,
      note: this.keys.openOptional(key, FIELDS.diagnosisNote, d.id, d.noteEnc),
      replacesId: d.replacesId,
      diagnosedBy: d.diagnosedBy,
      diagnosedAt: d.diagnosedAt,
    };
  }
}
