import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, IsNull } from 'typeorm';
import { AuditPublisher } from '@hospital/audit-client';
import type { RequestMeta } from '@hospital/audit-client';
import type { AuthUser } from '@hospital/contracts';
import { foreignKeyViolation, uniqueViolation } from '@hospital/db';
import { Consent } from '../database/entities/consent.entity.js';
import type { ConsentType } from '../database/entities/consent.entity.js';

@Injectable()
export class ConsentsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly audit: AuditPublisher,
  ) {}

  /** History included: revoked consents stay visible with their revokedAt. */
  list(patientId: string) {
    return this.dataSource
      .getRepository(Consent)
      .find({ where: { patientId }, order: { grantedAt: 'DESC' }, take: 100 });
  }

  async grant(
    patientId: string,
    type: ConsentType,
    documentId: string | null,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    try {
      return await this.dataSource.transaction(async (m) => {
        const { identifiers } = await m.insert(Consent, {
          patientId,
          type,
          documentId,
          recordedBy: actor.id,
        });
        const consent = await m.findOneByOrFail(Consent, {
          id: identifiers[0].id as string,
        });
        await this.audit.record(m, meta, {
          action: 'consent_granted',
          actorId: actor.id,
          actorRole: actor.role,
          entityType: 'consent',
          entityId: consent.id,
          patientId,
          metadata: { type },
        });
        return consent;
      });
    } catch (error) {
      if (uniqueViolation(error) === 'UQ_consents_active') {
        throw new ConflictException({ error: 'consent_already_active' });
      }
      if (foreignKeyViolation(error))
        throw new NotFoundException({ error: 'patient_not_found' });
      throw error;
    }
  }

  async revoke(
    patientId: string,
    consentId: string,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.dataSource.transaction(async (m) => {
      const consent = await m.findOne(Consent, {
        where: { id: consentId, patientId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!consent) throw new NotFoundException({ error: 'consent_not_found' });
      if (consent.revokedAt)
        throw new ConflictException({ error: 'consent_already_revoked' });
      await m
        .createQueryBuilder()
        .update(Consent)
        .set({ revokedAt: () => 'now()' })
        .where({ id: consentId, revokedAt: IsNull() })
        .execute();
      await this.audit.record(m, meta, {
        action: 'consent_revoked',
        actorId: actor.id,
        actorRole: actor.role,
        entityType: 'consent',
        entityId: consentId,
        patientId,
        metadata: { type: consent.type },
      });
      return m.findOneByOrFail(Consent, { id: consentId });
    });
  }
}
