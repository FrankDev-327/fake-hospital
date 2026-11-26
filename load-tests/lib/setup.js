import http from 'k6/http';
import { fail, sleep } from 'k6';
import { API, PASSWORD, get, post, randomOib } from './api.js';

/**
 * Builds the load-test hospital THROUGH THE API (no SQL), as the admin created by
 * apps/identity create-admin (LOAD_ADMIN_EMAIL / LOAD_ADMIN_PASSWORD). Safe to run again:
 * anything that already exists (409) is looked up instead.
 *
 *   department LOAD, ward LOAD (ROOMS x BEDS_PER_ROOM beds)
 *   DOCTORS doctors, each with one nurse and PATIENTS_PER_DOCTOR patients (primary)
 *   RECEPTIONISTS receptionists, LAB_TECHS lab techs
 *   every doctor works 07:00-21:00 every day, 15 min slots (appointments)
 *   maternity: wards LOAD-DEL (delivery), LOAD-MAT (maternity), LOAD-NUR (nursery cots),
 *   OBSTETRICIANS doctors with one nurse each and MOTHERS_PER_DOCTOR mothers (primary),
 *   PEDIATRICIANS doctors (the newborns' primary doctors, no nurse of their own)
 */
const DOCTORS = Number(__ENV.DOCTORS || 20);
const PATIENTS_PER_DOCTOR = Number(__ENV.PATIENTS_PER_DOCTOR || 15);
const RECEPTIONISTS = 5;
const LAB_TECHS = 3;
const ROOMS = 15;
const BEDS_PER_ROOM = 4;
const OBSTETRICIANS = Number(__ENV.OBSTETRICIANS || 4);
const MOTHERS_PER_DOCTOR = Number(__ENV.MOTHERS_PER_DOCTOR || 15);
const PEDIATRICIANS = 2;
/** code, kind, rooms, beds per room */
const MATERNITY_WARDS = [
  ['LOAD-DEL', 'delivery', 8, 2],
  ['LOAD-MAT', 'maternity', 8, 4],
  ['LOAD-NUR', 'nursery', 5, 8],
];

const FIRST = ['Ana', 'Ivan', 'Marija', 'Luka', 'Petra', 'Marko', 'Iva', 'Josip', 'Lucija', 'Tomislav', 'Đurđa', 'Željko'];
const LAST = ['Horvat', 'Kovačević', 'Babić', 'Marić', 'Jurić', 'Novak', 'Knežević', 'Vuković', 'Šimić', 'Perić', 'Matić', 'Tomić'];
export const NAME_PREFIXES = ['Hor', 'Kov', 'Bab', 'Mar', 'Jur', 'Nov', 'Kne', 'Vuk', 'Šim', 'Per', 'Mat', 'Tom'];

const pickOf = (arr, i) => arr[i % arr.length];

function must(res, label, statuses = [200, 201]) {
  if (!statuses.includes(res.status)) fail(`setup: ${label} -> ${res.status} ${res.body?.slice(0, 200)}`);
  return res;
}

export const randomPatient = (i) => ({
  firstName: pickOf(FIRST, i * 7 + Math.floor(Math.random() * 12)),
  lastName: pickOf(LAST, i * 5 + Math.floor(Math.random() * 12)),
  dateOfBirth: `${1935 + Math.floor(Math.random() * 85)}-0${1 + Math.floor(Math.random() * 9)}-1${Math.floor(Math.random() * 9)}`,
  sex: pickOf(['female', 'male'], i),
  oib: randomOib(),
});

