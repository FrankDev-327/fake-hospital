import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '@hospital/access';
import { AuditClientModule } from '@hospital/audit-client';
import { AuthModule } from '@hospital/auth';
import { ADMISSION_STATS_TOPIC, PATIENTS_TOPIC } from '@hospital/contracts';
import { CryptoModule } from '@hospital/crypto';
import { EventsModule } from '@hospital/events';
import { HealthModule } from '@hospital/health';
import { MetricsModule } from '@hospital/metrics';
import { dbdatasource } from '../orm.js';
import { patientsHealthChecks } from './database-health.js';
import { ConsentsController } from './consents/consents.controller.js';
import { ConsentsService } from './consents/consents.service.js';
import { BirthHandler } from './patients/birth.handler.js';
import { PatientAccessPolicy } from './patients/patient-access.policy.js';
import { PatientsController } from './patients/patients.controller.js';
import { AdmissionAgeHandler } from './patients/admission-age.handler.js';
import { PatientsInternalController } from './patients/internal.controller.js';
import { PatientsService } from './patients/patients.service.js';
import { ReplicaReads } from './patients/replica-reads.js';
import { VisitorLookup } from './patients/visitor-lookup.js';

const jwksUrl = process.env.JWKS_URL;
if (!jwksUrl) throw new Error('JWKS_URL is not set (identity public keys)');

@Module({
  imports: [
    TypeOrmModule.forRoot(dbdatasource),
    HealthModule.forRoot({ checks: patientsHealthChecks }),
    MetricsModule.forRoot('patients'),
    // publishes patient.registered and admission age groups; consumes identity.access for the
    // local access copy, admissions (visitor lookup, age groups) and the birth saga's
    // register_patient command
    EventsModule.forRoot({
      serviceName: 'patients',
      publish: true,
      consume: true,
      topics: [
        { name: PATIENTS_TOPIC, compacted: true },
        // de-identified age group per admission for reporting (one per admission, kept)
        { name: ADMISSION_STATS_TOPIC, compacted: true },
      ],
    }),
    CryptoModule.forRoot({ service: 'patients' }),
    AccessModule,
    AuditClientModule,
    AuthModule.forRoot({ jwksUrl }),
  ],
  controllers: [
    PatientsController,
    ConsentsController,
    PatientsInternalController,
  ],
  providers: [
    PatientsService,
    BirthHandler,
    ConsentsService,
    PatientAccessPolicy,
    ReplicaReads,
    VisitorLookup,
    AdmissionAgeHandler,
  ],
})
export class AppModule {}
