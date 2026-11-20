import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { AnyFilesInterceptor } from '@nestjs/platform-express';
import type { Request } from 'express';
import { z } from 'zod';
import { AccessService } from '@hospital/access';
import { requestMeta } from '@hospital/audit-client';
import { CurrentUser, Public, Roles } from '@hospital/auth';
import type { AuthUser } from '@hospital/contracts';
import { ZodPipe } from '@hospital/http';
import { IntakeService } from './intake.service.js';
import type { SendGridFields, UploadedFile } from './intake.service.js';
import {
  AcceptFindingBody,
  AssignEmailBody,
  RejectBody,
  ReviewService,
} from './review.service.js';

/**
 * SendGrid Inbound Parse posts every email for our domain here (multipart). Public (SendGrid
 * has no login), protected by the secret in the URL. Limits are enforced while parsing:
 * at most 11 files of 10 MB, nothing is written to disk.
 * Locally there is no real SendGrid: scripts/fake-sendgrid.mjs posts the same form.
 */
@Controller('intake')
export class IntakeWebhookController {
  constructor(private readonly intake: IntakeService) {}

  @Public()
  @Post('sendgrid/:secret')
  @HttpCode(200) // SendGrid retries on anything else
  @UseInterceptors(
    AnyFilesInterceptor({
      limits: { files: 11, fileSize: 10 * 1024 * 1024, fields: 30 },
    }),
  )
  async receive(
    @Param('secret') secret: string,
    @Body() fields: SendGridFields,
    @UploadedFiles() files: UploadedFile[] = [],
    @Req() req: Request,
  ) {
    this.intake.verifySecret(secret);
    return this.intake.receive(fields, files, requestMeta(req));
  }
}

/** Reception: emails the system couldn't match safely. */
@Roles('receptionist', 'admin')
@Controller('intake/review')
export class IntakeReviewController {
  constructor(private readonly review: ReviewService) {}

  @Get()
  queue() {
    return this.review.reviewQueue();
  }

  @Post(':id/assign')
  @HttpCode(200)
  assign(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(AssignEmailBody)) body: AssignEmailBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.review.assign(id, body, user, requestMeta(req));
  }

  @Post(':id/reject')
  @HttpCode(200)
  reject(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(RejectBody)) body: RejectBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.review.rejectEmail(id, body, user, requestMeta(req));
  }
}

const FindingsQuery = z.object({
  status: z
    .enum(['pending_review', 'accepted', 'rejected'])
    .default('pending_review'),
});
type FindingsQuery = z.infer<typeof FindingsQuery>;

/** The treating doctor reviews what OCR found in a patient's emailed documents. */
@Controller('patients/:patientId/intake')
export class PatientIntakeController {
  constructor(
    private readonly review: ReviewService,
    private readonly access: AccessService,
  ) {}

  @Roles('doctor', 'nurse')
  @Get('findings')
  async findings(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Query(new ZodPipe(FindingsQuery)) query: FindingsQuery,
    @CurrentUser() user: AuthUser,
  ) {
    await this.access.require(user, patientId);
    return this.review.findings(patientId, query.status);
  }

  @Roles('doctor', 'nurse')
  @Get('documents/:documentId/text')
  async text(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @CurrentUser() user: AuthUser,
  ) {
    await this.access.require(user, patientId);
    return this.review.extractionText(patientId, documentId);
  }

  @Roles('doctor')
  @Post('findings/:id/accept')
  @HttpCode(200)
  async accept(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(AcceptFindingBody)) body: AcceptFindingBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.review.accept(patientId, id, body, req, user, requestMeta(req));
  }

  @Roles('doctor')
  @Post('findings/:id/reject')
  @HttpCode(200)
  async reject(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(RejectBody)) body: RejectBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.review.reject(patientId, id, body, user, requestMeta(req));
  }
}
