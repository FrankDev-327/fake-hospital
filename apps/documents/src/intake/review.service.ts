import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Request } from 'express';
import { DataSource } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { z } from 'zod';
import { AuditPublisher } from '@hospital/audit-client';
import type { RequestMeta } from '@hospital/audit-client';
import type { AuthUser } from '@hospital/contracts';
import { FieldCrypto } from '@hospital/crypto';
import {
  DocumentExtraction,
  ExtractionFinding,
  InboundAttachment,
  InboundEmail,
} from '../database/entities/intake.entities.js';
import { ServiceClient } from '../printing/service-client.js';
import { Storage } from '../storage/storage.js';
import { EMAIL_FIELDS, IntakeService } from './intake.service.js';
import { EXTRACTION_FIELDS } from './ocr.worker.js';

const reason = z.string().trim().min(3).max(200);
export const AssignEmailBody = z.object({ patientId: z.uuid() });
export type AssignEmailBody = z.infer<typeof AssignEmailBody>;
export const RejectBody = z.object({ reason });
export type RejectBody = z.infer<typeof RejectBody>;
export const AcceptFindingBody = z.object({
  /** When the sample was taken, read from the report by the doctor (OCR doesn't guess dates). */
  takenAt: z.coerce.date(),
  /** Corrected value, if OCR read it wrong. */
  value: z.number().optional(),
});
export type AcceptFindingBody = z.infer<typeof AcceptFindingBody>;

