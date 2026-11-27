import { Injectable, Logger } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import {
  ADMISSION_AGE_RECORDED,
  ADMISSION_CHANGED,
  ADMISSION_STATS_TOPIC,
  ADMISSIONS_TOPIC,
  ageGroupOn,
} from '@hospital/contracts';
import type {
  AdmissionAgeRecorded,
  AdmissionChanged,
} from '@hospital/contracts';
import { FieldCrypto } from '@hospital/crypto';
import { EventConsumer, OutboxService } from '@hospital/events';
import { Patient } from '../database/entities/patient.entity.js';

const TIME_ZONE = 'Europe/Zagreb';
const localDay = (iso: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(
    new Date(iso),
  );

/**
 * Reporting wants "admissions by age group" but must never hold a date of birth or a patient
 * id. Patients is the only service that knows the date of birth, so when it sees a NEW
 * admission (first version of admission.changed) it publishes just the age group for that
 * admission id. The date of birth is decrypted in memory here and never leaves this service.
 *
 * A newborn's admission is made before the baby's record exists (birth saga): then there is
 * no patient yet and nothing is published; reporting gets '0-1' from birth.recorded instead.
 * Admissions from before this handler existed get no age group (shown as unknown).
 */
@Injectable()
export class AdmissionAgeHandler implements OnModuleInit {
  private readonly logger = new Logger(AdmissionAgeHandler.name);

  constructor(
    private readonly consumer: EventConsumer,
    private readonly crypto: FieldCrypto,
    private readonly outbox: OutboxService,
  ) {}

  onModuleInit() {
    this.consumer.on<AdmissionChanged>(
      ADMISSIONS_TOPIC,
      ADMISSION_CHANGED,
      'admission-age-group',
      async (event, m) => {
        const a = event.payload;
        if (a.version !== 1) return; // the age group doesn't change: once per admission
        const p = await m.findOne(Patient, {
          where: { id: a.patientId },
          select: { id: true, dekEnc: true, dateOfBirthEnc: true },
        });
        if (!p) {
          this.logger.log(
            `admission ${a.admissionId}: patient not registered yet (newborn), no age group`,
          );
          return;
        }
        const dateOfBirth = this.crypto.decrypt(
          await this.crypto.recordKey(p.dekEnc),
          'patients.date_of_birth',
          p.dateOfBirthEnc,
        );
        const fact: AdmissionAgeRecorded = {
          admissionId: a.admissionId,
          ageGroup: ageGroupOn(dateOfBirth, localDay(a.admittedAt)),
        };
        await this.outbox.add(m, {
          topic: ADMISSION_STATS_TOPIC,
          key: a.admissionId,
          type: ADMISSION_AGE_RECORDED,
          payload: fact as unknown as Record<string, unknown>,
          requestId: event.requestId,
        });
      },
    );
  }
}
