import { Injectable } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import { AuditPublisher } from '@hospital/audit-client';
import {
  DISCHARGE_TOPIC,
  STOP_MEDICATION_DONE,
  STOP_MEDICATION_REQUESTED,
} from '@hospital/contracts';
import type {
  DischargeStepReply,
  DischargeStepRequest,
} from '@hospital/contracts';
import { EventConsumer, OutboxService } from '@hospital/events';

/**
 * Medication's part of the discharge saga: stop every still-active prescription of the
 * inpatient visit (reason "discharged", by the discharging doctor), then reply.
 * Medication to take home is a new prescription (discharge letter, slice 7), not these.
 * Idempotent: a second request finds nothing active and replies done again.
 */
@Injectable()
export class DischargeHandler implements OnModuleInit {
  constructor(
    private readonly consumer: EventConsumer,
    private readonly outbox: OutboxService,
    private readonly audit: AuditPublisher,
  ) {}

  onModuleInit() {
    this.consumer.on<DischargeStepRequest>(
      DISCHARGE_TOPIC,
      STOP_MEDICATION_REQUESTED,
      'discharge-stop-medication',
      async (event, m) => {
        const r = event.payload;
        const result = (await m.query(
          `UPDATE prescriptions
              SET status = 'stopped', stopped_by = $3, stopped_at = now(),
                  stop_reason = 'discharged', version = version + 1, updated_at = now()
            WHERE patient_id = $1 AND encounter_id = $2 AND status = 'active'
        RETURNING id`,
          [r.patientId, r.encounterId, r.requestedBy],
        )) as unknown;
        // TypeORM returns [rows, count] for UPDATE ... RETURNING (plain rows for SELECT)
        const rows = (
          Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result
        ) as { id: string }[];
        const ids = rows.map((row) => row.id);
        if (ids.length) {
          await this.audit.record(
            m,
            { ip: null, userAgent: null, requestId: event.requestId },
            {
              action: 'stop_all_on_discharge',
              actorId: r.requestedBy,
              actorRole: 'doctor',
              entityType: 'prescription',
              entityId: null,
              patientId: r.patientId,
              metadata: { encounterId: r.encounterId, prescriptionIds: ids },
            },
          );
        }
        const reply: DischargeStepReply = {
          admissionId: r.admissionId,
          details: { stoppedPrescriptions: ids.length },
        };
        await this.outbox.add(m, {
          topic: DISCHARGE_TOPIC,
          key: r.admissionId,
          type: STOP_MEDICATION_DONE,
          payload: reply as unknown as Record<string, unknown>,
          requestId: event.requestId,
        });
      },
    );
  }
}
