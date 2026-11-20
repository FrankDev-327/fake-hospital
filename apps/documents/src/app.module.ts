import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessModule } from '@hospital/access';
import { AuditClientModule } from '@hospital/audit-client';
import { AuthModule } from '@hospital/auth';
import { CryptoModule } from '@hospital/crypto';
import { databaseHealthCheck } from '@hospital/db';
import { EventsModule } from '@hospital/events';
import { HealthModule } from '@hospital/health';
import { MetricsModule } from '@hospital/metrics';
import { dbdatasource } from '../orm.js';
import { DocumentsController } from './documents/documents.controller.js';
import { DocumentsService } from './documents/documents.service.js';
import { DowntimeSnapshotJob } from './downtime/downtime-snapshot.job.js';
import {
  IntakeReviewController,
  IntakeWebhookController,
  PatientIntakeController,
} from './intake/intake.controller.js';
import { IntakeService } from './intake/intake.service.js';
import { ReviewService } from './intake/review.service.js';
import { AlertJobs } from './notifications/alert-jobs.js';
import { AlertsHandlers } from './notifications/alerts.handlers.js';
import { Mailer } from './notifications/mailer.js';
import { PrintingService } from './printing/printing.service.js';
import { ServiceClient } from './printing/service-client.js';
import { Storage } from './storage/storage.js';
import { NotificationsHandlers } from './notifications/notifications.handlers.js';

const jwksUrl = process.env.JWKS_URL;
if (!jwksUrl) throw new Error('JWKS_URL is not set (identity public keys)');

/**
 * Documents service: patient documents (S3 uploads), printing (PDFs from real data, read from
 * the owning services as the requesting user) and notifications (critical lab result emails).
 * Email intake (SendGrid webhook) + review; the OCR worker is a separate process (worker.ts).
 */
@Module({
  imports: [
    TypeOrmModule.forRoot(dbdatasource),
    HealthModule.forRoot({ checks: [databaseHealthCheck] }),
    MetricsModule.forRoot('documents'),
    // consumes identity.staff, clinical.lab, identity.access; publishes audit records
    EventsModule.forRoot({
      serviceName: 'documents',
      publish: true,
      consume: true,
    }),
    // per-email keys for intake (sender, subject, body, OCR text, findings)
    CryptoModule.forRoot({ service: 'documents' }),
    AccessModule,
    AuditClientModule,
    AuthModule.forRoot({ jwksUrl }),
  ],
  controllers: [
    DocumentsController,
    IntakeWebhookController,
    IntakeReviewController,
    PatientIntakeController,
  ],
  providers: [
    Mailer,
    NotificationsHandlers,
    AlertsHandlers,
    AlertJobs,
    DowntimeSnapshotJob,
    Storage,
    DocumentsService,
    ServiceClient,
    PrintingService,
    IntakeService,
    ReviewService,
  ],
})
export class AppModule {}
