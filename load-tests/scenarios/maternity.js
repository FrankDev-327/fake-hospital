import { check, group, sleep } from 'k6';
import { chance, errorCode, get, ok, pick, post, retryWhileNotCopied } from '../lib/api.js';
import { birthReady, birthsRegistered, labors, newbornChartDenied } from '../lib/metrics.js';

const READY_WAIT_MS = 20_000;

/**
 * The delivery ward, start to end, as it happens:
 *   1. the obstetrician opens the mother's inpatient visit, her nurse admits her to a DELIVERY bed
 *   2. the nurse marks her in labor (she must show up in the "in labor" list)
 *   3. 5%: false alarm, labor cancelled. Otherwise the baby is born: the NURSE registers it into a
 *      free nursery cot, a pediatrician as the baby's doctor, the obstetrician in the team
 *      (4%: twins, a second birth in the same delivery)
 *   4. the birth saga (patients, identity, clinical) must be "ready" within seconds
 *   5. the nurse opens the baby's chart: she works for the OBSTETRICIAN, not the pediatrician,
 *      so she sees it only through the delivery team's first-hour access. Then Apgar, weight,
 *      length into the baby's visit, and the mother moves to a maternity bed
 *   6. the pediatrician discharges the baby, the obstetrician the mother (frees the beds)
 */
export function maternity(data) {
  const M = data.maternity;
  const d = pick(M.obstetricians);
  const ped = pick(M.pediatricians);
  const motherId = pick(d.mothers);
  const P = `/patients/${motherId}`;

  group('labor and birth', () => {
    // 1. admission to a delivery bed
    const board = get(d.nurse, `/admissions/wards/${M.wards.delivery}/beds`, 'bed_board');
    if (!ok(board, 'delivery board', [200])) return;
    const free = board.json('beds').filter((b) => b.state === 'free');
    if (!free.length) return;
    const enc = post(d.email, `/clinical${P}/encounters`, { type: 'inpatient', reason: 'Labor' }, 'encounter_start');
    if (!ok(enc, 'mother visit', [201])) return;
    const admit = retryWhileNotCopied(
      () => post(d.nurse, `/admissions${P}/admissions`, { encounterId: enc.json('id'), bedId: pick(free).bedId }, 'admit', { expected: [201, 409] }),
      (r) => errorCode(r) === 'needs_open_inpatient_visit' && r.json('encounter') === null,
    );
    if (admit.status !== 201) {
      labors.add(1, { result: 'mother_busy' });
      post(d.email, `/clinical${P}/encounters/${enc.json('id')}/cancel`, {}, 'encounter_cancel', { expected: [200, 409] });
      return;
    }
    const motherAdmissionId = admit.json('id');

    // 2. in labor, and visible in the ward's list
    const labor = post(d.nurse, `/admissions${P}/deliveries`, {}, 'labor_start', { expected: [201, 409] });
    if (!ok(labor, 'labor start', [201])) return;
    labors.add(1, { result: 'started' });
    const deliveryId = labor.json('id');
    const list = get(d.nurse, '/admissions/deliveries?status=in_labor', 'labor_list');
    check(list, {
      'in labor list: 200': (r) => r.status === 200,
      'mother is in the in-labor list': (r) => r.status === 200 && (r.json('items') || []).some((x) => x.id === deliveryId),
    });
    sleep(1 + Math.random() * 2);

    // 3. false alarm
    if (chance(0.05)) {
      ok(post(d.nurse, `/admissions/deliveries/${deliveryId}/cancel`, { reason: 'False labor' }, 'labor_cancel'), 'labor cancel', [200]);
      labors.add(1, { result: 'cancelled' });
      discharge(d.email, P, motherAdmissionId);
      return;
    }

    const babies = [born(d, ped, M, deliveryId)];
    if (chance(0.04)) babies.push(born(d, ped, M, deliveryId));

    // 4-5. ready, then the nurse's first look at each baby
    for (const baby of babies.filter(Boolean)) {
      if (!waitReady(d.nurse, deliveryId, baby.babyPatientId)) continue;
      firstLook(d.nurse, baby.babyPatientId, motherId);
    }

    // the mother moves to a maternity bed (tracked as a bed stay)
    const mat = get(d.nurse, `/admissions/wards/${M.wards.maternity}/beds`, 'bed_board');
    const matFree = ok(mat, 'maternity board', [200]) ? mat.json('beds').filter((b) => b.state === 'free') : [];
    if (matFree.length) {
      ok(
        post(d.nurse, `/admissions${P}/admissions/${motherAdmissionId}/transfer`, { bedId: pick(matFree).bedId, reason: 'after birth' }, 'transfer', {
          expected: [200, 409],
        }),
        'mother to maternity',
        [200, 409],
      );
    }
    sleep(1);

    // 6. home (frees cots and beds for the next ones)
    for (const baby of babies.filter(Boolean)) discharge(ped.email, `/patients/${baby.babyPatientId}`, baby.babyAdmissionId);
    discharge(d.email, P, motherAdmissionId);
  });
}

