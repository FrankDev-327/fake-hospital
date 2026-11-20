import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AuditInterceptor } from './audit.interceptor.js';
import { AuditPublisher } from './audit.publisher.js';

/**
 * In every service with an API (needs EventsModule with publish: true):
 *   AuditClientModule
 * Gives AuditPublisher for explicit records and turns on AuditInterceptor for reads/failures.
 */
@Global()
@Module({
  providers: [
    AuditPublisher,
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
  ],
  exports: [AuditPublisher],
})
export class AuditClientModule {}
