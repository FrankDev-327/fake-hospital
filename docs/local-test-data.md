# Local test data (docker compose, 2026-11-27)

Created through the real API for a quick end-to-end test (local only).

| Role | Email | Password |
|---|---|---|
| admin | admin@hospital.local | LOAD_ADMIN_PASSWORD in .env |
| doctor (Dr. Ana Kovač) | ana.kovac@hospital.local | set when seeding (ask Claude to reset) |
| nurse (Ivan Horvat) | ivan.horvat@hospital.local | same as doctor |
| receptionist (Maja Babić) | maja.babic@hospital.local | same as doctor |

- Department CARD (Cardiology); ward CARD1 "Cardiology 1", room 101, beds A/B/C
- Patient Luka Marić (MRN 1, test OIB 69420517388), primary doctor Ana Kovač, nurse Ivan assigned to her
- Inpatient visit, admitted to 101A, paracetamol 500 mg oral every 8 h, 1 dose given
