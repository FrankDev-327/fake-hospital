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
import { z } from 'zod';
import { requestMeta } from '@hospital/audit-client';
import { CurrentUser, Roles } from '@hospital/auth';
import type { AuthUser } from '@hospital/contracts';
import { ZodPipe } from '@hospital/http';
import { CONSENT_TYPES } from '../database/entities/consent.entity.js';
import { PatientAccessPolicy } from '../patients/patient-access.policy.js';
import { ConsentsService } from './consents.service.js';

const GrantConsentBody = z.object({
  type: z.enum(CONSENT_TYPES),
  documentId: z.uuid().nullable().default(null),
});
type GrantConsentBody = z.infer<typeof GrantConsentBody>;

/** Reception records consents (the patient signs at the desk); the treating team can see them. */
@Controller('patients/:patientId/consents')
export class ConsentsController {
  constructor(
    private readonly consents: ConsentsService,
    private readonly policy: PatientAccessPolicy,
  ) {}

  @Roles('receptionist', 'admin', 'doctor', 'nurse')
  @Get()
  async list(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @CurrentUser() user: AuthUser,
  ) {
    await this.policy.require(user, patientId);
    return { items: await this.consents.list(patientId) };
  }

  @Roles('receptionist', 'admin')
  @Post()
  grant(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Body(new ZodPipe(GrantConsentBody)) body: GrantConsentBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.consents.grant(
      patientId,
      body.type,
      body.documentId,
      user,
      requestMeta(req),
    );
  }

  @Roles('receptionist', 'admin')
  @Post(':id/revoke')
  @HttpCode(200)
  revoke(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.consents.revoke(patientId, id, user, requestMeta(req));
  }
}
