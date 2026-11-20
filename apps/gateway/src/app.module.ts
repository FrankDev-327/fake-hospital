import { Module } from '@nestjs/common';
import { HealthModule } from '@hospital/health';
import { MetricsModule } from '@hospital/metrics';
import { ProxyService } from './proxy/proxy.service.js';
import { StatusController } from './proxy/status.controller.js';

@Module({
  // The gateway has no dependencies of its own to check: it's ready when it runs.
  imports: [HealthModule.forRoot(), MetricsModule.forRoot('gateway')],
  controllers: [StatusController],
  providers: [ProxyService],
})
export class AppModule {}
