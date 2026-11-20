import { group } from 'k6';
import { chance, errorCode, get, ok, pick, post, retryWhileNotCopied } from '../lib/api.js';
import { admissions, chartOpen, prescriptionsBlocked } from '../lib/metrics.js';

const ICD10 = ['I10', 'E78.5', 'J18.9', 'K35.8', 'B34.9', 'F41.1', 'E03.9', 'G43.9'];
const LAB_TESTS = ['718-7', '2951-2', '2823-3'];
const LAB_PANELS = [['718-7', '6690-2', '777-3'], ['2951-2', '2823-3'], ['718-7']];

/**
 * A doctor's working loop. Every iteration opens a chart (the most common thing in a hospital);
 * some go on to a whole visit (encounter, note, diagnosis, lab order, prescription, finish),
 * a few admit to a bed or discharge (the discharge SAGA across services).
 */
export function doctor(data) {
  const d = pick(data.doctors);
  const patientId = pick(d.patients);
  const P = `/patients/${patientId}`;

  group('open chart', () => {
    const started = Date.now();
    const all = [
      get(d.email, `/patients${P}`, 'patient_get'),
      get(d.email, `/clinical${P}/encounters`, 'encounters_list'),
      get(d.email, `/clinical${P}/allergies`, 'allergies_list'),
      get(d.email, `/clinical${P}/vitals`, 'vitals_list'),
      get(d.email, `/clinical${P}/lab-results?testCode=${pick(LAB_TESTS)}`, 'lab_results_series'),
      get(d.email, `/clinical${P}/diagnoses`, 'diagnoses_list'),
      get(d.email, `/medication${P}/prescriptions`, 'prescriptions_list'),
    ];
    all.forEach((r) => ok(r, 'chart read', [200]));
    chartOpen.add(Date.now() - started);
  });

  if (chance(0.35)) visit(d, patientId, data);
  else if (chance(0.06)) admit(d, patientId, data);
  else if (chance(0.06)) discharge(d, patientId);
  else if (chance(0.2)) ok(get(d.email, '/patients/patients/mine', 'patients_mine'), 'my patients', [200]);
}

function visit(d, patientId, data) {
  group('visit', () => {
    const P = `/patients/${patientId}`;
    const enc = post(d.email, `/clinical${P}/encounters`, { type: 'outpatient', reason: 'Load test visit' }, 'encounter_start');
    if (!ok(enc, 'encounter start', [201])) return;
    const E = `${P}/encounters/${enc.json('id')}`;

    // a visit can't be finished with unsigned notes: write, then sign
    const note = post(d.email, `/clinical${E}/notes`, { type: 'soap', body: 'S: feels better. O: stable. A: improving. P: continue.' }, 'note_write');
    if (ok(note, 'note', [201])) ok(post(d.email, `/clinical${P}/notes/${note.json('id')}/sign`, {}, 'note_sign'), 'note sign', [200]);
    ok(post(d.email, `/clinical${E}/diagnoses`, { icd10Code: pick(ICD10), rank: 'primary' }, 'diagnosis_add'), 'diagnosis', [201]);
    if (chance(0.5)) {
      const priority = chance(0.1) ? 'urgent' : 'routine';
      ok(post(d.email, `/clinical${E}/lab-orders`, { tests: pick(LAB_PANELS), priority }, 'lab_order'), 'lab order', [201]);
    }
    if (chance(0.4) && data.meds.length) {
      // 409/422 = the prescribing checks stopped it (allergy, stale allergy data): expected.
      // encounter_not_open with status null = medication hasn't got the visit event yet: retry.
      const body = {
        encounterId: enc.json('id'),
        medicationId: pick(data.meds).id,
        doseAmount: 500,
        doseUnit: 'mg',
        route: 'oral',
        intervalHours: 8,
        acknowledgeWarnings: true,
      };
      const res = retryWhileNotCopied(
        () => post(d.email, `/medication${P}/prescriptions`, body, 'prescribe', { expected: [201, 409, 422] }),
        (r) => errorCode(r) === 'encounter_not_open' && r.json('status') === null,
      );
      if (res.status !== 201) prescriptionsBlocked.add(1, { reason: errorCode(res) || String(res.status) });
    }
    ok(post(d.email, `/clinical${E}/finish`, {}, 'encounter_finish'), 'finish', [200, 201]);
  });
}

/** Inpatient encounter + a free bed. 409 = bed taken first (two doctors racing) or patient already admitted. */
function admit(d, patientId, data) {
  group('admit', () => {
    const board = get(d.email, `/admissions/wards/${data.wardId}/beds`, 'bed_board');
    if (!ok(board, 'bed board', [200])) return;
    const free = board.json('beds').filter((b) => b.state === 'free');
    if (!free.length) return;
    const P = `/patients/${patientId}`;
    const enc = post(d.email, `/clinical${P}/encounters`, { type: 'inpatient', reason: 'Load test admission' }, 'encounter_start');
    if (!ok(enc, 'inpatient encounter', [201])) return;
    // needs_open_inpatient_visit with encounter null = admissions hasn't got the visit event yet: retry
    const res = retryWhileNotCopied(
      () =>
        post(d.email, `/admissions${P}/admissions`, { encounterId: enc.json('id'), bedId: pick(free).bedId }, 'admit', {
          expected: [201, 409],
        }),
      (r) => errorCode(r) === 'needs_open_inpatient_visit' && r.json('encounter') === null,
    );
    // admitted / bed_occupied (another doctor was faster) / patient_already_admitted
    admissions.add(1, { result: res.status === 201 ? 'admitted' : errorCode(res) || String(res.status) });
  });
}

/** Starts the discharge saga (202) for an active admission of this patient, if there is one. */
function discharge(d, patientId) {
  group('discharge', () => {
    const P = `/patients/${patientId}`;
    const list = get(d.email, `/admissions${P}/admissions`, 'admissions_list');
    if (!ok(list, 'admissions list', [200])) return;
    const active = (list.json('items') || []).find((a) => a.status === 'active');
    if (!active) return;
    const res = post(d.email, `/admissions${P}/admissions/${active.id}/discharge`, {}, 'discharge', {
      expected: [202, 409],
    });
    ok(res, 'discharge', [202, 409]);
  });
}
