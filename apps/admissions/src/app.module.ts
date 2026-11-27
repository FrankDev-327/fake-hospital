import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '@hospital/access';
import { AuditClientModule } from '@hospital/audit-client';
import { AuthModule } from '@hospital/auth';
import {
  ADMISSIONS_TOPIC,
  APPOINTMENTS_TOPIC,
  BEDS_TOPIC,
  BIRTH_STATS_TOPIC,
  BIRTHS_TOPIC,
  DISCHARGE_TOPIC,
  WARDS_TOPIC,
} from '@hospital/contracts';
import { databaseHealthCheck } from '@hospital/db';
import { EventsModule } from '@hospital/events';
import { HealthModule } from '@hospital/health';
import { MetricsModule } from '@hospital/metrics';
import { dbdatasource } from '../orm.js';
import { AdmissionsInternalController } from './admissions/internal.controller.js';
import { AdmissionsController } from './admissions/admissions.controller.js';
import { AdmissionsService } from './admissions/admissions.service.js';
import { AppointmentsController } from './appointments/appointments.controller.js';
import { AppointmentsService } from './appointments/appointments.service.js';
import { SchedulingCopiesProjection } from './appointments/copies.projection.js';
import { PatientCardsClient } from './appointments/patient-cards.client.js';
import { BirthSaga } from './deliveries/birth.saga.js';
import { DeliveriesController } from './deliveries/deliveries.controller.js';
import { DeliveriesService } from './deliveries/deliveries.service.js';
import { DischargeSaga } from './discharge/discharge.saga.js';
import { DischargeControl } from './discharge/discharge-control.js';
import { WardsController } from './wards/wards.controller.js';
import { WardsService } from './wards/wards.service.js';

const jwksUrl = process.env.JWKS_URL;
if (!jwksUrl) throw new Error('JWKS_URL is not set (identity public keys)');

@Module({
  imports: [
    TypeOrmModule.forRoot(dbdatasource),
    HealthModule.forRoot({ checks: [databaseHealthCheck] }),
    MetricsModule.forRoot('admissions'),
    // publishes admission/appointment/delivery changes + discharge and birth saga commands;
    // consumes saga replies,
    // encounters, access, patients (known ids) and staff (active doctors)
    EventsModule.forRoot({
      serviceName: 'admissions',
      publish: true,
      consume: true,
      topics: [
        { name: ADMISSIONS_TOPIC, compacted: true },
        { name: DISCHARGE_TOPIC },
        { name: APPOINTMENTS_TOPIC, compacted: true },
        { name: WARDS_TOPIC, compacted: true },
        // "ward X's beds changed" signals for live ward boards (not state: plain topic)
        { name: BEDS_TOPIC },
        { name: BIRTHS_TOPIC },
        // de-identified birth facts for reporting (one per baby, kept)
        { name: BIRTH_STATS_TOPIC, compacted: true },
      ],
    }),
    AccessModule,
    AuditClientModule,
    AuthModule.forRoot({ jwksUrl }),
  ],
  controllers: [
    AdmissionsController,
    WardsController,
    AppointmentsController,
    DeliveriesController,
    AdmissionsInternalController,
  ],
  providers: [
    AdmissionsService,
    WardsService,
    DischargeSaga,
    DischargeControl,
    DeliveriesService,
    BirthSaga,
    AppointmentsService,
    SchedulingCopiesProjection,
    PatientCardsClient,
  ],
})
export class AppModule {}
