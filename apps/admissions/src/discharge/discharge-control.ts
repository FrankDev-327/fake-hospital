import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type {
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { AuditPublisher } from '@hospital/audit-client';
import type { RequestMeta } from '@hospital/audit-client';
import {
  CLOSE_ENCOUNTER_REQUESTED,
  DISCHARGE_TOPIC,
  STOP_MEDICATION_REQUESTED,
} from '@hospital/contracts';
import type { AuthUser, DischargeStepRequest } from '@hospital/contracts';
import { OutboxService } from '@hospital/events';
import {
  Admission,
  DischargeStepRow,
} from '../database/entities/admission.entities.js';

import { AdmissionsService } from '../admissions/admissions.service.js';
import { discharges } from '../metrics.js';

/** A step with no reply for this long is marked timed_out (visible, retryable). */
export const STEP_TIMEOUT_MINUTES = 10;
const CHECK_EVERY_MS = 60_000;

const COMMAND = {
  close_encounter: CLOSE_ENCOUNTER_REQUESTED,
  stop_medication: STOP_MEDICATION_REQUESTED,
} as const;

/**
 * Keeps the discharge saga from hanging forever:
 *   - every minute: steps sent more than 10 min ago with no reply -> timed_out (+ warning log).
 *     The discharge does NOT flip back on its own: clinical may have closed the visit and only
 *     its reply is late. A late reply still completes the step.
 *   - retry (doctor): resend the stuck step's command. Every handler is idempotent (an already
 *     closed visit answers "done", stopped prescriptions stay stopped), so resending is safe.
 *   - abort (doctor): give up and keep the patient admitted, but only while the visit is still
 *     open (nothing done elsewhere yet). After that, retry is the way forward.
 */
@Injectable()
export class DischargeControl
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(DischargeControl.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly dataSource: DataSource,
    private readonly outbox: OutboxService,
    private readonly admissions: AdmissionsService,
    private readonly audit: AuditPublisher,
  ) {}

  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.markTimeouts(), CHECK_EVERY_MS);
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  /** Safe in every copy at once: it's one idempotent UPDATE. */
  async markTimeouts() {
    try {
      const result = (await this.dataSource.query(
        `UPDATE discharge_steps s
            SET status = 'timed_out', detail = 'no reply within ${STEP_TIMEOUT_MINUTES} min', updated_at = now()
           FROM admissions a
          WHERE a.id = s.admission_id AND a.status = 'discharging'
            AND s.status = 'pending' AND s.updated_at < now() - interval '${STEP_TIMEOUT_MINUTES} minutes'
      RETURNING s.admission_id, s.step`,
      )) as unknown;
      const rows = (
        Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result
      ) as {
        admission_id: string;
        step: string;
      }[];
      for (const r of rows) {
        discharges.inc({ outcome: 'timed_out' });
        this.logger.warn(
          `discharge of admission ${r.admission_id}: step ${r.step} timed out (no reply)`,
        );
      }
    } catch (error) {
      this.logger.error(
        `discharge timeout check failed: ${(error as Error).message}`,
      );
    }
  }

  async retry(
    patientId: string,
    admissionId: string,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.dataSource.transaction(async (m) => {
      const a = await this.lockDischarging(m, patientId, admissionId);
      const stuck = await m.findOne(DischargeStepRow, {
        where: { admissionId, status: 'timed_out' },
      });
      if (!stuck)
        throw new ConflictException({
          error: 'nothing_to_retry',
          hint: 'no step has timed out',
        });
      await m.update(
        DischargeStepRow,
        { admissionId, step: stuck.step },
        { status: 'pending', detail: 'retried' },
      );
      const command: DischargeStepRequest = {
        admissionId,
        patientId,
        encounterId: a.encounterId,
        requestedBy: a.dischargeRequestedBy!,
      };
      await this.outbox.add(m, {
        topic: DISCHARGE_TOPIC,
        key: admissionId,
        type: COMMAND[stuck.step],
        payload: command as unknown as Record<string, unknown>,
      });
      await this.record(m, meta, actor, 'discharge_retried', a, {
        step: stuck.step,
      });
      return this.admissions.publishAndView(m, admissionId);
    });
  }

  async abort(
    patientId: string,
    admissionId: string,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.dataSource.transaction(async (m) => {
      const a = await this.lockDischarging(m, patientId, admissionId);
      const close = await m.findOneBy(DischargeStepRow, {
        admissionId,
        step: 'close_encounter',
      });
      if (close?.status === 'done') {
        throw new ConflictException({
          error: 'visit_already_closed',
          hint: 'use retry to finish the discharge',
        });
      }
      await m.update(
        DischargeStepRow,
        { admissionId },
        { status: 'failed', detail: 'aborted' },
      );
      await m
        .createQueryBuilder()
        .update(Admission)
        .set({ status: 'active', dischargeFailure: 'aborted' })
        .where({ id: admissionId })
        .execute();
      discharges.inc({ outcome: 'aborted' });
      await this.record(m, meta, actor, 'discharge_aborted', a, null);
      return this.admissions.publishAndView(m, admissionId);
    });
  }

  private async lockDischarging(
    m: EntityManager,
    patientId: string,
    admissionId: string,
  ) {
    const a = await m.findOne(Admission, {
      where: { id: admissionId, patientId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!a) throw new NotFoundException({ error: 'admission_not_found' });
    if (a.status !== 'discharging')
      throw new ConflictException({
        error: 'not_discharging',
        status: a.status,
      });
    return a;
  }

  private record(
    m: EntityManager,
    meta: RequestMeta,
    actor: AuthUser,
    action: string,
    a: Admission,
    metadata: Record<string, unknown> | null,
  ) {
    return this.audit.record(m, meta, {
      action,
      actorId: actor.id,
      actorRole: actor.role,
      entityType: 'admission',
      entityId: a.id,
      patientId: a.patientId,
      metadata,
    });
  }
}