/** The nurse registers a birth into a free cot (one more try if another nurse took it first). */
function born(d, ped, M, deliveryId) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const nursery = get(d.nurse, `/admissions/wards/${M.wards.nursery}/beds`, 'bed_board');
    if (!ok(nursery, 'nursery board', [200])) return null;
    const cots = nursery.json('beds').filter((b) => b.state === 'free');
    if (!cots.length) {
      birthsRegistered.add(1, { result: 'no_free_cot' });
      return null;
    }
    const res = post(
      d.nurse,
      `/admissions/deliveries/${deliveryId}/births`,
      { sex: pick(['female', 'male']), cotBedId: pick(cots).bedId, primaryDoctorId: ped.id, team: { doctorIds: [d.id], nurseIds: [] } },
      'birth_register',
      { expected: [202, 409] },
    );
    if (res.status === 202) return { babyPatientId: res.json('babyPatientId'), babyAdmissionId: res.json('babyAdmissionId'), at: Date.now() };
    if (errorCode(res) !== 'cot_occupied') {
      ok(res, 'birth register', [202]);
      return null;
    }
  }
  birthsRegistered.add(1, { result: 'cot_occupied' });
  return null;
}

/** Polls the delivery until this baby's saga is done (record + access + visit). */
function waitReady(email, deliveryId, babyPatientId) {
  const started = Date.now();
  while (Date.now() - started < READY_WAIT_MS) {
    const res = get(email, `/admissions/deliveries/${deliveryId}`, 'delivery_get');
    const b = res.status === 200 ? (res.json('births') || []).find((x) => x.babyPatientId === babyPatientId) : null;
    if (b && b.status === 'ready') {
      birthReady.add(Date.now() - started);
      birthsRegistered.add(1, { result: 'ready' });
      return true;
    }
    if (b && b.status === 'failed') break;
    sleep(0.3);
  }
  birthsRegistered.add(1, { result: 'not_ready' });
  return false;
}

/**
 * The nurse opens the newborn's chart (her delivery-team access: the access copies may be a
 * moment behind "ready", so up to ~3 s of 404s are allowed), checks the record and the link to
 * the mother, and enters Apgar 1/5 min, weight and length in the baby's visit.
 */
function firstLook(nurse, babyId, motherId) {
  const B = `/patients/${babyId}`;
  let chart;
  for (let i = 0; i < 10; i++) {
    chart = get(nurse, `/patients${B}`, 'newborn_get', { expected: [200, 404] });
    if (chart.status === 200) break;
    sleep(0.3);
  }
  if (chart.status !== 200) {
    newbornChartDenied.add(1);
    return;
  }
  check(chart, {
    'newborn has no first name yet': (r) => r.json('firstName') === null,
    'newborn has its birth time': (r) => !!r.json('bornAt'),
    'newborn has no OIB': (r) => r.json('oib') === null,
  });
  const rel = get(nurse, `/patients${B}/relations`, 'newborn_relations');
  check(rel, {
    'relations: 200': (r) => r.status === 200,
    'newborn is linked to the mother': (r) =>
      r.status === 200 && (r.json('items') || []).some((x) => x.relation === 'mother' && x.patientId === motherId),
  });

  const encs = get(nurse, `/clinical${B}/encounters`, 'encounters_list', { expected: [200, 404] });
  if (encs.status !== 200) {
    newbornChartDenied.add(1);
    return;
  }
  const visit = (encs.json('items') || []).find((e) => e.status === 'in_progress');
  if (!visit) return;
  const readings = [
    { type: 'apgar_1', value: 7 + Math.floor(Math.random() * 3) },
    { type: 'apgar_5', value: 8 + Math.floor(Math.random() * 3) },
    { type: 'weight', value: Number((2.6 + Math.random() * 1.6).toFixed(2)) },
    { type: 'height', value: 46 + Math.floor(Math.random() * 8) },
  ];
  ok(post(nurse, `/clinical${B}/encounters/${visit.id}/vitals`, { readings }, 'newborn_vitals'), 'apgar and measurements', [201]);
}

/** Starts the discharge saga (202). 409 = already discharging / not active (fine). */
function discharge(email, P, admissionId) {
  ok(post(email, `/admissions${P}/admissions/${admissionId}/discharge`, {}, 'discharge', { expected: [202, 409] }), 'discharge', [202, 409]);
}
