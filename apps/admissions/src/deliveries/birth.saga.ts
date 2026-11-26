import { Injectable, Logger } from '@nestjs/common';
import type {
  OnApplicationBootstrap,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { EntityManager } from 'typeorm';
import {
  BIRTH_STEP_DONE,
  BIRTH_STEP_FAILED,
  BIRTHS_TOPIC,
} from '@hospital/contracts';
import type { BirthStepReply } from '@hospital/contracts';
import { EventConsumer } from '@hospital/events';
import { Birth, BirthStepRow } from '../database/entities/delivery.entities.js';
import { births } from '../metrics.js';

/** A step with no reply for this long is marked timed_out (visible, retryable). */
export const BIRTH_STEP_TIMEOUT_MINUTES = 10;
const CHECK_EVERY_MS = 60_000;

/**
 * The orchestrator's reply side of the birth saga:
 *   birth.step.done   -> that step done; all three done -> the birth is "ready"
 *   birth.step.failed -> that step failed with the reason, the birth "failed" (visible on the
 *                        delivery; retry resends it). Nothing to undo: the baby's cot and the
 *                        other steps stay, every step is idempotent.
 * A reply counts only while its step is pending or timed_out (a late reply after a timeout
 * still counts: the work was done), so duplicates change nothing.
 *
 * Every minute: steps sent more than 10 min ago without a reply -> timed_out (+ warning).
 */
@Injectable()
export class BirthSaga
  implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(BirthSaga.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly dataSource: DataSource,
    private readonly consumer: EventConsumer,
  ) {}

  onModuleInit() {
    this.consumer.on<BirthStepReply>(
      BIRTHS_TOPIC,
      BIRTH_STEP_DONE,
      'birth-step-done',
      async (e, m) => {
        const birth = await this.openStep(m, e.payload);
        if (!birth) return;
        await this.setStep(m, e.payload, 'done', null);
        const [{ open }] = (await m.query(
          `SELECT count(*)::int AS open FROM birth_steps WHERE baby_patient_id = $1 AND status <> 'done'`,
          [birth.babyPatientId],
        )) as { open: number }[];
        if (open === 0 && birth.status === 'registering') {
          await m.update(
            Birth,
            { babyPatientId: birth.babyPatientId },
            { status: 'ready' },
          );
          births.inc({ outcome: 'ready' });
        }
      },
    );

    this.consumer.on<BirthStepReply>(
      BIRTHS_TOPIC,
      BIRTH_STEP_FAILED,
      'birth-step-failed',
      async (e, m) => {
        const birth = await this.openStep(m, e.payload);
        if (!birth) return;
        const reason = e.payload.reason ?? 'unknown';
        await this.setStep(m, e.payload, 'failed', reason);
        await m.update(
          Birth,
          { babyPatientId: birth.babyPatientId },
          { status: 'failed', failure: `${e.payload.step}: ${reason}` },
        );
        births.inc({ outcome: 'failed' });
        this.logger.error(
          `birth ${birth.babyPatientId}: step ${e.payload.step} failed (${reason})`,
        );
      },
    );
  }

  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.markTimeouts(), CHECK_EVERY_MS);
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  /** Safe in every copy at once: one idempotent UPDATE. */
  async markTimeouts() {
    try {
      const result = (await this.dataSource.query(
        `UPDATE birth_steps
            SET status = 'timed_out', detail = 'no reply within ${BIRTH_STEP_TIMEOUT_MINUTES} min', updated_at = now()
          WHERE status = 'pending' AND updated_at < now() - interval '${BIRTH_STEP_TIMEOUT_MINUTES} minutes'
      RETURNING baby_patient_id, step`,
      )) as unknown;
      const rows = (
        Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result
      ) as { baby_patient_id: string; step: string }[];
      for (const r of rows) {
        births.inc({ outcome: 'timed_out' });
        this.logger.warn(
          `birth ${r.baby_patient_id}: step ${r.step} timed out (no reply)`,
        );
      }
    } catch (error) {
      this.logger.error(
        `birth timeout check failed: ${(error as Error).message}`,
      );
    }
  }

  /** The birth, locked, if this step is still waiting for a reply; else null. */
  private async openStep(m: EntityManager, r: BirthStepReply) {
    const birth = await m.findOne(Birth, {
      where: { babyPatientId: r.babyPatientId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!birth) return null;
    const step = await m.findOneBy(BirthStepRow, {
      babyPatientId: r.babyPatientId,
      step: r.step,
    });
    return step?.status === 'pending' || step?.status === 'timed_out'
      ? birth
      : null;
  }

  private setStep(
    m: EntityManager,
    r: BirthStepReply,
    status: 'done' | 'failed',
    detail: string | null,
  ) {
    return m.update(
      BirthStepRow,
      { babyPatientId: r.babyPatientId, step: r.step },
      { status, detail },
    );
  }
}
