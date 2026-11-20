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
import {
  AdmissionsService,
  AdmitBody,
  TransferBody,
} from './admissions.service.js';
import { DischargeControl } from '../discharge/discharge-control.js';

/**
 * The care team admits and moves patients (doctor or nurse); only a doctor discharges.
 * Every route checks the shared access rule (404 for someone else's patient).
 */
@Controller('patients/:patientId/admissions')
export class AdmissionsController {
  constructor(
    private readonly admissions: AdmissionsService,
    private readonly access: AccessService,
    private readonly discharges: DischargeControl,
  ) {}

  @Roles('doctor', 'nurse')
  @Post()
  async admit(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Body(new ZodPipe(AdmitBody)) body: AdmitBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.admissions.admit(patientId, body, user, requestMeta(req));
  }

  @Roles('doctor', 'nurse')
  @Get()
  async list(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @CurrentUser() user: AuthUser,
  ) {
    await this.access.require(user, patientId);
    return this.admissions.list(patientId);
  }

  @Roles('doctor', 'nurse')
  @Get(':id')
  async get(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    await this.access.require(user, patientId);
    return this.admissions.get(patientId, id);
  }

  @Roles('doctor', 'nurse')
  @Post(':id/transfer')
  @HttpCode(200)
  async transfer(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(TransferBody)) body: TransferBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.admissions.transfer(
      patientId,
      id,
      body,
      user,
      requestMeta(req),
    );
  }

  /**
   * 202: the discharge runs as a saga across services. Poll GET :id (status, discharge.steps,
   * discharge.failure) or wait for the admission.changed push (SSE, slice 11).
   */
  @Roles('doctor')
  @Post(':id/discharge')
  @HttpCode(202)
  async discharge(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.admissions.requestDischarge(
      patientId,
      id,
      user,
      requestMeta(req),
    );
  }

  /** Resend the step that timed out (safe: every step is idempotent). */
  @Roles('doctor')
  @Post(':id/discharge/retry')
  @HttpCode(202)
  async retryDischarge(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.discharges.retry(patientId, id, user, requestMeta(req));
  }

  /** Give up the discharge (patient stays admitted). Only while the visit isn't closed yet. */
  @Roles('doctor')
  @Post(':id/discharge/abort')
  @HttpCode(200)
  async abortDischarge(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.discharges.abort(patientId, id, user, requestMeta(req));
  }
}
