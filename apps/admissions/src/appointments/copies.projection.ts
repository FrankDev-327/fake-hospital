import { Injectable } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import {
  PATIENT_REGISTERED,
  PATIENTS_TOPIC,
  STAFF_CHANGED,
  STAFF_TOPIC,
} from '@hospital/contracts';
import type { PatientRegistered, StaffChanged } from '@hospital/contracts';
import { EventConsumer } from '@hospital/events';

/** known_patients (patient.registered) and staff_copy (staff.changed), for booking checks. */
@Injectable()
export class SchedulingCopiesProjection implements OnModuleInit {
  constructor(private readonly consumer: EventConsumer) {}

  onModuleInit() {
    this.consumer.on<PatientRegistered>(
      PATIENTS_TOPIC,
      PATIENT_REGISTERED,
      'known-patients',
      async (e, m) => {
        await m.query(
          `INSERT INTO known_patients (patient_id, registered_at) VALUES ($1, $2) ON CONFLICT (patient_id) DO NOTHING`,
          [e.payload.patientId, e.occurredAt],
        );
      },
    );
    this.consumer.on<StaffChanged>(
      STAFF_TOPIC,
      STAFF_CHANGED,
      'staff-copy',
      async (e, m) => {
        const s = e.payload;
        await m.query(
          `INSERT INTO staff_copy (staff_id, role, is_active, version) VALUES ($1, $2, $3, $4)
         ON CONFLICT (staff_id) DO UPDATE
           SET role = EXCLUDED.role, is_active = EXCLUDED.is_active, version = EXCLUDED.version
         WHERE staff_copy.version < EXCLUDED.version`,
          [s.staffId, s.role, s.isActive, s.version],
        );
      },
    );
  }
}
