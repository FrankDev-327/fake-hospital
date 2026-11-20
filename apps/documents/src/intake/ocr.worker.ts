import { Injectable, Logger } from '@nestjs/common';
import type {
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { FieldCrypto } from '@hospital/crypto';
import { uuidv7 } from '@hospital/db';
import { Document } from '../database/entities/document.entity.js';
import {
  DocumentExtraction,
  ExtractionFinding,
  InboundEmail,
} from '../database/entities/intake.entities.js';

import { Storage } from '../storage/storage.js';
import { parseFindings } from './findings-parser.js';
import { extractText } from './ocr.js';
import { ocrDuration, ocrJobs } from '../metrics.js';

const IDLE_MS = 5_000;
const LEASE = '5 minutes';
const MAX_ATTEMPTS = 3;

export const EXTRACTION_FIELDS = {
  text: 'document_extractions.text',
  value: 'extraction_findings.value',
  line: 'extraction_findings.source_line',
} as const;

interface Job {
  id: string;
  document_id: string;
  inbound_email_id: string;
  patient_id: string;
  attempts: number;
}

/**
 * The OCR worker: a SEPARATE process (same image, other command: node dist/src/worker.js),
 * because OCR is CPU heavy and must never slow down the API. Run as many copies as needed.
 *
 * Queue = the document_extractions table. Claim one job atomically:
 *   UPDATE ... WHERE id = (SELECT ... FOR UPDATE SKIP LOCKED LIMIT 1)
 * so two workers never take the same job, and set a 5-minute lease (locked_until). A worker
 * that crashes mid-job leaves the lease to expire; another worker picks the job up again.
 * Failures retry with backoff (2, 4 min), "failed" after 3 attempts (shown for manual check).
 * Text and findings are encrypted with the email's key.
 */
@Injectable()
export class OcrWorker
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(OcrWorker.name);
  private stopped = false;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly dataSource: DataSource,
    private readonly storage: Storage,
    private readonly crypto: FieldCrypto,
  ) {}

  onApplicationBootstrap() {
    this.schedule(0);
  }

  onApplicationShutdown() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private schedule(ms: number) {
    if (!this.stopped) this.timer = setTimeout(() => void this.loop(), ms);
  }

  private async loop() {
    let worked = false;
    try {
      const job = await this.claim();
      if (job) {
        worked = true;
        await this.process(job);
      }
    } catch (error) {
      this.logger.error(`worker loop error: ${(error as Error).message}`);
    }
    this.schedule(worked ? 0 : IDLE_MS);
  }

  private async claim(): Promise<Job | null> {
    const result = (await this.dataSource.query(
      `UPDATE document_extractions
          SET status = 'processing', attempts = attempts + 1, locked_until = now() + interval '${LEASE}'
        WHERE id = (
          SELECT id FROM document_extractions
           WHERE (status = 'queued' AND next_attempt_at <= now())
              OR (status = 'processing' AND locked_until < now())
           ORDER BY next_attempt_at
           FOR UPDATE SKIP LOCKED
           LIMIT 1)
      RETURNING id, document_id, inbound_email_id, patient_id, attempts`,
    )) as unknown;
    // UPDATE ... RETURNING comes back as [rows, count]
    const rows = (
      Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result
    ) as Job[];
    return rows[0] ?? null;
  }

  private async process(job: Job) {
    const started = Date.now();
    try {
      const doc = await this.dataSource
        .getRepository(Document)
        .findOneByOrFail({ id: job.document_id });
      const email = await this.dataSource
        .getRepository(InboundEmail)
        .findOneByOrFail({ id: job.inbound_email_id });
      const key = await this.crypto.recordKey(email.dekEnc);
      const timer = ocrDuration.startTimer();
      const { text, method } = await extractText(
        await this.storage.read(doc.s3Key),
        doc.contentType,
      );
      timer({ method });
      ocrJobs.inc({ result: 'done', method });
      const findings = parseFindings(text);

      await this.dataSource.transaction(async (m) => {
        await m.update(
          DocumentExtraction,
          { id: job.id, status: 'processing' },
          {
            status: 'done',
            method,
            textEnc: this.crypto.encrypt(
              key,
              `${EXTRACTION_FIELDS.text}:${job.id}`,
              text,
            ),
            error: null,
            lockedUntil: null,
            finishedAt: new Date(),
          },
        );
        for (const f of findings) {
          const id = uuidv7();
          await m.insert(ExtractionFinding, {
            id,
            extractionId: job.id,
            patientId: job.patient_id,
            testCode: f.testCode,
            valueEnc: this.crypto.encrypt(
              key,
              `${EXTRACTION_FIELDS.value}:${id}`,
              String(f.value),
            ),
            unitSeen: f.unitSeen,
            sourceLineEnc: this.crypto.encrypt(
              key,
              `${EXTRACTION_FIELDS.line}:${id}`,
              f.sourceLine,
            ),
          });
        }
      });
      this.logger.log(
        `extraction ${job.id}: ${method}, ${findings.length} findings, ${Date.now() - started} ms`,
      );
    } catch (error) {
      const message = (error as Error).message.slice(0, 500);
      const final = job.attempts >= MAX_ATTEMPTS;
      ocrJobs.inc({ result: final ? 'failed' : 'retry', method: 'unknown' });
      await this.dataSource.query(
        `UPDATE document_extractions
            SET status = $2, error = $3, locked_until = NULL,
                next_attempt_at = now() + make_interval(mins => $4)
          WHERE id = $1`,
        [job.id, final ? 'failed' : 'queued', message, 2 ** job.attempts],
      );
      this.logger.warn(
        `extraction ${job.id} attempt ${job.attempts} failed${final ? ' (giving up)' : ''}: ${message}`,
      );
    }
  }
}
