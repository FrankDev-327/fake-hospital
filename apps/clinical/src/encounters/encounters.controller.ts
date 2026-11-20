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
import { requestMeta } from '@hospital/audit-client';
import { CurrentUser, Roles } from '@hospital/auth';
import type { AuthUser } from '@hospital/contracts';
import { ZodPipe } from '@hospital/http';
import { ClinicalAccess } from '../common/clinical-access.js';
import { EncountersService, StartEncounterBody } from './encounters.service.js';

@Controller('patients/:patientId/encounters')
export class EncountersController {
  constructor(
    private readonly encounters: EncountersService,
    private readonly access: ClinicalAccess,
  ) {}

  @Roles('doctor')
  @Post()
  async start(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Body(new ZodPipe(StartEncounterBody)) body: StartEncounterBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.encounters.start(patientId, body, user, requestMeta(req));
  }

  @Roles('doctor', 'nurse')
  @Get()
  async list(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @CurrentUser() user: AuthUser,
  ) {
    await this.access.require(user, patientId);
    return this.encounters.list(patientId);
  }

  @Roles('doctor', 'nurse')
  @Get(':id')
  async get(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    await this.access.require(user, patientId);
    return this.encounters.get(patientId, id);
  }

  @Roles('doctor')
  @Post(':id/finish')
  @HttpCode(200)
  async finish(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.encounters.finish(patientId, id, user, requestMeta(req));
  }

  @Roles('doctor')
  @Post(':id/cancel')
  @HttpCode(200)
  async cancel(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.encounters.cancel(patientId, id, user, requestMeta(req));
  }
}
