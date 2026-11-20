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
} from '@nestjs/common';
import type { Request } from 'express';
import { requestMeta } from '@hospital/audit-client';
import { CurrentUser, Roles } from '@hospital/auth';
import type { AuthUser } from '@hospital/contracts';
import { ZodPipe } from '@hospital/http';
import { ClinicalAccess } from '../common/clinical-access.js';
import {
  RecordVitalsBody,
  VitalsQuery,
  VitalsService,
  VoidVitalBody,
} from './vitals.service.js';

/** Nurses take most vitals; doctors can too. */
@Roles('doctor', 'nurse')
@Controller('patients/:patientId')
export class VitalsController {
  constructor(
    private readonly vitals: VitalsService,
    private readonly access: ClinicalAccess,
  ) {}

  @Post('encounters/:encounterId/vitals')
  async record(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('encounterId', ParseUUIDPipe) encounterId: string,
    @Body(new ZodPipe(RecordVitalsBody)) body: RecordVitalsBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.vitals.record(
      patientId,
      encounterId,
      body,
      user,
      requestMeta(req),
    );
  }

  @Get('vitals')
  async list(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Query(new ZodPipe(VitalsQuery)) query: VitalsQuery,
    @CurrentUser() user: AuthUser,
  ) {
    await this.access.require(user, patientId);
    return this.vitals.list(patientId, query);
  }

  @Post('vitals/:id/void')
  @HttpCode(200)
  async void(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(VoidVitalBody)) body: VoidVitalBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.vitals.void(patientId, id, body, user, requestMeta(req));
  }
}
