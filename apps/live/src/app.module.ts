import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '@hospital/access';
import { AuditClientModule } from '@hospital/audit-client';
import { AuthModule } from '@hospital/auth';
import { databaseHealthCheck } from '@hospital/db';
import { EventsModule } from '@hospital/events';
import { HealthModule } from '@hospital/health';
import { MetricsModule } from '@hospital/metrics';
import { dbdatasource } from '../orm.js';
import { LiveHub } from './stream/live-hub.js';
import { StreamController } from './stream/stream.controller.js';

const jwksUrl = process.env.JWKS_URL;
if (!jwksUrl) throw new Error('JWKS_URL is not set (identity public keys)');

/**
 * Live updates to screens (SSE). consume: the access copy (normal consumer group, shared by the
 * copies). broadcast: every copy gets every change signal for its own open connections.
 */
@Module({
  imports: [
    TypeOrmModule.forRoot(dbdatasource),
    HealthModule.forRoot({ checks: [databaseHealthCheck] }),
    MetricsModule.forRoot('live'),
    EventsModule.forRoot({
      serviceName: 'live',
      publish: true,
      consume: true,
      broadcast: true,
    }),
    AccessModule,
    AuditClientModule,
    AuthModule.forRoot({ jwksUrl }),
  ],
  controllers: [StreamController],
  providers: [LiveHub],
})
export class AppModule {}
