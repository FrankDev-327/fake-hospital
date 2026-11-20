import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import { DataSource } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { AuditPublisher } from '@hospital/audit-client';
import type { RequestMeta } from '@hospital/audit-client';
import { FieldCrypto } from '@hospital/crypto';
import type { RecordKey } from '@hospital/crypto';
import { uuidv7 } from '@hospital/db';
import { Document } from '../database/entities/document.entity.js';
import {
  DocumentExtraction,
  InboundAttachment,
  InboundEmail,
} from '../database/entities/intake.entities.js';
import { StaffContact } from '../database/entities/notification.entities.js';

import { ServiceClient } from '../printing/service-client.js';
import { sniffType, Storage } from '../storage/storage.js';
import { intakeEmails } from '../metrics.js';

/** Actor id for things the system did on its own (automatic email matching). */
export const SYSTEM_ACTOR = '00000000-0000-0000-0000-000000000000';

const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/** What the SendGrid Inbound Parse webhook posts (multipart form), the parts we use. */
export interface SendGridFields {
  from?: string;
  to?: string;
  subject?: string;
  text?: string;
  headers?: string;
  SPF?: string;
  dkim?: string;
}
export interface UploadedFile {
  originalname: string;
  size: number;
  buffer: Buffer;
}

interface Decision {
  status: 'matched' | 'needs_review' | 'rejected';
  reason: string | null;
  patientId: string | null;
  doctorId: string | null;
}

export const EMAIL_FIELDS = {
  from: 'inbound_emails.from',
  subject: 'inbound_emails.subject',
  body: 'inbound_emails.body',
  fileName: 'inbound_attachments.file_name',
} as const;

/**
 * Email intake (SendGrid Inbound Parse webhook). The webhook is public, so:
 *   - a secret in the URL (compared in constant time), unknown secret = 404
 *   - the same email twice (SendGrid retries) is stored once (Message-ID hash)
 *   - attachments: max 10, 10 MB each, only real PDF/JPEG/PNG (magic bytes); others recorded
 *     as rejected and not stored
 *   - answer fast: OCR runs later in the worker
 *
 * Matching (nothing uncertain is guessed: it goes to reception review):
 *   patient: SPF pass + DKIM pass + exactly ONE patient with that email (asked to the patients
 *            service, the only one who can) + email_documents consent
 *   doctor:  docs+<inbox code>@ -> that doctor, only if they treat this patient; no code ->
 *            the patient's primary doctor
 */
@Injectable()
export class IntakeService {
  private readonly logger = new Logger(IntakeService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly storage: Storage,
    private readonly crypto: FieldCrypto,
    private readonly services: ServiceClient,
    private readonly audit: AuditPublisher,
  ) {}

  /** Constant-time check of the URL secret; anything wrong looks like a missing route. */
  verifySecret(secret: string) {
    const expected = Buffer.from(process.env.INTAKE_WEBHOOK_SECRET ?? '');
    const given = Buffer.from(secret);
    if (
      expected.length < 32 ||
      expected.length !== given.length ||
      !timingSafeEqual(expected, given)
    ) {
      throw new NotFoundException();
    }
  }

  async receive(
    fields: SendGridFields,
    files: UploadedFile[],
    meta: RequestMeta,
  ) {
    const messageIdHash = createHash('sha256')
      .update(this.messageId(fields))
      .digest();
    if (
      await this.dataSource
        .getRepository(InboundEmail)
        .existsBy({ messageIdHash })
    ) {
      intakeEmails.inc({ status: 'duplicate' });
      return { duplicate: true };
    }

    const id = uuidv7();
    const sender = this.address(fields.from ?? '');
    const toAddress = this.address(fields.to ?? '') || 'unknown';

    // which attachments are usable (checked by content, not by name or declared type)
    const checked = files.slice(0, MAX_ATTACHMENTS).map((f) => {
      const type = sniffType(f.buffer.subarray(0, 16));
      const reject =
        f.size > MAX_ATTACHMENT_BYTES
          ? 'too_large'
          : !type
            ? 'unsupported_type'
            : null;
      return { file: f, type, reject, id: uuidv7() };
    });
    const skipped = files.length - checked.length;
    const usable = checked.filter((c) => !c.reject);

    const decision: Decision = usable.length
      ? await this.decide(sender, toAddress, fields)
      : {
          status: 'rejected',
          reason: 'no_valid_attachments',
          patientId: null,
          doctorId: null,
        };

    // store usable files BEFORE the transaction: if S3 fails, SendGrid retries the whole email
    for (const c of usable) {
      await this.storage.put(`inbound/${id}/${c.id}`, c.file.buffer, c.type!);
    }

    const key = await this.crypto.newRecordKey();
    await this.dataSource.transaction(async (m) => {
      await m.insert(InboundEmail, {
        id,
        messageIdHash,
        dekEnc: key.dekEnc,
        fromEnc: this.seal(
          key,
          EMAIL_FIELDS.from,
          id,
          sender || (fields.from ?? ''),
        ),
        toAddress,
        subjectEnc: fields.subject
          ? this.seal(
              key,
              EMAIL_FIELDS.subject,
              id,
              fields.subject.slice(0, 500),
            )
          : null,
        bodyEnc: fields.text
          ? this.seal(key, EMAIL_FIELDS.body, id, fields.text.slice(0, 20_000))
          : null,
        spf: fields.SPF?.slice(0, 50) ?? null,
        dkim: fields.dkim?.slice(0, 500) ?? null,
        status: decision.status,
        reason:
          decision.reason ??
          (skipped ? `ignored_${skipped}_attachments_over_limit` : null),
        patientId: decision.patientId,
        doctorId: decision.doctorId,
      });
      for (const c of checked) {
        await m.insert(InboundAttachment, {
          id: c.id,
          inboundEmailId: id,
          fileNameEnc: this.seal(
            key,
            EMAIL_FIELDS.fileName,
            c.id,
            c.file.originalname.slice(0, 200),
          ),
          contentType: c.type,
          sizeBytes: String(c.file.size),
          accepted: !c.reject,
          rejectReason: c.reject,
          s3Key: c.reject ? null : `inbound/${id}/${c.id}`,
          sha256: c.reject
            ? null
            : createHash('sha256').update(c.file.buffer).digest('hex'),
        });
      }
      if (decision.status === 'matched')
        await this.link(m, id, decision.patientId!, null);
      await this.audit.record(m, meta, {
        action: 'email_received',
        entityType: 'inbound_email',
        entityId: id,
        patientId: decision.patientId,
        metadata: {
          status: decision.status,
          reason: decision.reason,
          attachments: usable.length,
        },
      });
    });
    this.logger.log(
      `inbound email ${id}: ${decision.status}${decision.reason ? ` (${decision.reason})` : ''}`,
    );
    intakeEmails.inc({ status: decision.status });
    return { id, status: decision.status };
  }

