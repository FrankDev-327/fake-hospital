import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { gauge } from '@hospital/metrics';
import type { EntityManager } from 'typeorm';
import { ALLERGY_FEED } from '../copies/clinical-copies.projection.js';

/** Allergy data older than this can't be trusted for a prescribing decision. */
export const ALLERGY_FEED_MAX_AGE_SECONDS = 120;

export type CheckCode =
  | 'allergy_match'
  | 'allergy_data_stale'
  | 'duplicate_therapy'
  | 'allergies_need_manual_check';

export interface CheckIssue {
  code: CheckCode;
  message: string;
  details?: Record<string, unknown>;
}

export interface CheckResult {
  /** Stop the prescription unless the doctor gives an override reason. */
  blocking: CheckIssue[];
  /** Need an explicit "I've seen this" (acknowledgeWarnings) to go on. */
  warnings: CheckIssue[];
}

/**
 * The safety checks run before every prescription, inside its transaction, on this service's
 * OWN copies (so they work with clinical down):
 *
 * BLOCKING (override only with a written reason, audited):
 *   - allergy_match: an active allergy whose ATC code is a prefix of the drug's ATC code
 *     (allergy J01C "penicillins" matches amoxicillin J01CA04)
 *   - allergy_data_stale: no allergy feed heartbeat for 2 minutes. The copy might be missing a
 *     recent allergy, so "no match" means nothing. Safe default: block.
 *
 * WARNINGS (acknowledge to go on):
 *   - duplicate_therapy: an active prescription of the same active ingredient (same ATC code)
 *   - allergies_need_manual_check: active allergies recorded as free text only (no ATC code):
 *     the computer can't check them, the doctor has to
 *
 * Interactions between different drugs: later (needs an interaction database).
 */
@Injectable()
export class PrescribingChecks {
  constructor(dataSource: DataSource) {
    // alert BEFORE prescribing gets blocked: the age of the allergy copy (seconds since the last
    // heartbeat; -1 = never received one)
    gauge({
      name: 'allergy_feed_age_seconds',
      help: 'Seconds since the last allergy feed heartbeat (-1 = none yet)',
      async collect() {
        const [r] = (await dataSource.query(
          `SELECT extract(epoch FROM now() - last_event_at)::float AS s FROM feed_state WHERE feed = $1`,
          [ALLERGY_FEED],
        )) as { s: number }[];
        this.set(r ? r.s : -1);
      },
    });
  }

  async run(
    m: EntityManager,
    patientId: string,
    atcCode: string,
  ): Promise<CheckResult> {
    const blocking: CheckIssue[] = [];
    const warnings: CheckIssue[] = [];

    const [feed] = (await m.query(
      `SELECT last_event_at, now() - last_event_at <= make_interval(secs => $2) AS fresh
         FROM feed_state WHERE feed = $1`,
      [ALLERGY_FEED, ALLERGY_FEED_MAX_AGE_SECONDS],
    )) as { last_event_at: Date; fresh: boolean }[];
    if (!feed?.fresh) {
      blocking.push({
        code: 'allergy_data_stale',
        message:
          'Allergy data is not up to date: check allergies with the patient or the chart',
        details: {
          lastUpdate: feed?.last_event_at ?? null,
          maxAgeSeconds: ALLERGY_FEED_MAX_AGE_SECONDS,
        },
      });
    }

    const matches = (await m.query(
      `SELECT allergy_id AS "allergyId", atc_code AS "atcCode", severity
         FROM allergy_copy
        WHERE patient_id = $1 AND status = 'active'
          AND atc_code IS NOT NULL AND $2 LIKE atc_code || '%'`,
      [patientId, atcCode],
    )) as { allergyId: string; atcCode: string; severity: string }[];
    if (matches.length) {
      blocking.push({
        code: 'allergy_match',
        message: 'The patient has an active allergy to this drug or its group',
        details: { allergies: matches },
      });
    }

    const duplicates = (await m.query(
      `SELECT p.id
         FROM prescriptions p JOIN medications d ON d.id = p.medication_id
        WHERE p.patient_id = $1 AND p.status = 'active'
          AND (p.ends_at IS NULL OR p.ends_at > now())
          AND d.atc_code = $2`,
      [patientId, atcCode],
    )) as { id: string }[];
    if (duplicates.length) {
      warnings.push({
        code: 'duplicate_therapy',
        message:
          'The patient already has an active prescription of the same active ingredient',
        details: { prescriptionIds: duplicates.map((d) => d.id) },
      });
    }

    const [{ unchecked }] = (await m.query(
      `SELECT count(*)::int AS unchecked FROM allergy_copy
        WHERE patient_id = $1 AND status = 'active' AND atc_code IS NULL`,
      [patientId],
    )) as { unchecked: number }[];
    if (unchecked > 0) {
      warnings.push({
        code: 'allergies_need_manual_check',
        message:
          'Some allergies are recorded as text only and could not be checked automatically',
        details: { count: unchecked },
      });
    }

    return { blocking, warnings };
  }
}

/**
 * Readiness check (NOT critical): stale allergy data makes medication "degraded", not "down".
 * Prescribing still works (with an override), so the gateway keeps sending traffic; the status
 * page tells staff why prescriptions need an override.
 */
export const allergyFeedHealthCheck = {
  name: 'allergy_feed',
  critical: false,
  inject: [DataSource],
  useFactory: (dataSource: DataSource) => async () => {
    const [r] = (await dataSource.query(
      `SELECT now() - last_event_at <= make_interval(secs => $2) AS fresh FROM feed_state WHERE feed = $1`,
      [ALLERGY_FEED, ALLERGY_FEED_MAX_AGE_SECONDS],
    )) as { fresh: boolean }[];
    if (!r?.fresh) throw new Error('allergy data is stale');
  },
};
