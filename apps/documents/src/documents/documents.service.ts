import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DataSource } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { z } from 'zod';
import { AuditPublisher } from '@hospital/audit-client';
import type { RequestMeta } from '@hospital/audit-client';
import type { AuthUser } from '@hospital/contracts';
import { uuidv7 } from '@hospital/db';
import {
  Document,
  UPLOAD_TYPES,
} from '../database/entities/document.entity.js';
import type { DocumentKind } from '../database/entities/document.entity.js';
import { sniffType, Storage } from '../storage/storage.js';

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export const UploadUrlBody = z.object({
  fileName: z.string().trim().min(1).max(200),
  contentType: z.enum(UPLOAD_TYPES),
  sizeBytes: z.number().int().positive().max(MAX_UPLOAD_BYTES),
});
export type UploadUrlBody = z.infer<typeof UploadUrlBody>;

const EXTENSION: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

@Injectable()
export class DocumentsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly storage: Storage,
    private readonly audit: AuditPublisher,
  ) {}

  /**
   * Step 1 of an upload: the row is created as "pending" BEFORE the upload, then a signed PUT
   * url (5 min) for exactly this type and size. The bytes go browser -> S3, never through
   * the gateway or this service.
   */
  async uploadUrl(
    patientId: string,
    input: UploadUrlBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    const id = uuidv7();
    const s3Key = `patients/${patientId}/${id}`;
    await this.dataSource.transaction(async (m) => {
      await m.insert(Document, {
        id,
        patientId,
        kind: 'upload',
        title: input.fileName,
        contentType: input.contentType,
        sizeBytes: String(input.sizeBytes),
        s3Key,
        createdBy: actor.id,
      });
      await this.record(m, meta, actor, 'upload_started', id, patientId);
    });
    return {
      documentId: id,
      upload: await this.storage.uploadUrl(
        s3Key,
        input.contentType,
        input.sizeBytes,
      ),
    };
  }

  /**
   * Step 2: the client says it's done. The server checks what actually arrived: same size as
   * announced, and the first bytes really are a PDF/JPEG/PNG of the announced type (a renamed
   * .exe is rejected). Bad files are deleted from S3 and the row says why.
   */
  async completeUpload(
    patientId: string,
    documentId: string,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    const doc = await this.dataSource
      .getRepository(Document)
      .findOneBy({ id: documentId, patientId });
    if (!doc || doc.kind !== 'upload')
      throw new NotFoundException({ error: 'document_not_found' });
    if (doc.status !== 'pending') return this.view(doc);

    const size = await this.storage.size(doc.s3Key);
    if (size === null)
      throw new ConflictException({ error: 'nothing_uploaded_yet' });
    let reject: string | null = null;
    let sha256: string | null = null;
    if (size !== Number(doc.sizeBytes)) {
      reject = 'size_mismatch';
    } else {
      const bytes = await this.storage.read(doc.s3Key);
      if (sniffType(bytes.subarray(0, 16)) !== doc.contentType)
        reject = 'content_does_not_match_type';
      sha256 = createHash('sha256').update(bytes).digest('hex');
    }
    if (reject) await this.storage.delete(doc.s3Key);

    return this.dataSource.transaction(async (m) => {
      await m.update(
        Document,
        { id: doc.id, status: 'pending' },
        reject
          ? { status: 'rejected', rejectReason: reject }
          : { status: 'ready', sha256 },
      );
      await this.record(
        m,
        meta,
        actor,
        reject ? 'upload_rejected' : 'upload_completed',
        doc.id,
        patientId,
        reject ? { reason: reject } : null,
      );
      return this.view(await m.findOneByOrFail(Document, { id: doc.id }));
    });
  }

  /**
   * Stores a generated PDF as a ready document (used by printing). id = the document id printed
   * in the PDF's footer, so the paper points at exactly this stored original.
   */
  async storeGenerated(
    patientId: string,
    kind: DocumentKind,
    title: string,
    sourceId: string,
    pdf: Buffer,
    actor: AuthUser,
    meta: RequestMeta,
    id: string,
  ) {
    const s3Key = `patients/${patientId}/${id}`;
    await this.storage.put(s3Key, pdf, 'application/pdf');
    return this.dataSource.transaction(async (m) => {
      await m.insert(Document, {
        id,
        patientId,
        kind,
        title,
        contentType: 'application/pdf',
        sizeBytes: String(pdf.length),
        s3Key,
        status: 'ready',
        sha256: createHash('sha256').update(pdf).digest('hex'),
        sourceId,
        createdBy: actor.id,
      });
      await this.record(m, meta, actor, 'print', id, patientId, {
        kind,
        sourceId,
      });
      const doc = await m.findOneByOrFail(Document, { id });
      return {
        document: this.view(doc),
        download: await this.storage.downloadUrl(s3Key, `${kind}-${id}.pdf`),
      };
    });
  }

  async list(patientId: string) {
    const docs = await this.dataSource.getRepository(Document).find({
      where: { patientId, status: 'ready' },
      order: { createdAt: 'DESC' },
      take: 200,
    });
    return { items: docs.map((d) => this.view(d)) };
  }

  /** A 60-second link; the GET itself is audited (route has :patientId). */
  async downloadUrl(patientId: string, documentId: string) {
    const doc = await this.dataSource
      .getRepository(Document)
      .findOneBy({ id: documentId, patientId, status: 'ready' });
    if (!doc) throw new NotFoundException({ error: 'document_not_found' });
    return this.storage.downloadUrl(
      doc.s3Key,
      `${doc.kind}-${doc.id}.${EXTENSION[doc.contentType]}`,
    );
  }

  private view(d: Document) {
    return {
      id: d.id,
      kind: d.kind,
      title: d.title,
      contentType: d.contentType,
      sizeBytes: Number(d.sizeBytes),
      status: d.status,
      rejectReason: d.rejectReason,
      sha256: d.sha256,
      sourceId: d.sourceId,
      createdBy: d.createdBy,
      createdAt: d.createdAt,
    };
  }

  private record(
    m: EntityManager,
    meta: RequestMeta,
    actor: AuthUser,
    action: string,
    documentId: string,
    patientId: string,
    metadata: Record<string, unknown> | null = null,
  ) {
    return this.audit.record(m, meta, {
      action,
      actorId: actor.id,
      actorRole: actor.role,
      entityType: 'document',
      entityId: documentId,
      patientId,
      metadata,
    });
  }
}
