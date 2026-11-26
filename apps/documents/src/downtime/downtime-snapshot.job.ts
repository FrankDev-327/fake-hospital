import { Injectable, Logger } from '@nestjs/common';
import type {
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
import { counter, gauge } from '@hospital/metrics';
import { ServiceClient } from '../printing/service-client.js';
import { Storage } from '../storage/storage.js';
import { renderWardSheet } from './downtime-pdf.js';
import type { BedSnapshot } from './downtime-pdf.js';

const EVERY_MS = 15 * 60_000;

const runs = counter({
  name: 'downtime_snapshot_runs_total',
  help: 'Downtime snapshot runs',
  labelNames: ['result'] as const,
});
let lastSuccess = 0;
gauge({
  name: 'downtime_snapshot_age_seconds',
  help: 'Seconds since the last successful downtime snapshot (-1 = none yet)',
  collect() {
    this.set(lastSuccess ? (Date.now() - lastSuccess) / 1000 : -1);
  },
});

interface Active {
  admissionId: string;
  patientId: string;
  admittedAt: string;
  wardCode: string;
  wardName: string;
  room: string;
  bed: string;
}

/**
 * Read-only downtime view. Every 15 minutes, one password-protected PDF per ward with what a
 * nurse needs on paper if EVERYTHING is down: who lies where, allergies, current medication
 * with the last given dose, latest vitals.
 *
 * Stored OUTSIDE the main failure domain:
 *   - S3 bucket DOWNTIME_BUCKET (in a real install: another site/region), latest + history
 *   - DOWNTIME_DIR: a folder synced to the wards' emergency PCs (here: a docker volume)
 * Only one copy builds the snapshot (advisory lock). Data comes from the owners through
 * internal routes (service token): admissions (beds), patients (identity), clinical
 * (allergies, diagnoses, vitals), medication (prescriptions).
 */
@Injectable()
export class DowntimeSnapshotJob
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(DowntimeSnapshotJob.name);
  private timer: NodeJS.Timeout | undefined;
  private readonly password = process.env.DOWNTIME_PDF_PASSWORD;
  private readonly bucket =
    process.env.DOWNTIME_BUCKET ?? 'fake-hospital-downtime';
  private readonly dir = process.env.DOWNTIME_DIR;

  constructor(
    private readonly dataSource: DataSource,
    private readonly services: ServiceClient,
    private readonly storage: Storage,
  ) {}

  onApplicationBootstrap() {
    if (!this.password || this.password.length < 12) {
      this.logger.error(
        'DOWNTIME_PDF_PASSWORD missing or shorter than 12: downtime snapshots are OFF',
      );
      return;
    }
    setTimeout(() => void this.run(), 30_000).unref(); // first one soon after start
    this.timer = setInterval(() => void this.run(), EVERY_MS);
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  /**
   * One copy at a time: a TRANSACTION-scoped advisory lock (session locks don't work through
   * PgBouncer in transaction mode). The transaction stays open while the snapshot is built
   * (seconds), holding one pooled connection.
   */
  async run() {
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
      const [{ locked }] = (await runner.query(
        `SELECT pg_try_advisory_xact_lock(hashtext('downtime-snapshot')) AS locked`,
      )) as { locked: boolean }[];
      if (locked) {
        await this.build();
        lastSuccess = Date.now();
        runs.inc({ result: 'ok' });
      }
      await runner.commitTransaction();
    } catch (error) {
      await runner.rollbackTransaction().catch(() => undefined);
      runs.inc({ result: 'failed' });
      this.logger.error(
        `downtime snapshot failed: ${(error as Error).message}`,
      );
    } finally {
      await runner.release();
    }
  }

  private async build() {
    const active = await this.services.internalPost<Active[]>(
      'admissions',
      '/internal/admissions/active',
      {},
    );
    const ids = [...new Set(active.map((a) => a.patientId))];
    const [patients, clinical, meds] = await Promise.all([
      this.services.internalPost<
        {
          patientId: string;
          firstName: string | null;
          lastName: string;
          dateOfBirth: string;
          mrn: string;
        }[]
      >('patients', '/internal/patients/summary', { patientIds: ids }),
      this.services.internalPost<
        {
          patientId: string;
          allergies: BedSnapshot['allergies'];
          diagnoses: BedSnapshot['diagnoses'];
          vitals: BedSnapshot['vitals'];
        }[]
      >('clinical', '/internal/clinical/summary', { patientIds: ids }),
      this.services.internalPost<
        (BedSnapshot['medications'][number] & { patientId: string })[]
      >('medication', '/internal/medication/active', { patientIds: ids }),
    ]);

    const wards = new Map<
      string,
      { code: string; name: string; beds: BedSnapshot[] }
    >();
    for (const a of active) {
      const ward = wards.get(a.wardCode) ?? {
        code: a.wardCode,
        name: a.wardName,
        beds: [],
      };
      const c = clinical.find((x) => x.patientId === a.patientId);
      const p = patients.find((x) => x.patientId === a.patientId);
      ward.beds.push({
        room: a.room,
        bed: a.bed,
        admittedAt: a.admittedAt,
        patient: p
          ? {
              firstName: p.firstName ?? 'newborn',
              lastName: p.lastName,
              dateOfBirth: p.dateOfBirth,
              mrn: p.mrn,
            }
          : null,
        allergies: c?.allergies ?? [],
        diagnoses: c?.diagnoses ?? [],
        vitals: c?.vitals ?? [],
        medications: meds.filter((m) => m.patientId === a.patientId),
      });
      wards.set(a.wardCode, ward);
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    for (const ward of wards.values()) {
      const pdf = await renderWardSheet(ward, ward.beds, this.password!);
      const safeCode = ward.code.replace(/[^A-Z0-9-]/gi, '_');
      await this.storage.putTo(
        this.bucket,
        `ward-${safeCode}/latest.pdf`,
        pdf,
        'application/pdf',
      );
      await this.storage.putTo(
        this.bucket,
        `ward-${safeCode}/${stamp}.pdf`,
        pdf,
        'application/pdf',
      );
      if (this.dir) {
        // write then rename: a ward PC never opens a half-written file
        await mkdir(this.dir, { recursive: true });
        const tmp = join(this.dir, `.ward-${safeCode}.pdf.tmp`);
        await writeFile(tmp, pdf, { mode: 0o640 });
        await rename(tmp, join(this.dir, `ward-${safeCode}.pdf`));
      }
    }
    this.logger.log(
      `downtime snapshot: ${wards.size} wards, ${active.length} beds`,
    );
  }
}
