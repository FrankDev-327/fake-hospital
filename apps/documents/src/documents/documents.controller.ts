import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { AccessService } from '@hospital/access';
import { requestMeta } from '@hospital/audit-client';
import { CurrentUser, Roles } from '@hospital/auth';
import type { AuthUser } from '@hospital/contracts';
import { ZodPipe } from '@hospital/http';
import { PrintingService } from '../printing/printing.service.js';
import { DocumentsService, UploadUrlBody } from './documents.service.js';

/**
 * A patient's documents: the treating team only (shared access rule, 404 otherwise).
 * Upload: POST upload-url -> PUT the file to the returned url (with the returned headers) ->
 * POST :id/complete. Download: GET :id/download-url (60 s link, audited).
 */
@Controller('patients/:patientId/documents')
export class DocumentsController {
  constructor(
    private readonly documents: DocumentsService,
    private readonly printing: PrintingService,
    private readonly access: AccessService,
  ) {}

  @Roles('doctor', 'nurse')
  @Get()
  async list(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @CurrentUser() user: AuthUser,
  ) {
    await this.access.require(user, patientId);
    return this.documents.list(patientId);
  }

  @Roles('doctor', 'nurse')
  @Post('upload-url')
  async uploadUrl(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Body(new ZodPipe(UploadUrlBody)) body: UploadUrlBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.documents.uploadUrl(patientId, body, user, requestMeta(req));
  }

  @Roles('doctor', 'nurse')
  @Post(':id/complete')
  @HttpCode(200)
  async complete(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.documents.completeUpload(patientId, id, user, requestMeta(req));
  }

  @Roles('doctor', 'nurse')
  @Get(':id/download-url')
  async downloadUrl(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    await this.access.require(user, patientId);
    return this.documents.downloadUrl(patientId, id);
  }

  // ---- printing: generate a PDF from real data, store it, return it with a download link ----

  @Roles('doctor')
  @Post('print/prescription/:prescriptionId')
  async printPrescription(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('prescriptionId', ParseUUIDPipe) prescriptionId: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.printing.prescription(
      patientId,
      prescriptionId,
      req,
      user,
      requestMeta(req),
    );
  }

  @Roles('doctor', 'nurse')
  @Post('print/lab-report/:labOrderId')
  async printLabReport(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('labOrderId', ParseUUIDPipe) labOrderId: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.printing.labReport(
      patientId,
      labOrderId,
      req,
      user,
      requestMeta(req),
    );
  }

  @Roles('doctor')
  @Post('print/discharge-letter/:admissionId')
  async printDischargeLetter(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('admissionId', ParseUUIDPipe) admissionId: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.printing.dischargeLetter(
      patientId,
      admissionId,
      req,
      user,
      requestMeta(req),
    );
  }
}
