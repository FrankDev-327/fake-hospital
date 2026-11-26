import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AuthUser } from '@hospital/contracts';
import { counter } from '@hospital/metrics';
import { AccessCache } from './access-cache.js';

/** Someone asked for a patient they may not see (404). A spike can mean probing. */
const denied = counter({
  name: 'patient_access_denied_total',
  help: 'Requests for a patient the user may not see (answered 404)',
  labelNames: ['role'] as const,
});

/** "Active right now": time based, so shared access expires without any event. */
const active = (alias: string) =>
  `${alias}.starts_at <= now() AND (${alias}.ends_at IS NULL OR ${alias}.ends_at > now())`;

/**
 * THE access rule, one implementation for every service:
 *   doctor: an active doctor_patient row for (doctor, patient)
 *   nurse:  an active doctor_nurse row to a doctor who has an active doctor_patient row,
 *           OR her own active nurse_patient row (delivery team, first hour of a newborn)
 *   other roles: no clinical access through this check (each service decides what, if
 *   anything, reception/admin/lab may see, e.g. demographics only)
 *
 * Not allowed = 404, never 403: a 403 would confirm the patient exists.
 */
@Injectable()
export class AccessService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly cache: AccessCache,
  ) {}

  async canSee(user: AuthUser, patientId: string): Promise<boolean> {
    const scope = this.scope(user, '$1', 2);
    if (!scope) return false;
    if (await this.cache.get(patientId, user.id)) return true;
    const rows = (await this.dataSource.query(`SELECT ${scope.sql} AS ok`, [
      patientId,
      ...scope.params,
    ])) as { ok: boolean }[];
    const ok = rows[0]?.ok === true;
    if (ok) await this.cache.allow(patientId, user.id);
    return ok;
  }

  async require(user: AuthUser, patientId: string): Promise<void> {
    if (!(await this.canSee(user, patientId))) {
      denied.inc({ role: user.role });
      throw new NotFoundException({ error: 'patient_not_found' });
    }
  }

  /**
   * SQL condition "user may see the patient whose id is <patientIdSql>", for list queries:
   *   const s = access.scope(user, 'p.id', 1);
   *   query(`SELECT ... FROM patients p WHERE ${s.sql} ORDER BY ...`, [...s.params])
   * paramStart = the number of the first placeholder ($n) it may use.
   * Returns null for roles with no clinical access (caller decides: usually an empty list).
   */
  scope(
    user: AuthUser,
    patientIdSql: string,
    paramStart: number,
  ): { sql: string; params: unknown[] } | null {
    const userParam = '$' + String(paramStart);
    if (user.role === 'doctor') {
      return {
        sql: `EXISTS (SELECT 1 FROM access_doctor_patient adp
                       WHERE adp.patient_id = ${patientIdSql} AND adp.doctor_id = ${userParam}
                         AND ${active('adp')})`,
        params: [user.id],
      };
    }
    if (user.role === 'nurse') {
      return {
        sql: `(EXISTS (SELECT 1 FROM access_doctor_nurse adn
                         JOIN access_doctor_patient adp ON adp.doctor_id = adn.doctor_id
                        WHERE adn.nurse_id = ${userParam} AND adp.patient_id = ${patientIdSql}
                          AND ${active('adn')} AND ${active('adp')})
               OR EXISTS (SELECT 1 FROM access_nurse_patient anp
                           WHERE anp.nurse_id = ${userParam} AND anp.patient_id = ${patientIdSql}
                             AND ${active('anp')}))`,
        params: [user.id],
      };
    }
    return null;
  }
}
