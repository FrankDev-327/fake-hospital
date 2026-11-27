import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { AGE_GROUPS } from '@hospital/contracts';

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

/** Trends can be limited to one ward (its code). */
export const TrendsQuery = z.intersection(
  PeriodQuery,
  z.object({ ward: z.string().trim().min(1).max(20).optional() }),
);
export type TrendsQuery = z.infer<typeof TrendsQuery>;

/** Today in hospital local time, YYYY-MM-DD. */
const localToday = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(new Date());

/** Every date from..to (inclusive), YYYY-MM-DD. Plain calendar dates, no time zone involved. */
function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (
    let t = Date.parse(`${from}T00:00:00Z`);
    t <= Date.parse(`${to}T00:00:00Z`);
    t += 86_400_000
  )
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** Local day of a timestamptz column, as text YYYY-MM-DD. */
const localDayOf = (column: string) =>
  `to_char((${column} AT TIME ZONE '${TIME_ZONE}')::date, 'YYYY-MM-DD')`;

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

  /**
   * Numbers PER DAY for the dashboard charts: admissions, discharges, births by sex, new
   * patients, doses given/skipped/refused; plus admissions by age group over the whole period.
   * ward (code) limits admissions, discharges and age groups to that ward (the last ward of each
   * stay, like the admissions report); births, registrations and doses are hospital wide.
   * Days after today are left out (nothing can have happened yet). Every day is listed, zeros too.
   */
  async trends(q: TrendsQuery) {
    let wardId: string | null = null;
    if (q.ward) {
      const [w] = (await this.dataSource.query(
        `SELECT ward_id FROM wards WHERE code = $1`,
        [q.ward],
      )) as { ward_id: string }[];
      if (!w) throw new BadRequestException({ error: 'unknown_ward' });
      wardId = w.ward_id;
    }
    const params = [q.from, q.to, wardId];
    const wardFilter = `($3::uuid IS NULL OR a.ward_id = $3)`;
    const perDay = (sql: string, args: unknown[] = params) =>
      this.dataSource.query(sql, args) as Promise<
        ({ day: string } & Record<string, number>)[]
      >;

    const [admitted, discharged, births, registrations, doses, ages] =
      await Promise.all([
        perDay(
          `SELECT ${localDayOf('a.admitted_at')} AS day, count(*)::int AS n
             FROM admission_facts a
            WHERE ${inPeriod('a.admitted_at')} AND ${wardFilter}
            GROUP BY 1`,
        ),
        perDay(
          `SELECT ${localDayOf('a.discharged_at')} AS day, count(*)::int AS n
             FROM admission_facts a
            WHERE ${inPeriod('a.discharged_at')} AND ${wardFilter}
            GROUP BY 1`,
        ),
        perDay(
          `SELECT ${localDayOf('born_at')} AS day,
                  count(*) FILTER (WHERE sex = 'female')::int AS female,
                  count(*) FILTER (WHERE sex = 'male')::int AS male
             FROM birth_facts
            WHERE ${inPeriod('born_at')}
            GROUP BY 1`,
          [q.from, q.to],
        ),
        perDay(
          `SELECT ${localDayOf('registered_at')} AS day, count(*)::int AS n
             FROM registration_facts
            WHERE ${inPeriod('registered_at')}
            GROUP BY 1`,
          [q.from, q.to],
        ),
        perDay(
          `SELECT ${localDayOf('administered_at')} AS day,
                  count(*) FILTER (WHERE status = 'given')::int AS given,
                  count(*) FILTER (WHERE status = 'skipped')::int AS skipped,
                  count(*) FILTER (WHERE status = 'refused')::int AS refused
             FROM dose_facts
            WHERE ${inPeriod('administered_at')}
            GROUP BY 1`,
          [q.from, q.to],
        ),
        this.dataSource.query(
          `SELECT g.age_group, count(*)::int AS n
             FROM admission_facts a
             LEFT JOIN admission_age_facts g ON g.admission_id = a.admission_id
            WHERE ${inPeriod('a.admitted_at')} AND ${wardFilter}
            GROUP BY 1`,
          params,
        ) as Promise<{ age_group: string | null; n: number }[]>,
      ]);

    const byDay = <T extends { day: string }>(rows: T[]) =>
      new Map(rows.map((r) => [r.day, r]));
    const [a, d, b, r, ds] = [
      byDay(admitted),
      byDay(discharged),
      byDay(births),
      byDay(registrations),
      byDay(doses),
    ];
    const today = localToday();
    const last = q.to < today ? q.to : today;
    const days = q.from > last ? [] : daysBetween(q.from, last);
    const ageCount = new Map(ages.map((x) => [x.age_group, x.n]));

    return {
      period: { from: q.from, to: q.to },
      ward: q.ward ?? null,
      days: days.map((day) => ({
        day,
        admissions: a.get(day)?.n ?? 0,
        discharges: d.get(day)?.n ?? 0,
        birthsFemale: b.get(day)?.female ?? 0,
        birthsMale: b.get(day)?.male ?? 0,
        newPatients: r.get(day)?.n ?? 0,
        dosesGiven: ds.get(day)?.given ?? 0,
        dosesSkipped: ds.get(day)?.skipped ?? 0,
        dosesRefused: ds.get(day)?.refused ?? 0,
      })),
      ageGroups: AGE_GROUPS.map((group) => ({
        group,
        count: ageCount.get(group) ?? 0,
      })),
      /** admissions without a known age group (before age facts existed, or not arrived yet) */
      ageGroupUnknown: ageCount.get(null) ?? 0,
    };
  }

  /** The 10 most given drugs in the period (doses actually given), by catalog drug. */
  async topMedication(q: PeriodQuery) {
    const rows = (await this.dataSource.query(
      `SELECT medication_id,
              (array_agg(medication_name ORDER BY administered_at DESC))[1] AS name,
              (array_agg(atc_code ORDER BY administered_at DESC))[1] AS atc_code,
              count(*)::int AS n
         FROM dose_facts
        WHERE status = 'given' AND ${inPeriod('administered_at')}
        GROUP BY medication_id
        ORDER BY n DESC, name
        LIMIT 10`,
      [q.from, q.to],
    )) as { medication_id: string; name: string; atc_code: string; n: number }[];
    return {
      period: { from: q.from, to: q.to },
      drugs: rows.map((x) => ({
        medicationId: x.medication_id,
        name: x.name,
        atcCode: x.atc_code,
        dosesGiven: x.n,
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
