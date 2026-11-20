import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { requestMeta } from '@hospital/audit-client';
import { CurrentUser, Roles } from '@hospital/auth';
import type { AuthUser } from '@hospital/contracts';
import { ZodPipe } from '@hospital/http';
import { ClinicalAccess } from '../common/clinical-access.js';
import {
  AddAllergyBody,
  AllergiesService,
  UpdateAllergyBody,
} from './allergies.service.js';

@Roles('doctor', 'nurse')
@Controller('patients/:patientId/allergies')
export class AllergiesController {
  constructor(
    private readonly allergies: AllergiesService,
    private readonly access: ClinicalAccess,
  ) {}

  @Get()
  async list(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @CurrentUser() user: AuthUser,
  ) {
    await this.access.require(user, patientId);
    return this.allergies.list(patientId);
  }

  @Post()
  async add(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Body(new ZodPipe(AddAllergyBody)) body: AddAllergyBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.allergies.add(patientId, body, user, requestMeta(req));
  }

  @Patch(':id')
  async update(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(UpdateAllergyBody)) body: UpdateAllergyBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.allergies.update(patientId, id, body, user, requestMeta(req));
  }
}
