import { group } from 'k6';
import { chance, get, ok, pick, post } from '../lib/api.js';
import { NAME_PREFIXES, randomPatient } from '../lib/setup.js';
import { appointmentsBooked } from '../lib/metrics.js';

const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

/**
 * Reception desk: searching patients by name (pg_trgm, the heaviest read), registering new
 * ones, booking appointments (two desks may want the same slot: 409, the EXCLUDE constraint
 * holds), and the visitor desk ("which room is my mother in?").
 */
export function reception(data) {
  const desk = pick(data.receptionists);

  group('search', () => {
    ok(get(desk, `/patients/patients/search?q=${encodeURIComponent(pick(NAME_PREFIXES))}`, 'patient_search'), 'search', [200]);
  });

  if (chance(0.1)) {
    ok(post(desk, '/patients/patients', randomPatient(Math.floor(Math.random() * 1000)), 'patient_register', { expected: [201, 409] }), 'register', [201, 409]);
  }

  if (chance(0.35)) {
    group('book', () => {
      const d = pick(data.doctors);
      const slots = get(desk, `/admissions/doctors/${d.id}/free-slots?from=${day(1)}&to=${day(7)}`, 'free_slots');
      if (!ok(slots, 'free slots', [200])) return;
      const free = slots.json('slots') || [];
      if (!free.length) return;
      const res = post(
        desk,
        '/admissions/appointments',
        { patientId: pick(d.patients), doctorId: d.id, startsAt: pick(free).startsAt, visitType: 'follow_up' },
        'appointment_book',
        { expected: [201, 409] },
      );
      appointmentsBooked.add(1, { result: res.status === 201 ? 'booked' : 'slot_taken' });
    });
  }

  if (chance(0.1)) {
    ok(get(desk, `/patients/patients/visitor-lookup?q=${encodeURIComponent(pick(NAME_PREFIXES))}`, 'visitor_lookup'), 'visitor', [200]);
  }
}
