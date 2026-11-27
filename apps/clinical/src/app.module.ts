import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '@hospital/access';
import { AuditClientModule } from '@hospital/audit-client';
import { AuthModule } from '@hospital/auth';
import {
  ALLERGIES_TOPIC,
  DIAGNOSIS_STATS_TOPIC,
  ENCOUNTERS_TOPIC,
  LAB_TOPIC,
} from '@hospital/contracts';
import { CryptoModule } from '@hospital/crypto';
import { databaseHealthCheck, partitionMaintenance } from '@hospital/db';
import { EventsModule } from '@hospital/events';
import { HealthModule } from '@hospital/health';
import { MetricsModule } from '@hospital/metrics';
import { dbdatasource } from '../orm.js';
import { ClinicalInternalController } from './common/internal.controller.js';
import { AllergiesController } from './allergies/allergies.controller.js';
import { AllergiesService } from './allergies/allergies.service.js';
import { AllergyFeedHeartbeat } from './allergies/allergy-feed-heartbeat.js';
import { ChartKeys } from './common/chart-keys.js';
import { ClinicalAccess } from './common/clinical-access.js';
import {
  DiagnosesController,
  Icd10Controller,
} from './diagnoses/diagnoses.controller.js';
import { DiagnosesService } from './diagnoses/diagnoses.service.js';
import { EncountersController } from './encounters/encounters.controller.js';
import { EncountersService } from './encounters/encounters.service.js';
import { DischargeHandler } from './encounters/discharge.handler.js';
import { BirthEncounterHandler } from './encounters/birth.handler.js';
import { NotesController } from './notes/notes.controller.js';
import { NotesService } from './notes/notes.service.js';
import {
  LabTestsController,
  LabWorkController,
  PatientLabController,
} from './lab/lab.controller.js';
import { LabService } from './lab/lab.service.js';
import { VitalsController } from './vitals/vitals.controller.js';
import { VitalsService } from './vitals/vitals.service.js';

const jwksUrl = process.env.JWKS_URL;
if (!jwksUrl) throw new Error('JWKS_URL is not set (identity public keys)');

@Module({
  imports: [
    TypeOrmModule.forRoot(dbdatasource),
    HealthModule.forRoot({ checks: [databaseHealthCheck] }),
    MetricsModule.forRoot('clinical'),
    // publishes allergy.changed (+ heartbeat) and encounter.changed; consumes identity.access
    EventsModule.forRoot({
      serviceName: 'clinical',
      publish: true,
      consume: true,
      topics: [
        // ONE partition: allergy changes and the heartbeat must stay in one total order
        { name: ALLERGIES_TOPIC, compacted: true, partitions: 1 },
        { name: ENCOUNTERS_TOPIC, compacted: true },
        { name: LAB_TOPIC },
        { name: DIAGNOSIS_STATS_TOPIC, compacted: true },
      ],
    }),
    CryptoModule.forRoot({ service: 'clinical' }),
    AccessModule,
    AuditClientModule,
    AuthModule.forRoot({ jwksUrl }),
  ],
  controllers: [
    ClinicalInternalController,
    EncountersController,
    NotesController,
    DiagnosesController,
    Icd10Controller,
    AllergiesController,
    VitalsController,
    PatientLabController,
    LabWorkController,
    LabTestsController,
  ],
  providers: [
    ChartKeys,
    ClinicalAccess,
    EncountersService,
    NotesService,
    DiagnosesService,
    AllergiesService,
    AllergyFeedHeartbeat,
    VitalsService,
    LabService,
    DischargeHandler,
    BirthEncounterHandler,
    // observations is partitioned by month: keep the next months ready
    partitionMaintenance(['observations']),
  ],
})
export class AppModule {}
