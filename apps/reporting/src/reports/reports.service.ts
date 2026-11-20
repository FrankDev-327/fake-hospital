import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { z } from 'zod';

export const TIME_ZONE = 'Europe/Zagreb';
/** Counts below this are shown as "<5": a rare diagnosis in a small window could point to one person. */
export const MIN_CELL = 5;
const MAX_DAYS = 366;

const date = z.iso.date();
export const PeriodQuery = z
  .object({ from: date, to: date })
  .refine((q) => q.to >= q.from, 'to before from')
  .refine(
    (q) => (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 <= MAX_DAYS,
    `at most ${MAX_DAYS} days`,
  );
export type PeriodQuery = z.infer<typeof PeriodQuery>;

/** count < 5 -> "<5" (and no exact number anywhere in the response). */
export const suppress = (count: number): number | '<5' =>
  count < MIN_CELL ? '<5' : count;

/**
 * SQL condition "column is inside the period": [from 00:00, to+1 00:00) in hospital local time.
 * Always uses $1 = from and $2 = to.
 */
const inPeriod = (column: string) =>
  `${column} >= ($1::date)::timestamp AT TIME ZONE '${TIME_ZONE}'` +
  ` AND ${column} < ($2::date + 1)::timestamp AT TIME ZONE '${TIME_ZONE}'`;

/**
 * Hospital reports, computed only from this service's own read model. The clinical databases are
 * never touched, however heavy the report.
 */
@Injectable()
export class ReportsService {
  constructor(private readonly dataSource: DataSource) {}

  /** Right now: beds in service, occupied, rate per ward. */
  async occupancy() {
    const rows = (await this.dataSource.query(
      `SELECT w.ward_id, w.code, w.name, w.active_beds,
              count(a.admission_id) FILTER (WHERE a.status IN ('active', 'discharging'))::int AS occupied
         FROM wards w
         LEFT JOIN admission_facts a ON a.ward_id = w.ward_id
        GROUP BY w.ward_id
        ORDER BY w.code`,
    )) as {
      ward_id: string;
      code: string;
      name: string;
      active_beds: number;
      occupied: number;
    }[];
    const totalBeds = rows.reduce((s, r) => s + r.active_beds, 0);
    const totalOccupied = rows.reduce((s, r) => s + r.occupied, 0);
    return {
      wards: rows.map((r) => ({
        wardId: r.ward_id,
        code: r.code,
        name: r.name,
        bedsInService: r.active_beds,
        occupied: r.occupied,
        occupancyRate: r.active_beds
          ? Math.round((r.occupied / r.active_beds) * 1000) / 10
          : null,
      })),
      total: {
        bedsInService: totalBeds,
        occupied: totalOccupied,
        occupancyRate: totalBeds
          ? Math.round((totalOccupied / totalBeds) * 1000) / 10
          : null,
      },
    };
  }

  /** Per ward in a period: admissions, discharges, average length of stay (discharged ones). */
  async admissionFlow(q: PeriodQuery) {
    const rows = (await this.dataSource.query(
      `SELECT w.code, w.name,
              count(*) FILTER (WHERE ${inPeriod('a.admitted_at')})::int AS admissions,
              count(*) FILTER (WHERE ${inPeriod('a.discharged_at')})::int AS discharges,
              round(avg(extract(epoch FROM a.discharged_at - a.admitted_at) / 86400)
                    FILTER (WHERE ${inPeriod('a.discharged_at')})::numeric, 1)
                AS avg_length_of_stay_days
         FROM admission_facts a
         JOIN wards w ON w.ward_id = a.ward_id
        GROUP BY w.ward_id
        ORDER BY w.code`,
      [q.from, q.to],
    )) as {
      code: string;
      name: string;
      admissions: number;
      discharges: number;
      avg_length_of_stay_days: string | null;
    }[];
    return {
      period: q,
      wards: rows.map((r) => ({
        code: r.code,
        name: r.name,
        admissions: r.admissions,
        discharges: r.discharges,
        avgLengthOfStayDays:
          r.avg_length_of_stay_days === null
            ? null
            : Number(r.avg_length_of_stay_days),
      })),
    };
  }

  /** Per doctor: booked/completed/no-show/cancelled and the no-show rate (of those that took place). */
  async appointments(q: PeriodQuery, doctorId: string | null) {
    const rows = (await this.dataSource.query(
      `SELECT doctor_id,
              count(*) FILTER (WHERE status = 'booked')::int AS booked,
              count(*) FILTER (WHERE status = 'completed')::int AS completed,
              count(*) FILTER (WHERE status = 'no_show')::int AS no_show,
              count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled
         FROM appointment_facts
        WHERE ${inPeriod('starts_at')}
          AND ($3::uuid IS NULL OR doctor_id = $3)
        GROUP BY doctor_id
        ORDER BY doctor_id`,
      [q.from, q.to, doctorId],
    )) as {
      doctor_id: string;
      booked: number;
      completed: number;
      no_show: number;
      cancelled: number;
    }[];
    return {
      period: q,
      doctors: rows.map((r) => ({
        doctorId: r.doctor_id,
        booked: r.booked,
        completed: r.completed,
        noShow: r.no_show,
        cancelled: r.cancelled,
        noShowRate:
          r.completed + r.no_show
            ? Math.round((r.no_show / (r.completed + r.no_show)) * 1000) / 10
            : null,
      })),
    };
  }

  /**
   * Diagnoses made in the period, by ICD-10 code. Only the CURRENT version of each diagnosis
   * (not replaced by a revision) and not entered in error. Small counts suppressed.
   */
  async diagnoses(q: PeriodQuery) {
    const rows = (await this.dataSource.query(
      `SELECT d.icd10_code, count(*)::int AS n
         FROM diagnosis_facts d
        WHERE ${inPeriod('d.diagnosed_at')}
          AND d.status IN ('provisional', 'confirmed', 'resolved')
          AND NOT EXISTS (SELECT 1 FROM diagnosis_facts r WHERE r.replaces_id = d.diagnosis_id)
        GROUP BY d.icd10_code
        ORDER BY n DESC, d.icd10_code`,
      [q.from, q.to],
    )) as { icd10_code: string; n: number }[];
    return {
      period: q,
      note: `counts below ${MIN_CELL} are shown as "<5"`,
      codes: rows.map((r) => ({
        icd10Code: r.icd10_code,
        count: suppress(r.n),
      })),
    };
  }

  /** Critical lab results per local day and test (how often the lab has to raise the alarm). */
  async criticalResults(q: PeriodQuery) {
    const rows = (await this.dataSource.query(
      `SELECT (flagged_at AT TIME ZONE '${TIME_ZONE}')::date AS day, test_code, count(*)::int AS n
         FROM critical_result_facts
        WHERE ${inPeriod('flagged_at')}
        GROUP BY 1, 2
        ORDER BY 1, 2`,
      [q.from, q.to],
    )) as { day: string; test_code: string; n: number }[];
    return {
      period: q,
      days: rows.map((r) => ({
        day: r.day,
        testCode: r.test_code,
        count: r.n,
      })),
    };
  }
}
