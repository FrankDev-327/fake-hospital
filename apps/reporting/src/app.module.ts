import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditClientModule } from '@hospital/audit-client';
import { AuthModule } from '@hospital/auth';
import { databaseHealthCheck } from '@hospital/db';
import { EventsModule } from '@hospital/events';
import { HealthModule } from '@hospital/health';
import { MetricsModule } from '@hospital/metrics';
import { dbdatasource } from '../orm.js';
import { FactsProjection } from './reports/facts.projection.js';
import { ReportsController } from './reports/reports.controller.js';
import { ReportsService } from './reports/reports.service.js';

const jwksUrl = process.env.JWKS_URL;
if (!jwksUrl) throw new Error('JWKS_URL is not set (identity public keys)');

/**
 * Reporting: a read model built from events (CQRS). Consumes wards, admissions, appointments,
 * critical lab results and de-identified diagnosis facts; publishes only audit records.
 * If it's slow or down, nothing clinical is affected.
 */
@Module({
  imports: [
    TypeOrmModule.forRoot(dbdatasource),
    HealthModule.forRoot({ checks: [databaseHealthCheck] }),
    MetricsModule.forRoot('reporting'),
    EventsModule.forRoot({
      serviceName: 'reporting',
      publish: true,
      consume: true,
    }),
    AuditClientModule,
    AuthModule.forRoot({ jwksUrl }),
  ],
  controllers: [ReportsController],
  providers: [ReportsService, FactsProjection],
})
export class AppModule {}
