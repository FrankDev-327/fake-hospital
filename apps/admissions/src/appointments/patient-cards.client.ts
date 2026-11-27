import { Injectable, Logger } from '@nestjs/common';
import { SERVICE_TOKEN_HEADER } from '@hospital/auth';
import { currentRequestId } from '@hospital/logging';

export interface PatientCard {
  mrn: string;
  /** null for a newborn without a name yet */
  firstName: string | null;
  lastName: string;
}

const TIMEOUT_MS = 2_000;

/**
 * Names for a doctor's schedule. Admissions keeps ids only (no patient data in this
 * service), so it asks the patients service: POST /internal/patients/cards with this service's
 * own token (PATIENTS_URL, SERVICE_TOKEN; patients must list admissions in INTERNAL_TOKENS).
 *
 * A schedule must still open when patients is down or slow: then this returns null and the
 * list goes out without names (the screen shows the times and says names are missing).
 */
@Injectable()
export class PatientCardsClient {
  private readonly logger = new Logger(PatientCardsClient.name);
  private readonly baseUrl = process.env.PATIENTS_URL?.replace(/\/$/, '');

  async cards(patientIds: string[]): Promise<Map<string, PatientCard> | null> {
    const ids = [...new Set(patientIds)];
    if (!ids.length) return new Map();
    if (!this.baseUrl) {
      this.logger.warn('PATIENTS_URL is not set: schedules go out without names');
      return null;
    }
    try {
      const res = await fetch(`${this.baseUrl}/internal/patients/cards`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-request-id': currentRequestId() ?? '',
          [SERVICE_TOKEN_HEADER]: process.env.SERVICE_TOKEN ?? '',
        },
        body: JSON.stringify({ patientIds: ids }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) {
        // ids only in logs, never names
        this.logger.warn(`patients answered ${res.status} for schedule names`);
        return null;
      }
      const rows = (await res.json()) as (PatientCard & {
        patientId: string;
      })[];
      return new Map(
        rows.map(({ patientId, mrn, firstName, lastName }) => [
          patientId,
          { mrn, firstName, lastName },
        ]),
      );
    } catch {
      this.logger.warn('patients unreachable: schedule goes out without names');
      return null;
    }
  }
}
