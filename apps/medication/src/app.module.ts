import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '@hospital/access';
import { AuditClientModule } from '@hospital/audit-client';
import { AuthModule } from '@hospital/auth';
import { DOSE_STATS_TOPIC } from '@hospital/contracts';
import { ChartKeys, CryptoModule } from '@hospital/crypto';
import { databaseHealthCheck } from '@hospital/db';
import { EventsModule } from '@hospital/events';
import { HealthModule } from '@hospital/health';
import { MetricsModule } from '@hospital/metrics';
import { dbdatasource } from '../orm.js';
import { MedicationInternalController } from './prescriptions/internal.controller.js';
import { AdministrationsService } from './administrations/administrations.service.js';
import { ClinicalCopiesProjection } from './copies/clinical-copies.projection.js';
import {
  allergyFeedHealthCheck,
  PrescribingChecks,
} from './prescriptions/prescribing-checks.js';
import { DischargeHandler } from './prescriptions/discharge.handler.js';
import {
  CatalogController,
  PrescriptionsController,
} from './prescriptions/prescriptions.controller.js';
import { PrescriptionsService } from './prescriptions/prescriptions.service.js';

const jwksUrl = process.env.JWKS_URL;
if (!jwksUrl) throw new Error('JWKS_URL is not set (identity public keys)');

@Module({
  imports: [
    TypeOrmModule.forRoot(dbdatasource),
    HealthModule.forRoot({
      checks: [databaseHealthCheck, allergyFeedHealthCheck],
    }),
    MetricsModule.forRoot('medication'),
    // consumes identity.access + clinical's allergies/encounters; publishes audit records and
    // de-identified dose facts
    EventsModule.forRoot({
      serviceName: 'medication',
      publish: true,
      consume: true,
      // de-identified dose facts for reporting (rebuildable: one event per dose, kept)
      topics: [{ name: DOSE_STATS_TOPIC, compacted: true }],
    }),
    CryptoModule.forRoot({ service: 'medication' }),
    AccessModule,
    AuditClientModule,
    AuthModule.forRoot({ jwksUrl }),
  ],
  controllers: [
    PrescriptionsController,
    CatalogController,
    MedicationInternalController,
  ],
  providers: [
    ChartKeys,
    ClinicalCopiesProjection,
    PrescribingChecks,
    PrescriptionsService,
    AdministrationsService,
    DischargeHandler,
  ],
})
export class AppModule {}