export function buildHospital() {
  const admin = __ENV.LOAD_ADMIN_EMAIL;
  if (!admin || !__ENV.LOAD_ADMIN_PASSWORD) fail('set LOAD_ADMIN_EMAIL and LOAD_ADMIN_PASSWORD (run create-admin first)');
  // the admin logs in with its own password, staff with PASSWORD
  const login = http.post(
    `${API}/identity/auth/login`,
    JSON.stringify({ email: admin, password: __ENV.LOAD_ADMIN_PASSWORD }),
    { headers: { 'Content-Type': 'application/json' } },
  );
  must(login, 'admin login', [200]);
  const adminToken = login.json('accessToken');
  const as = (method, path, body) =>
    http.request(method, `${API}${path}`, body ? JSON.stringify(body) : null, {
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      tags: { name: 'setup' },
    });

  // department
  must(as('POST', '/identity/departments', { code: 'LOAD', name: 'Load test department' }), 'department', [201, 409]);
  const department = must(as('GET', '/identity/departments'), 'departments').json().find((d) => d.code === 'LOAD');

  // staff (create, or find by email when it exists)
  const existing = {};
  for (const role of ['doctor', 'nurse', 'receptionist', 'lab_tech']) {
    let after = null;
    do {
      const page = must(as('GET', `/identity/staff?role=${role}&limit=100${after ? `&after=${after}` : ''}`), 'staff list').json();
      for (const s of page.items) existing[s.email] = s.id;
      after = page.items.length === 100 ? page.items[99].id : null;
    } while (after);
  }
  const staff = (role, i) => {
    const email = `load-${role.replace('_', '')}-${i}@load.test`;
    if (!existing[email]) {
      const res = must(
        as('POST', '/identity/staff', {
          role,
          firstName: `Load${role}`,
          lastName: `No${i}`,
          email,
          password: PASSWORD,
          departmentId: role === 'doctor' || role === 'nurse' ? department.id : null,
          licenseNumber: role === 'doctor' || role === 'nurse' ? `LOAD-${role}-${i}` : null,
        }),
        `create ${email}`,
      );
      existing[email] = res.json('id');
    }
    return { id: existing[email], email };
  };
  const doctors = [...Array(DOCTORS).keys()].map((i) => staff('doctor', i));
  const nurses = [...Array(DOCTORS).keys()].map((i) => staff('nurse', i));
  const receptionists = [...Array(RECEPTIONISTS).keys()].map((i) => staff('receptionist', i));
  const labTechs = [...Array(LAB_TECHS).keys()].map((i) => staff('lab_tech', i));

  // one nurse per doctor (409 = already paired)
  doctors.forEach((d, i) => must(as('POST', '/identity/assignments/doctor-nurse', { doctorId: d.id, nurseId: nurses[i].id }), 'pair nurse', [201, 409]));

  // ward, rooms, beds
  must(as('POST', '/admissions/wards', { code: 'LOAD', name: 'Load test ward', departmentId: department.id }), 'ward', [201, 409]);
  const ward = must(as('GET', '/admissions/wards'), 'wards').json().find((w) => w.code === 'LOAD');
  const board = must(as('GET', `/admissions/wards/${ward.id}/beds`), 'beds').json();
  if (!board.beds.length) {
    for (let r = 1; r <= ROOMS; r++) {
      const room = must(as('POST', `/admissions/wards/${ward.id}/rooms`, { code: `${100 + r}` }), 'room').json();
      for (let b = 0; b < BEDS_PER_ROOM; b++) must(as('POST', `/admissions/rooms/${room.id}/beds`, { code: 'ABCD'[b] }), 'bed');
    }
  }

  // working hours: every weekday, 07-21, 15 min slots (409 = already set)
  const today = new Date().toISOString().slice(0, 10);
  for (const d of doctors) {
    for (let weekday = 1; weekday <= 7; weekday++) {
      must(
        as('POST', `/admissions/doctors/${d.id}/availability`, {
          weekday,
          startTime: '07:00',
          endTime: '21:00',
          slotMinutes: 15,
          validFrom: today,
        }),
        'availability',
        [201, 409],
      );
    }
  }

  // patients: a receptionist registers them all first; identity learns about them through
  // events (a moment later), so the assignments come after, retrying "unknown_patient"
  const reception = receptionists[0].email;
  const patientsByDoctor = doctors.map((d, di) =>
    [...Array(PATIENTS_PER_DOCTOR).keys()].map(
      (i) => must(post(reception, '/patients/patients', randomPatient(di * 100 + i), 'setup'), 'register patient').json().id,
    ),
  );
  doctors.forEach((d, di) => {
    for (const patientId of patientsByDoctor[di]) {
      for (let attempt = 1; ; attempt++) {
        const res = as('POST', '/identity/assignments/doctor-patient', { patientId, doctorId: d.id, kind: 'primary' });
        if (res.status === 201 || res.status === 409) break;
        if (res.status !== 400 || attempt === 30) must(res, 'assign', [201, 409]);
        sleep(1);
      }
    }
  });

  // ---- maternity: delivery, maternity and nursery wards; obstetricians, their nurses, mothers
  const maternityWards = {};
  for (const [code, kind, rooms, beds] of MATERNITY_WARDS) {
    must(as('POST', '/admissions/wards', { code, name: `Load test ${kind}`, departmentId: department.id, kind }), `ward ${code}`, [201, 409]);
    const w = must(as('GET', '/admissions/wards'), 'wards').json().find((x) => x.code === code);
    if (!must(as('GET', `/admissions/wards/${w.id}/beds`), 'beds').json().beds.length) {
      for (let r = 1; r <= rooms; r++) {
        const room = must(as('POST', `/admissions/wards/${w.id}/rooms`, { code: `${r}` }), 'room').json();
        for (let b = 1; b <= beds; b++) must(as('POST', `/admissions/rooms/${room.id}/beds`, { code: `${b}` }), 'bed');
      }
    }
    maternityWards[kind] = w.id;
  }
  const obstetricians = [...Array(OBSTETRICIANS).keys()].map((i) => staff('doctor', 100 + i));
  const midwives = [...Array(OBSTETRICIANS).keys()].map((i) => staff('nurse', 100 + i));
  const pediatricians = [...Array(PEDIATRICIANS).keys()].map((i) => staff('doctor', 200 + i));
  obstetricians.forEach((d, i) => must(as('POST', '/identity/assignments/doctor-nurse', { doctorId: d.id, nurseId: midwives[i].id }), 'pair nurse', [201, 409]));
  const mothersByDoctor = obstetricians.map((d, di) =>
    [...Array(MOTHERS_PER_DOCTOR).keys()].map(
      (i) => must(post(reception, '/patients/patients', { ...randomPatient(5000 + di * 100 + i), sex: 'female' }, 'setup'), 'register mother').json().id,
    ),
  );
  obstetricians.forEach((d, di) => {
    for (const patientId of mothersByDoctor[di]) {
      for (let attempt = 1; ; attempt++) {
        const res = as('POST', '/identity/assignments/doctor-patient', { patientId, doctorId: d.id, kind: 'primary' });
        if (res.status === 201 || res.status === 409) break;
        if (res.status !== 400 || attempt === 30) must(res, 'assign mother', [201, 409]);
        sleep(1);
      }
    }
  });

  // a few drugs from the catalog (ids differ per install)
  const meds = [];
  for (const q of ['Paracetamol', 'Ibuprofen', 'Amlodipine', 'Ramipril', 'Furosemide']) {
    const found = must(get(doctors[0].email, `/medication/medications?q=${q}`, 'setup'), 'catalog').json();
    if (found.length) meds.push({ id: found[0].id, name: found[0].name });
  }

  return {
    wardId: ward.id,
    doctors: doctors.map((d, i) => ({ ...d, nurse: nurses[i].email, patients: patientsByDoctor[i] })),
    receptionists: receptionists.map((r) => r.email),
    labTechs: labTechs.map((l) => l.email),
    meds,
    maternity: {
      wards: maternityWards,
      obstetricians: obstetricians.map((d, i) => ({ ...d, nurse: midwives[i].email, nurseId: midwives[i].id, mothers: mothersByDoctor[i] })),
      pediatricians,
    },
  };
}
