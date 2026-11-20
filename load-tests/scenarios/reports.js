import { get, ok, pick } from '../lib/api.js';

const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

/** Management reports (read model, no patient data): occupancy, flow, diagnoses. */
export function reports(data) {
  const d = pick(data.doctors).email;
  const period = `from=${day(-30)}&to=${day(0)}`;
  ok(get(d, '/reporting/reports/occupancy', 'report_occupancy'), 'occupancy', [200]);
  ok(get(d, `/reporting/reports/admissions?${period}`, 'report_admissions'), 'admissions report', [200]);
  ok(get(d, `/reporting/reports/diagnoses?${period}`, 'report_diagnoses'), 'diagnoses report', [200]);
}
