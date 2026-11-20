import { Injectable, Logger } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { AuditPublisher } from '@hospital/audit-client';
import {
  CLOSE_ENCOUNTER_DONE,
  CLOSE_ENCOUNTER_FAILED,
  DISCHARGE_TOPIC,
  ENCOUNTER_CHANGED,
  ENCOUNTERS_TOPIC,
  STOP_MEDICATION_DONE,
  STOP_MEDICATION_REQUESTED,
} from '@hospital/contracts';
import type {
  DischargeStepReply,
  DischargeStepRequest,
  EncounterChanged,
} from '@hospital/contracts';
import { EventConsumer, OutboxService } from '@hospital/events';
import {
  Admission,
  DischargeStepRow,
} from '../database/entities/admission.entities.js';

import { AdmissionsService } from '../admissions/admissions.service.js';
import { discharges } from '../metrics.js';

/**
 * The orchestrator of the discharge saga (see DISCHARGE_TOPIC in contracts). Reacts to replies:
 *
 *   close_encounter.done   -> step done, send stop_medication.requested
 *   close_encounter.failed -> admission back to "active", reason kept, bed kept (nothing to undo
 *                             elsewhere: nothing else was asked yet)
 *   stop_medication.done   -> bed stay ends, admission "discharged", admission.changed published
 *
 * Every reply is applied only if the admission is still "discharging" and that step is still
 * pending, so duplicates and late replies (e.g. from an older attempt) change nothing.
 * Each runs in the consumer's transaction (with the inbox row): the state change and the next
 * command commit together.
 */
@Injectable()
export class DischargeSaga implements OnModuleInit {
  private readonly logger = new Logger(DischargeSaga.name);

  constructor(
    private readonly consumer: EventConsumer,
    private readonly outbox: OutboxService,
    private readonly admissions: AdmissionsService,
    private readonly audit: AuditPublisher,
  ) {}

  onModuleInit() {
    this.consumer.on<DischargeStepReply>(
      DISCHARGE_TOPIC,
      CLOSE_ENCOUNTER_DONE,
      'saga-close-encounter-done',
      async (e, m) => {
        const a = await this.pendingStep(
          m,
          e.payload.admissionId,
          'close_encounter',
        );
        if (!a) return;
        await this.setStep(m, a.id, 'close_encounter', 'done', null);
        await this.setStep(m, a.id, 'stop_medication', 'pending', null); // clock starts now
        const next: DischargeStepRequest = {
          admissionId: a.id,
          patientId: a.patientId,
          encounterId: a.encounterId,
          requestedBy: a.dischargeRequestedBy!,
        };
        await this.outbox.add(m, {
          topic: DISCHARGE_TOPIC,
          key: a.id,
          type: STOP_MEDICATION_REQUESTED,
          payload: next as unknown as Record<string, unknown>,
        });
      },
    );

    this.consumer.on<DischargeStepReply>(
      DISCHARGE_TOPIC,
      CLOSE_ENCOUNTER_FAILED,
      'saga-close-encounter-failed',
      async (e, m) => {
        const a = await this.pendingStep(
          m,
          e.payload.admissionId,
          'close_encounter',
        );
        if (!a) return;
        const reason = e.payload.reason ?? 'unknown';
        await this.setStep(m, a.id, 'close_encounter', 'failed', reason);
        discharges.inc({ outcome: 'refused' });
        // compensation: only our own state (nothing else was changed yet)
        await m
          .createQueryBuilder()
          .update(Admission)
          .set({ status: 'active', dischargeFailure: reason })
          .where({ id: a.id })
          .execute();
        await this.record(m, a, 'discharge_failed', {
          step: 'close_encounter',
          reason,
          ...(e.payload.details ?? {}),
        });
        await this.admissions.publishAndView(m, a.id);
        this.logger.warn(
          `discharge of admission ${a.id} refused by clinical: ${reason}`,
        );
      },
    );

    this.consumer.on<DischargeStepReply>(
      DISCHARGE_TOPIC,
      STOP_MEDICATION_DONE,
      'saga-stop-medication-done',
      async (e, m) => {
        const a = await this.pendingStep(
          m,
          e.payload.admissionId,
          'stop_medication',
        );
        if (!a) return;
        await this.setStep(m, a.id, 'stop_medication', 'done', null);
        // last step: free the bed, close the admission
        await m.query(
          `UPDATE bed_stays SET ends_at = now() WHERE admission_id = $1 AND ends_at IS NULL`,
          [a.id],
        );
        await m
          .createQueryBuilder()
          .update(Admission)
          .set({ status: 'discharged', dischargedAt: () => 'now()' })
          .where({ id: a.id })
          .execute();
        discharges.inc({ outcome: 'discharged' });
        await this.record(m, a, 'discharged', e.payload.details ?? null);
        await this.admissions.publishAndView(m, a.id);
      },
    );

    // open visits, for "admit needs an open inpatient visit"
    this.consumer.on<EncounterChanged>(
      ENCOUNTERS_TOPIC,
      ENCOUNTER_CHANGED,
      'encounter-copy',
      async (e, m) => {
        const x = e.payload;
        await m.query(
          `INSERT INTO encounter_copy (encounter_id, patient_id, type, status, version)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (encounter_id) DO UPDATE
           SET patient_id = EXCLUDED.patient_id, type = EXCLUDED.type,
               status = EXCLUDED.status, version = EXCLUDED.version
         WHERE encounter_copy.version < EXCLUDED.version`,
          [x.encounterId, x.patientId, x.type, x.status, x.version],
        );
      },
    );
  }

  /** The admission, locked, if it's discharging and this step is still pending; else null. */
  private async pendingStep(
    m: EntityManager,
    admissionId: string,
    step: DischargeStepRow['step'],
  ) {
    const a = await m.findOne(Admission, {
      where: { id: admissionId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!a || a.status !== 'discharging') return null;
    const row = await m.findOneBy(DischargeStepRow, { admissionId, step });
    // a late reply after a timeout still counts: the work was done
    return row?.status === 'pending' || row?.status === 'timed_out' ? a : null;
  }

  private setStep(
    m: EntityManager,
    admissionId: string,
    step: DischargeStepRow['step'],
    status: 'done' | 'failed' | 'pending',
    detail: string | null,
  ) {
    return m.update(
      DischargeStepRow,
      { admissionId, step },
      { status, detail },
    );
  }

  private record(
    m: EntityManager,
    a: Admission,
    action: string,
    metadata: Record<string, unknown> | null,
  ) {
    return this.audit.record(
      m,
      { ip: null, userAgent: null, requestId: null },
      {
        action,
        actorId: a.dischargeRequestedBy,
        actorRole: 'doctor',
        entityType: 'admission',
        entityId: a.id,
        patientId: a.patientId,
        metadata,
      },
    );
  }
}
