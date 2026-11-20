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
import { ALLERGIES_TOPIC, ALLERGY_CHANGED } from '@hospital/contracts';
import type { AllergyChanged, AuthUser } from '@hospital/contracts';
import { uuidv7 } from '@hospital/db';
import { OutboxService } from '@hospital/events';
import type { RecordKey } from '@hospital/crypto';
import { ChartKeys, FIELDS } from '../common/chart-keys.js';
import {
  Allergy,
  ALLERGY_SEVERITIES,
  ALLERGY_STATUSES,
} from '../database/entities/allergy.entity.js';

// ATC level 1 to 5: J, J01, J01C, J01CA, J01CA04 (penicillin allergy = J01C)
const atcCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(
    /^[A-Z][0-9]{2}([A-Z]([A-Z]([0-9]{2})?)?)?$/,
    'ATC code like J01C or J01CA04',
  );

export const AddAllergyBody = z.object({
  substance: z.string().trim().min(2).max(200),
  atcCode: atcCode.nullable().default(null),
  reaction: z.string().trim().min(2).max(500).nullable().default(null),
  severity: z.enum(ALLERGY_SEVERITIES),
});
export type AddAllergyBody = z.infer<typeof AddAllergyBody>;

export const UpdateAllergyBody = z
  .object({
    version: z.number().int().min(1),
    atcCode: atcCode.nullable().optional(),
    reaction: z.string().trim().min(2).max(500).nullable().optional(),
    severity: z.enum(ALLERGY_SEVERITIES).optional(),
    status: z.enum(ALLERGY_STATUSES).optional(),
  })
  .refine((b) => Object.keys(b).length > 1, 'nothing to update');
export type UpdateAllergyBody = z.infer<typeof UpdateAllergyBody>;

/**
 * Allergies. Doctors and nurses record them (nurses often take the history at admission).
 * Every change publishes allergy.changed with the full state, in the same transaction, for
 * the medication service's prescribing check. Wrong entries become entered_in_error (final).
 */
@Injectable()
export class AllergiesService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly keys: ChartKeys,
    private readonly outbox: OutboxService,
    private readonly audit: AuditPublisher,
  ) {}

  async add(
    patientId: string,
    input: AddAllergyBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.dataSource.transaction(async (m) => {
      const key = await this.keys.forWrite(m, patientId);
      const id = uuidv7();
      await m.insert(Allergy, {
        id,
        patientId,
        substanceEnc: this.keys.seal(
          key,
          FIELDS.allergySubstance,
          id,
          input.substance,
        ),
        atcCode: input.atcCode,
        reactionEnc: this.keys.sealOptional(
          key,
          FIELDS.allergyReaction,
          id,
          input.reaction,
        ),
        severity: input.severity,
        recordedBy: actor.id,
      });
      const allergy = await m.findOneByOrFail(Allergy, { id });
      await this.publish(m, allergy);
      await this.record(m, meta, actor, 'create', allergy, {
        severity: allergy.severity,
      });
      return this.toView(allergy, key);
    });
  }

  async update(
    patientId: string,
    allergyId: string,
    input: UpdateAllergyBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.dataSource.transaction(async (m) => {
      const allergy = await m.findOne(Allergy, {
        where: { id: allergyId, patientId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!allergy) throw new NotFoundException({ error: 'allergy_not_found' });
      if (allergy.version !== input.version) {
        throw new ConflictException({
          error: 'stale_version',
          currentVersion: allergy.version,
        });
      }
      if (allergy.status === 'entered_in_error') {
        throw new ConflictException({ error: 'allergy_entered_in_error' });
      }
      const key = await this.keys.forWrite(m, patientId);
      if (input.atcCode !== undefined) allergy.atcCode = input.atcCode;
      if (input.reaction !== undefined) {
        allergy.reactionEnc = this.keys.sealOptional(
          key,
          FIELDS.allergyReaction,
          allergy.id,
          input.reaction,
        );
      }
      if (input.severity !== undefined) allergy.severity = input.severity;
      if (input.status !== undefined) allergy.status = input.status;
      const saved = await m.save(allergy); // bumps version
      await this.publish(m, saved);
      const { version: _version, ...changed } = input;
      await this.record(m, meta, actor, 'update', saved, {
        fields: Object.keys(changed),
      });
      return this.toView(saved, key);
    });
  }

  /** Active first, then the rest (history stays visible). */
  async list(patientId: string) {
    const rows = await this.dataSource
      .getRepository(Allergy)
      .createQueryBuilder('a')
      .where('a.patient_id = :patientId', { patientId })
      .orderBy(`(a.status = 'active')`, 'DESC')
      .addOrderBy('a.recorded_at', 'DESC')
      .getMany();
    const key = rows.length ? await this.keys.forRead(patientId) : null;
    return { items: rows.map((a) => this.toView(a, key)) };
  }

  private publish(m: EntityManager, a: Allergy) {
    const payload: AllergyChanged = {
      allergyId: a.id,
      patientId: a.patientId,
      atcCode: a.atcCode,
      severity: a.severity,
      status: a.status,
      version: a.version,
    };
    return this.outbox.add(m, {
      topic: ALLERGIES_TOPIC,
      key: a.id, // per allergy: in order, and compaction keeps the latest state
      type: ALLERGY_CHANGED,
      payload: payload as unknown as Record<string, unknown>,
    });
  }

  private record(
    m: EntityManager,
    meta: RequestMeta,
    actor: AuthUser,
    action: string,
    a: Allergy,
    metadata: Record<string, unknown>,
  ) {
    return this.audit.record(m, meta, {
      action,
      actorId: actor.id,
      actorRole: actor.role,
      entityType: 'allergy',
      entityId: a.id,
      patientId: a.patientId,
      metadata,
    });
  }

  private toView(a: Allergy, key: RecordKey | null) {
    return {
      id: a.id,
      substance: this.keys.openOptional(
        key,
        FIELDS.allergySubstance,
        a.id,
        a.substanceEnc,
      ),
      atcCode: a.atcCode,
      reaction: this.keys.openOptional(
        key,
        FIELDS.allergyReaction,
        a.id,
        a.reactionEnc,
      ),
      severity: a.severity,
      status: a.status,
      recordedBy: a.recordedBy,
      recordedAt: a.recordedAt,
      updatedAt: a.updatedAt,
      version: a.version,
    };
  }
}
