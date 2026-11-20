import { Module } from '@nestjs/common';
import type { DynamicModule, FactoryProvider } from '@nestjs/common';
import { HealthController } from './health.controller.js';
import { HEALTH_CHECKS } from './health.types.js';
import type { HealthCheck, HealthCheckDefinition } from './health.types.js';

/**
 * GET /health/live and GET /health/ready for every service.
 *
 *   HealthModule.forRoot({ checks: [databaseHealthCheck] })
 *
 * Each check becomes its own factory provider (so it can inject things), then all of them
 * are collected under HEALTH_CHECKS for the controller.
 */
@Module({})
export class HealthModule {
  static forRoot(
    options: { checks?: HealthCheckDefinition[] } = {},
  ): DynamicModule {
    const checkProviders: FactoryProvider<HealthCheck>[] = (
      options.checks ?? []
    ).map((definition, i) => ({
      provide: `HEALTH_CHECK_${i}_${definition.name}`,
      inject: definition.inject ?? [],
      useFactory: (...deps: unknown[]) => ({
        name: definition.name,
        critical: definition.critical ?? true,
        run: definition.useFactory(...deps),
      }),
    }));
    const collected: FactoryProvider<HealthCheck[]> = {
      provide: HEALTH_CHECKS,
      inject: checkProviders.map((p) => p.provide),
      useFactory: (...checks: HealthCheck[]) => checks,
    };
    return {
      module: HealthModule,
      controllers: [HealthController],
      providers: [...checkProviders, collected],
    };
  }
}
