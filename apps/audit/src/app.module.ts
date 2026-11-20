import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { databaseHealthCheck, partitionMaintenance } from '@hospital/db';
import { EventsModule } from '@hospital/events';
import { HealthModule } from '@hospital/health';
import { MetricsModule } from '@hospital/metrics';
import { dbdatasource } from '../orm.js';
import { AuditHandler } from './audit.handler.js';

@Module({
  imports: [
    TypeOrmModule.forRoot(dbdatasource),
    HealthModule.forRoot({ checks: [databaseHealthCheck] }),
    MetricsModule.forRoot('audit'),
    EventsModule.forRoot({ serviceName: 'audit', consume: true }),
  ],
  // audit_events is partitioned by month: keep the next months ready
  providers: [AuditHandler, partitionMaintenance(['audit_events'])],
})
export class AppModule {}