  /**
   * The email's usable attachments become the patient's documents, each with an OCR job.
   * Used on automatic match and when reception assigns a patient.
   */
  async link(
    m: EntityManager,
    emailId: string,
    patientId: string,
    resolvedBy: string | null,
  ) {
    const attachments = await m.findBy(InboundAttachment, {
      inboundEmailId: emailId,
      accepted: true,
    });
    for (const a of attachments) {
      if (a.documentId) continue;
      const documentId = uuidv7();
      await m.insert(Document, {
        id: documentId,
        patientId,
        kind: 'email_attachment',
        title: 'Document sent by email',
        contentType: a.contentType as Document['contentType'],
        sizeBytes: a.sizeBytes,
        s3Key: a.s3Key!,
        status: 'ready',
        sha256: a.sha256,
        sourceId: emailId,
        createdBy: resolvedBy ?? SYSTEM_ACTOR, // matched automatically: no staff member
      });
      await m.update(InboundAttachment, { id: a.id }, { documentId });
      await m.insert(DocumentExtraction, {
        id: uuidv7(),
        documentId,
        inboundEmailId: emailId,
        patientId,
      });
    }
  }

  private async decide(
    sender: string,
    toAddress: string,
    fields: SendGridFields,
  ): Promise<Decision> {
    const review = (
      reason: string,
      patientId: string | null = null,
    ): Decision => ({
      status: 'needs_review',
      reason,
      patientId,
      doctorId: null,
    });
    // email "From" is trivially forged: without both checks we don't trust it
    const spfPass = /^pass$/i.test((fields.SPF ?? '').trim());
    const dkimPass = /:\s*pass\b/i.test(fields.dkim ?? '');
    if (!sender) return review('no_sender_address');
    if (!spfPass || !dkimPass) return review('sender_not_verified');

    const match = await this.services.internalPost<{
      matches: number;
      patientId?: string;
      emailDocumentsConsent?: boolean;
    }>('patients', '/internal/patients/match-sender', { email: sender });
    if (match.matches === 0) return review('unknown_sender');
    if (match.matches > 1) return review('sender_matches_several_patients');
    if (!match.emailDocumentsConsent)
      return review('no_email_documents_consent', match.patientId!);

    const patientId = match.patientId!;
    const doctorId = await this.pickDoctor(toAddress, patientId);
    if (doctorId === 'not_treating')
      return review('addressed_doctor_not_treating', patientId);
    if (!doctorId) return review('no_primary_doctor', patientId);
    return { status: 'matched', reason: null, patientId, doctorId };
  }

  /** docs+<code>@ -> that doctor if treating; otherwise the patient's primary doctor. */
  private async pickDoctor(
    toAddress: string,
    patientId: string,
  ): Promise<string | null | 'not_treating'> {
    const code = /^docs\+([a-z0-9]{4,20})@/i
      .exec(toAddress)?.[1]
      ?.toLowerCase();
    if (code) {
      const doctor = await this.dataSource
        .getRepository(StaffContact)
        .findOneBy({ inboxCode: code, isActive: true });
      if (!doctor) return 'not_treating';
      const [treating] = (await this.dataSource.query(
        `SELECT 1 FROM access_doctor_patient
          WHERE doctor_id = $1 AND patient_id = $2
            AND starts_at <= now() AND (ends_at IS NULL OR ends_at > now())`,
        [doctor.staffId, patientId],
      )) as unknown[];
      return treating ? doctor.staffId : 'not_treating';
    }
    const [primary] = (await this.dataSource.query(
      `SELECT doctor_id FROM access_doctor_patient
        WHERE patient_id = $1 AND kind = 'primary' AND starts_at <= now() AND ends_at IS NULL`,
      [patientId],
    )) as { doctor_id: string }[];
    return primary?.doctor_id ?? null;
  }

  /** Message-ID header, or a hash of the content when it's missing. */
  private messageId(fields: SendGridFields): string {
    const header = /^message-id:\s*(.+)$/im
      .exec(fields.headers ?? '')?.[1]
      ?.trim();
    return (
      header ??
      `no-id:${fields.from}|${fields.to}|${fields.subject}|${fields.text?.slice(0, 2000)}`
    );
  }

  /** "Ana Kovač <ana@example.com>" -> ana@example.com (lowercase). */
  private address(raw: string): string {
    const inBrackets = /<([^>]+)>/.exec(raw)?.[1] ?? raw;
    const email = inBrackets.trim().toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '';
  }

  private seal(key: RecordKey, field: string, rowId: string, value: string) {
    return this.crypto.encrypt(key, `${field}:${rowId}`, value);
  }
}
