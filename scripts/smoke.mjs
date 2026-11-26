// End-to-end smoke test through the gateway (first Docker run). Node 20+, no dependencies.
//   node scripts/smoke.mjs        (HOSPITAL_API_URL, LOAD_ADMIN_EMAIL, LOAD_ADMIN_PASSWORD from env/.env)
// Prints one line per step; exit code 1 if any step failed.
const API = process.env.HOSPITAL_API_URL ?? 'http://localhost:3000/api';
const PW = 'Smoke-test-password-1';
const run = Date.now().toString(36);
let failures = 0;
const tokens = {};

async function call(who, method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(tokens[who] ? { Authorization: `Bearer ${tokens[who]}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json };
}
async function step(name, fn) {
  try { await fn(); console.log(`ok    ${name}`); }
  catch (e) { failures++; console.log(`FAIL  ${name}: ${e.message}`); }
}
const expect = (r, ...statuses) => {
  if (!statuses.includes(r.status)) throw new Error(`got ${r.status} ${JSON.stringify(r.json)?.slice(0, 200)}`);
  return r.json;
};
const login = async (who, email, password = PW) =>
  (tokens[who] = expect(await call(null, 'POST', '/identity/auth/login', { email, password }), 200).accessToken);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function eventually(fn, ms = 20_000) {
  const until = Date.now() + ms;
  for (;;) {
    try { return await fn(); } catch (e) { if (Date.now() > until) throw e; await sleep(1000); }
  }
}

const S = {};
await step('admin login', () => login('admin', process.env.LOAD_ADMIN_EMAIL, process.env.LOAD_ADMIN_PASSWORD));
await step('department + staff', async () => {
  S.dep = expect(await call('admin', 'POST', '/identity/departments', { code: `SM${run}`.toUpperCase().slice(0, 20), name: 'Smoke' }), 201);
  for (const role of ['doctor', 'nurse', 'receptionist', 'lab_tech']) {
    for (const n of role === 'doctor' ? [1, 2] : [1]) {
      const clinical = role === 'doctor' || role === 'nurse';
      S[`${role}${n}`] = expect(await call('admin', 'POST', '/identity/staff', {
        role, firstName: 'Smoke', lastName: `${role}${n}`, email: `smoke-${role}${n}-${run}@smoke.test`, password: PW,
        departmentId: clinical ? S.dep.id : null, licenseNumber: clinical ? `SM-${run}-${role}${n}` : null,
      }), 201);
      await login(`${role}${n}`, S[`${role}${n}`].email);
    }
  }
  expect(await call('admin', 'POST', '/identity/assignments/doctor-nurse', { doctorId: S.doctor1.id, nurseId: S.nurse1.id }), 201);
});
await step('register patient + assign doctor', async () => {
  S.patient = expect(await call('receptionist1', 'POST', '/patients/patients', { firstName: 'Smoke', lastName: `Patient${run}`, dateOfBirth: '1970-05-05', sex: 'female' }), 201);
  // identity learns about the patient from an event (well under a second): retry "unknown_patient"
  await eventually(async () =>
    expect(await call('admin', 'POST', '/identity/assignments/doctor-patient', { patientId: S.patient.id, doctorId: S.doctor1.id, kind: 'primary' }), 201));
});
const P = () => `/patients/${S.patient.id}`;
await step('search finds the patient (pg_trgm)', () =>
  eventually(async () => {
    const r = expect(await call('receptionist1', 'GET', `/patients/patients/search?q=Patient${run}`), 200);
    if (!r.items.some((i) => i.id === S.patient.id)) throw new Error('not found');
  }));
await step('doctor sees the chart (access copy via events)', () => eventually(async () => expect(await call('doctor1', 'GET', `/clinical${P()}/allergies`), 200)));
await step('other doctor gets 404 (not 403)', async () => expect(await call('doctor2', 'GET', `/clinical${P()}/allergies`), 404));
await step('break-the-glass gives access', async () => {
  expect(await call('doctor2', 'POST', '/identity/break-glass', { patientId: S.patient.id, reason: 'Smoke test emergency access' }), 201);
  await eventually(async () => expect(await call('doctor2', 'GET', `/clinical${P()}/allergies`), 200));
});
await step('encounter, allergy, note, diagnosis', async () => {
  S.enc = expect(await call('doctor1', 'POST', `/clinical${P()}/encounters`, { type: 'inpatient', reason: 'Smoke' }), 201);
  expect(await call('doctor1', 'POST', `/clinical${P()}/allergies`, { substance: 'Ibuprofen', atcCode: 'M01AE', severity: 'severe' }), 201);
  const note = expect(await call('doctor1', 'POST', `/clinical${P()}/encounters/${S.enc.id}/notes`, { type: 'soap', body: 'Smoke note' }), 201);
  expect(await call('doctor1', 'POST', `/clinical${P()}/notes/${note.id}/sign`, {}), 200);
  expect(await call('doctor1', 'POST', `/clinical${P()}/encounters/${S.enc.id}/diagnoses`, { icd10Code: 'J18.9', rank: 'primary' }), 201);
});
await step('nurse records vitals', async () =>
  expect(await call('nurse1', 'POST', `/clinical${P()}/encounters/${S.enc.id}/vitals`, { readings: [{ type: 'bp', value: 130, value2: 80 }, { type: 'spo2', value: 97 }] }), 201));
await step('allergy blocks ibuprofen (409), paracetamol passes', async () => {
  const meds = async (q) => expect(await call('doctor1', 'GET', `/medication/medications?q=${q}`), 200)[0];
  const rx = (m) => ({ encounterId: S.enc.id, medicationId: m.id, doseAmount: 400, doseUnit: 'mg', route: 'oral', intervalHours: 8, acknowledgeWarnings: true });
  await eventually(async () => expect(await call('doctor1', 'POST', `/medication${P()}/prescriptions`, rx(await meds('Ibuprofen'))), 409));
  S.rx = expect(await call('doctor1', 'POST', `/medication${P()}/prescriptions`, { ...rx(await meds('Paracetamol')), doseAmount: 500 }), 201).prescription;
});
await step('dose given; same tap again = same dose', async () => {
  const body = { idempotencyKey: crypto.randomUUID(), status: 'given', doseAmount: 500, doseUnit: 'mg', confirmEarlyDose: true, note: 'Smoke dose' };
  const a = expect(await call('nurse1', 'POST', `/medication${P()}/prescriptions/${S.rx.id}/administrations`, body), 201);
  const b = expect(await call('nurse1', 'POST', `/medication${P()}/prescriptions/${S.rx.id}/administrations`, body), 200, 201);
  if (a.id !== b.id) throw new Error('second dose created');
});
await step('lab: order, collect, critical result, acknowledge', async () => {
  const order = expect(await call('doctor1', 'POST', `/clinical${P()}/encounters/${S.enc.id}/lab-orders`, { tests: ['2823-3'] }), 201);
  expect(await call('lab_tech1', 'POST', `/clinical/lab/orders/${order.id}/collect`, {}), 200, 201);
  expect(await call('lab_tech1', 'POST', `/clinical/lab/orders/${order.id}/results`, { results: [{ testCode: '2823-3', value: 6.9 }] }), 200, 201);
  const res = expect(await call('doctor1', 'GET', `/clinical${P()}/lab-results?testCode=2823-3`), 200).items[0];
  expect(await call('doctor1', 'POST', `/clinical${P()}/lab-results/${res.id}/acknowledge`, {}), 200, 201);
});
await step('admit to a bed, discharge saga completes', async () => {
  const ward = expect(await call('admin', 'POST', '/admissions/wards', { code: `SM${run}`.toUpperCase().slice(0, 20), name: 'Smoke ward' }), 201);
  const room = expect(await call('admin', 'POST', `/admissions/wards/${ward.id}/rooms`, { code: '1' }), 201);
  const bed = expect(await call('admin', 'POST', `/admissions/rooms/${room.id}/beds`, { code: 'A' }), 201);
  const adm = await eventually(async () => expect(await call('doctor1', 'POST', `/admissions${P()}/admissions`, { encounterId: S.enc.id, bedId: bed.id }), 201));
  expect(await call('doctor1', 'POST', `/admissions${P()}/admissions/${adm.id}/discharge`, {}), 202);
  await eventually(async () => {
    const a = expect(await call('doctor1', 'GET', `/admissions${P()}/admissions/${adm.id}`), 200);
    if (a.status !== 'discharged') throw new Error(`status ${a.status}`);
  }, 60_000);
});
await step('appointment: book, same slot again = 409', async () => {
  const day = (o) => new Date(Date.now() + o * 86_400_000).toISOString().slice(0, 10);
  for (let weekday = 1; weekday <= 7; weekday++)
    expect(await call('admin', 'POST', `/admissions/doctors/${S.doctor1.id}/availability`, { weekday, startTime: '08:00', endTime: '12:00', slotMinutes: 30, validFrom: day(0) }), 201);
  const slot = (await eventually(async () => expect(await call('receptionist1', 'GET', `/admissions/doctors/${S.doctor1.id}/free-slots?from=${day(1)}&to=${day(3)}`), 200).slots[0])).startsAt;
  const body = { patientId: S.patient.id, doctorId: S.doctor1.id, startsAt: slot, visitType: 'follow_up' };
  expect(await call('receptionist1', 'POST', '/admissions/appointments', body), 201);
  expect(await call('receptionist1', 'POST', '/admissions/appointments', body), 409);
});
await step('reports answer', async () => expect(await call('doctor1', 'GET', '/reporting/reports/occupancy'), 200));
await step('gateway /status all ok', async () => {
  const r = await (await fetch(API.replace(/\/api$/, '/status'))).json();
  const bad = Object.entries(r.features).filter(([, v]) => v !== 'ok');
  if (bad.length) throw new Error(JSON.stringify(bad));
});

console.log(failures ? `\n${failures} step(s) failed` : '\nall steps passed');
process.exit(failures ? 1 : 0);
