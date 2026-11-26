import http from 'k6/http';
import { sleep } from 'k6';
import { jUnit, textSummary } from './lib/vendor/k6-summary.js';
import { htmlReport } from './lib/vendor/k6-reporter.js';
import { buildHospital } from './lib/setup.js';
import { featuresNotOk } from './lib/metrics.js';
import { doctor } from './scenarios/doctor.js';
import { lab } from './scenarios/lab.js';
import { maternity } from './scenarios/maternity.js';
import { nurse } from './scenarios/nurse.js';
import { reception } from './scenarios/reception.js';
import { reports } from './scenarios/reports.js';

export { doctor, lab, maternity, nurse, reception, reports };

/**
 * fake-hospital load test: 45 minutes (DURATION env, whole minutes), a normal working day
 * squeezed together, every role at the same time, everything through the gateway:
 *
 *   doctor     3 iterations/s  open chart (7 reads); 35% a whole visit (encounter, note,
 *                              diagnosis, lab order, prescription, finish); a few admissions
 *                              and discharges (the saga across 4 services)
 *   nurse      4/s             vitals rounds, giving doses (+ retried taps: must not duplicate)
 *   reception  3/s             name search (pg_trgm), registration, booking (slot races),
 *                              visitor desk
 *   lab        1/s             collect samples, enter results (2% critical potassium)
 *   reports    1 every 5 s     occupancy, flow, diagnoses (read model)
 *   maternity  1 every 10 s    admit to a delivery bed, in labor, birth into a cot (the BIRTH
 *                              saga across 4 services), the nurse's first look at the baby
 *                              (delivery-team access), Apgar, mother to maternity, discharges
 *
 * Shape: 3 min warm up, steady, 2 min wind down. The failure tests (chaos/) run DURING the
 * steady part; the thresholds are what must still hold while they do.
 */

const DURATION = __ENV.DURATION || '45m';
const STEADY = Math.max(1, parseInt(DURATION, 10) - 5);

const role = (exec, rate, timeUnit, vus) => ({
  executor: 'ramping-arrival-rate',
  exec,
  startRate: 0,
  timeUnit,
  preAllocatedVUs: vus,
  maxVUs: vus * 4,
  stages: [
    { duration: '3m', target: rate },
    { duration: `${STEADY}m`, target: rate },
    { duration: '2m', target: 0 },
  ],
});

export const options = {
  setupTimeout: '25m', // includes waiting for the whole stack to be up
  teardownTimeout: '2m',
  scenarios: {
    doctor: role('doctor', 3, '1s', 30),
    nurse: role('nurse', 4, '1s', 20),
    reception: role('reception', 3, '1s', 15),
    lab: role('lab', 1, '1s', 5),
    reports: role('reports', 1, '5s', 2),
    maternity: role('maternity', 1, '10s', 10),
  },
  thresholds: {
    // business answers (409/422) are marked expected per request; anything else is a failure
    http_req_failed: ['rate<0.01'],
    server_errors: ['rate<0.005'],
    http_req_duration: ['p(95)<800', 'p(99)<2000'],
    'http_req_duration{name:patient_search}': ['p(95)<500'],
    'http_req_duration{name:patient_get}': ['p(95)<300'],
    'http_req_duration{name:prescribe}': ['p(95)<1000'],
    'http_req_duration{name:auth_login}': ['p(95)<1000'],
    chart_open_duration: ['p(95)<2000'],
    // a retried tap must never create a second dose
    'doses_recorded{result:DUPLICATE}': ['count==0'],
    features_not_ok_after_load: ['value==0'],
    // births: the saga finishes, fast, and the delivery nurse can always see the baby
    'births_registered{result:not_ready}': ['count==0'],
    birth_ready_duration: ['p(95)<5000'],
    'http_req_duration{name:birth_register}': ['p(95)<1000'],
    newborn_chart_denied: ['count==0'],
    checks: ['rate>0.98'],
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

const BASE = (__ENV.API_URL || 'http://localhost:3000/api').replace(/\/api$/, '');

/**
 * Like fake-alzura, the load starts only when everything else is up. Without healthcheck
 * conditions in compose: k6 itself polls the gateway's /status until every feature is "ok"
 * (all services ready behind it), at most 15 min, then builds the test hospital.
 */
function waitForStack() {
  const until = Date.now() + 15 * 60_000;
  for (;;) {
    const res = http.get(`${BASE}/status`, { tags: { name: 'wait_status' }, timeout: '5s' });
    const features = res.status === 200 ? res.json('features') : null;
    const notOk = features ? Object.entries(features).filter(([, v]) => v !== 'ok') : [['gateway', 'down']];
    if (!notOk.length) {
      console.log('stack is up, starting the load test');
      return;
    }
    if (Date.now() > until) throw new Error(`stack not up after 15 min: ${JSON.stringify(notOk)}`);
    console.log(`waiting for: ${notOk.map(([k, v]) => `${k}=${v}`).join(' ')}`);
    sleep(10);
  }
}

export function setup() {
  waitForStack();
  return buildHospital();
}

/** After the load: every feature on the gateway's status page must be back to "ok". */
export function teardown() {
  const res = http.get(`${BASE}/status`, { tags: { name: 'status' } });
  const features = res.status === 200 ? res.json('features') : {};
  const bad = Object.entries(features).filter(([, state]) => state !== 'ok');
  if (bad.length) console.warn(`features not ok after the load: ${JSON.stringify(bad)}`);
  featuresNotOk.add(res.status === 200 ? bad.length : 99);
}

export function handleSummary(data) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return {
    stdout: textSummary(data, { indent: ' ', enableColors: true }),
    [`/results/k6-${stamp}.html`]: htmlReport(data, { title: `fake-hospital load test ${stamp}` }),
    [`/results/k6-${stamp}.json`]: JSON.stringify(data, null, 2),
    [`/results/k6-${stamp}.xml`]: jUnit(data),
  };
}