@Injectable()
export class ReviewService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly crypto: FieldCrypto,
    private readonly intake: IntakeService,
    private readonly storage: Storage,
    private readonly services: ServiceClient,
    private readonly audit: AuditPublisher,
  ) {}

  // ---------- reception: emails that need a human ----------

  /** Oldest first. Sender address shown (reception needs it to recognise the patient). */
  async reviewQueue() {
    const emails = await this.dataSource.getRepository(InboundEmail).find({
      where: { status: 'needs_review' },
      order: { receivedAt: 'ASC' },
      take: 100,
    });
    return {
      items: await Promise.all(
        emails.map(async (e) => {
          const key = await this.crypto.recordKey(e.dekEnc);
          const attachments = await this.dataSource
            .getRepository(InboundAttachment)
            .countBy({ inboundEmailId: e.id, accepted: true });
          return {
            id: e.id,
            from: this.crypto.decrypt(
              key,
              `${EMAIL_FIELDS.from}:${e.id}`,
              e.fromEnc,
            ),
            to: e.toAddress,
            reason: e.reason,
            suggestedPatientId: e.patientId,
            attachments,
            receivedAt: e.receivedAt,
          };
        }),
      ),
    };
  }

  /**
   * Reception decides whose email it is. The patient must have an active care team (a row in
   * the access copy): that proves the id exists and that a doctor will review the findings.
   */
  async assign(
    emailId: string,
    input: AssignEmailBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.dataSource.transaction(async (m) => {
      const e = await this.lockForReview(m, emailId);
      const [primary] = (await m.query(
        `SELECT doctor_id FROM access_doctor_patient
          WHERE patient_id = $1 AND starts_at <= now() AND (ends_at IS NULL OR ends_at > now())
          ORDER BY (kind = 'primary') DESC LIMIT 1`,
        [input.patientId],
      )) as { doctor_id: string }[];
      if (!primary)
        throw new BadRequestException({
          error: 'patient_has_no_care_team',
          hint: 'check the patient id',
        });
      await m
        .createQueryBuilder()
        .update(InboundEmail)
        .set({
          status: 'matched',
          patientId: input.patientId,
          doctorId: primary.doctor_id,
          resolvedBy: actor.id,
          resolvedAt: () => 'now()',
        })
        .where({ id: e.id })
        .execute();
      await this.intake.link(m, e.id, input.patientId, actor.id);
      await this.record(
        m,
        meta,
        actor,
        'email_assigned',
        'inbound_email',
        e.id,
        input.patientId,
      );
      return { id: e.id, status: 'matched', patientId: input.patientId };
    });
  }

  /** Not a patient document (spam, wrong address): files deleted, the record stays. */
  async rejectEmail(
    emailId: string,
    input: RejectBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    const keys = await this.dataSource.transaction(async (m) => {
      const e = await this.lockForReview(m, emailId);
      await m
        .createQueryBuilder()
        .update(InboundEmail)
        .set({
          status: 'rejected',
          reason: input.reason,
          resolvedBy: actor.id,
          resolvedAt: () => 'now()',
        })
        .where({ id: e.id })
        .execute();
      await this.record(
        m,
        meta,
        actor,
        'email_rejected',
        'inbound_email',
        e.id,
        null,
      );
      return (
        await m.findBy(InboundAttachment, {
          inboundEmailId: e.id,
          accepted: true,
        })
      ).map((a) => a.s3Key!);
    });
    for (const key of keys) await this.storage.delete(key);
    return { id: emailId, status: 'rejected' };
  }

  // ---------- doctor: findings ----------

  async findings(
    patientId: string,
    status: 'pending_review' | 'accepted' | 'rejected',
  ) {
    const rows = await this.dataSource.getRepository(ExtractionFinding).find({
      where: { patientId, status },
      relations: { extraction: { inboundEmail: true } },
      order: { createdAt: 'DESC' },
      take: 200,
    });
    return {
      items: await Promise.all(
        rows.map(async (f) => {
          const key = await this.crypto.recordKey(
            f.extraction.inboundEmail.dekEnc,
          );
          return {
            id: f.id,
            documentId: f.extraction.documentId,
            testCode: f.testCode,
            value: Number(
              this.crypto.decrypt(
                key,
                `${EXTRACTION_FIELDS.value}:${f.id}`,
                f.valueEnc,
              ),
            ),
            unitSeen: f.unitSeen,
            sourceLine: this.crypto.decrypt(
              key,
              `${EXTRACTION_FIELDS.line}:${f.id}`,
              f.sourceLineEnc,
            ),
            status: f.status,
            labResultId: f.labResultId,
            rejectReason: f.rejectReason,
            createdAt: f.createdAt,
          };
        }),
      ),
    };
  }

  /** The full OCR text of a document, to check a finding in context. */
  async extractionText(patientId: string, documentId: string) {
    const x = await this.dataSource.getRepository(DocumentExtraction).findOne({
      where: { documentId, patientId },
      relations: { inboundEmail: true },
    });
    if (!x) throw new NotFoundException({ error: 'extraction_not_found' });
    const key = await this.crypto.recordKey(x.inboundEmail.dekEnc);
    return {
      documentId,
      status: x.status,
      method: x.method,
      attempts: x.attempts,
      error: x.status === 'failed' ? x.error : null,
      text: x.textEnc
        ? this.crypto.decrypt(
            key,
            `${EXTRACTION_FIELDS.text}:${x.id}`,
            x.textEnc,
          )
        : null,
    };
  }

  /**
   * The doctor accepts a value: it becomes an EXTERNAL lab result in clinical, written as this
   * doctor (their token is forwarded: clinical checks access and audits). Only then the finding
   * is marked accepted; a failed clinical call leaves it pending.
   */
  async accept(
    patientId: string,
    findingId: string,
    input: AcceptFindingBody,
    req: Request,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    const finding = await this.dataSource
      .getRepository(ExtractionFinding)
      .findOne({
        where: { id: findingId, patientId },
        relations: { extraction: { inboundEmail: true } },
      });
    if (!finding) throw new NotFoundException({ error: 'finding_not_found' });
    if (finding.status !== 'pending_review')
      throw new ConflictException({
        error: 'finding_already_reviewed',
        status: finding.status,
      });
    const key = await this.crypto.recordKey(
      finding.extraction.inboundEmail.dekEnc,
    );
    const ocrValue = Number(
      this.crypto.decrypt(
        key,
        `${EXTRACTION_FIELDS.value}:${finding.id}`,
        finding.valueEnc,
      ),
    );

    const result = await this.services.post<{
      id: string;
      flag: string | null;
    }>(
      'clinical',
      `/patients/${patientId}/lab-results/external`,
      {
        testCode: finding.testCode,
        value: input.value ?? ocrValue,
        takenAt: input.takenAt.toISOString(),
        sourceDocumentId: finding.extraction.documentId,
      },
      req,
    );
    return this.dataSource.transaction(async (m) => {
      const updated = await m
        .createQueryBuilder()
        .update(ExtractionFinding)
        .set({
          status: 'accepted',
          reviewedBy: actor.id,
          reviewedAt: () => 'now()',
          labResultId: result.id,
        })
        .where({ id: findingId, status: 'pending_review' })
        .execute();
      if (!updated.affected)
        throw new ConflictException({ error: 'finding_already_reviewed' });
      await this.record(
        m,
        meta,
        actor,
        'finding_accepted',
        'extraction_finding',
        findingId,
        patientId,
        {
          labResultId: result.id,
          corrected: input.value !== undefined && input.value !== ocrValue,
        },
      );
      return { id: findingId, status: 'accepted', labResult: result };
    });
  }

  async reject(
    patientId: string,
    findingId: string,
    input: RejectBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.dataSource.transaction(async (m) => {
      const updated = await m
        .createQueryBuilder()
        .update(ExtractionFinding)
        .set({
          status: 'rejected',
          reviewedBy: actor.id,
          reviewedAt: () => 'now()',
          rejectReason: input.reason,
        })
        .where({ id: findingId, patientId, status: 'pending_review' })
        .execute();
      if (!updated.affected)
        throw new NotFoundException({ error: 'pending_finding_not_found' });
      await this.record(
        m,
        meta,
        actor,
        'finding_rejected',
        'extraction_finding',
        findingId,
        patientId,
      );
      return { id: findingId, status: 'rejected' };
    });
  }

  private async lockForReview(m: EntityManager, emailId: string) {
    const e = await m.findOne(InboundEmail, {
      where: { id: emailId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!e) throw new NotFoundException({ error: 'email_not_found' });
    if (e.status !== 'needs_review')
      throw new ConflictException({
        error: 'email_not_in_review',
        status: e.status,
      });
    return e;
  }

  private record(
    m: EntityManager,
    meta: RequestMeta,
    actor: AuthUser,
    action: string,
    entityType: string,
    entityId: string,
    patientId: string | null,
    metadata: Record<string, unknown> | null = null,
  ) {
    return this.audit.record(m, meta, {
      action,
      actorId: actor.id,
      actorRole: actor.role,
      entityType,
      entityId,
      patientId,
      metadata,
    });
  }
}
