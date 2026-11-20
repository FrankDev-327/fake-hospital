import { group } from 'k6';
import { chance, get, newId, ok, pick, post } from '../lib/api.js';
import { dosesRecorded } from '../lib/metrics.js';

const rnd = (min, max, digits = 0) => Number((min + Math.random() * (max - min)).toFixed(digits));

/**
 * A nurse's loop on the ward: the patient list, a vitals round on a patient with an open
 * visit, and giving doses. Nurses see the patients of the doctor they work with (access rule).
 */
export function nurse(data) {
  const d = pick(data.doctors);
  const email = d.nurse;
  const patientId = pick(d.patients);
  const P = `/patients/${patientId}`;

  if (chance(0.3)) ok(get(email, '/patients/patients/mine', 'patients_mine'), 'my patients', [200]);

  group('vitals round', () => {
    const encs = get(email, `/clinical${P}/encounters`, 'encounters_list');
    if (!ok(encs, 'encounters', [200])) return;
    const open = (encs.json('items') || []).find((e) => e.status === 'in_progress');
    if (!open) return;
    const readings = [
      { type: 'bp', value: rnd(100, 160), value2: rnd(60, 95) },
      { type: 'pulse', value: rnd(55, 110) },
      { type: 'temperature', value: rnd(36, 38.5, 1) },
      { type: 'spo2', value: rnd(90, 100) },
    ];
    // 409 encounter_closed = the doctor finished the visit between the list and this save (a real race)
    ok(
      post(email, `/clinical${P}/encounters/${open.id}/vitals`, { readings }, 'vitals_record', { expected: [201, 409] }),
      'vitals',
      [201, 409],
    );
  });

  if (chance(0.5)) {
    group('give dose', () => {
      const list = get(email, `/medication${P}/prescriptions`, 'prescriptions_list');
      if (!ok(list, 'prescriptions', [200])) return;
      const rx = (list.json('items') || []).filter((p) => !p.asNeeded);
      if (!rx.length) return;
      const p = pick(rx);
      const key = newId();
      const body = {
        idempotencyKey: key,
        status: 'given',
        doseAmount: Number(p.doseAmount),
        doseUnit: p.doseUnit,
        // in the test doses come faster than the schedule: the nurse confirms with a note
        confirmEarlyDose: true,
        note: 'Load test dose',
      };
      const res = post(email, `/medication${P}/prescriptions/${p.id}/administrations`, body, 'dose_record', {
        expected: [201, 409, 422],
      });
      dosesRecorded.add(1, { result: String(res.status) });
      // the device retries the same tap (lost response): must be the SAME dose, never a second
      if (res.status === 201 && chance(0.1)) {
        const again = post(email, `/medication${P}/prescriptions/${p.id}/administrations`, body, 'dose_retry', {
          expected: [200, 201],
        });
        ok(again, 'dose retry is idempotent', [200, 201]);
        if (again.status < 300 && again.json('id') !== res.json('id')) dosesRecorded.add(1, { result: 'DUPLICATE' });
      }
    });
  }
}
