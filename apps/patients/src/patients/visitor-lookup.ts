import { Injectable } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { AuditPublisher } from '@hospital/audit-client';
import type { RequestMeta } from '@hospital/audit-client';
import { ADMISSION_CHANGED, ADMISSIONS_TOPIC } from '@hospital/contracts';
import type { AdmissionChanged, AuthUser } from '@hospital/contracts';
import { EventConsumer } from '@hospital/events';
import { searchName } from './normalize.js';
import { ReplicaReads } from './replica-reads.js';

export const VisitorLookupQuery = z.object({
  q: z.string().trim().min(3).max(100),
});
export type VisitorLookupQuery = z.infer<typeof VisitorLookupQuery>;

interface Row {
  patient_id: string;
  first_name: string | null;
  last_name: string;
  ward_name: string | null;
  room_code: string | null;
}

/**
 * "Where is my mother, Ana Kovačić?" at the front desk.
 *
 * Finds ONLY patients admitted right now, and NEVER one with an active no_visitor_disclosure
 * consent: for them the answer is the same as for someone who isn't here (no hint either way).
 * NEVER a baby born here either (born_at_enc set): a newborn's whereabouts are told to the
 * parents by the ward, not to whoever asks at the desk (abduction risk). Visitors ask for the mother.
 * Returns name + ward + room, nothing else (no id, no date of birth, nothing clinical).
 * Each lookup is audited with the patients it disclosed.
 */
@Injectable()
export class VisitorLookup implements OnModuleInit {
  constructor(
    private readonly dataSource: DataSource,
    private readonly reads: ReplicaReads,
    private readonly consumer: EventConsumer,
    private readonly audit: AuditPublisher,
  ) {}

  onModuleInit() {
    this.consumer.on<AdmissionChanged>(
      ADMISSIONS_TOPIC,
      ADMISSION_CHANGED,
      'admitted-copy',
      async (event, m) => {
        const a = event.payload;
        await m.query(
          `INSERT INTO admitted_copy (admission_id, patient_id, status, ward_code, ward_name, room_code, version)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (admission_id) DO UPDATE
           SET patient_id = EXCLUDED.patient_id, status = EXCLUDED.status, ward_code = EXCLUDED.ward_code,
               ward_name = EXCLUDED.ward_name, room_code = EXCLUDED.room_code, version = EXCLUDED.version
         WHERE admitted_copy.version < EXCLUDED.version`,
          [
            a.admissionId,
            a.patientId,
            a.status,
            a.ward?.code ?? null,
            a.ward?.name ?? null,
            a.roomCode,
            a.version,
          ],
        );
      },
    );
  }

  async lookup(query: VisitorLookupQuery, actor: AuthUser, meta: RequestMeta) {
    const term = searchName(query.q);
    const rows = await this.reads.run(
      async (m) =>
        (await m.query(
          `SELECT p.id AS patient_id, p.first_name, p.last_name, c.ward_name, c.room_code
             FROM admitted_copy c
             JOIN patients p ON p.id = c.patient_id
            WHERE c.status IN ('active', 'discharging')
              AND p.born_at_enc IS NULL
              AND $1 <% p.search_name
              AND NOT EXISTS (
                SELECT 1 FROM consents k
                 WHERE k.patient_id = p.id AND k.type = 'no_visitor_disclosure' AND k.revoked_at IS NULL)
            ORDER BY word_similarity($1, p.search_name) DESC, p.last_name
            LIMIT 10`,
          [term],
        )) as Row[],
    );
    await this.dataSource.transaction((m) =>
      this.audit.record(m, meta, {
        action: 'visitor_lookup',
        actorId: actor.id,
        actorRole: actor.role,
        metadata: { disclosedPatientIds: rows.map((r) => r.patient_id) },
      }),
    );
    return {
      items: rows.map((r) => ({
        firstName: r.first_name,
        lastName: r.last_name,
        ward: r.ward_name,
        room: r.room_code,
      })),
    };
  }
}
