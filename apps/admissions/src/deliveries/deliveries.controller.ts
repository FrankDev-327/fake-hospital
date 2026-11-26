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
import { AccessService } from '@hospital/access';
import { requestMeta } from '@hospital/audit-client';
import { CurrentUser, Roles } from '@hospital/auth';
import type { AuthUser } from '@hospital/contracts';
import { ZodPipe } from '@hospital/http';
import {
  CancelDeliveryBody,
  DeliveriesService,
  ListDeliveriesQuery,
  RegisterBirthBody,
} from './deliveries.service.js';

/**
 * Labor and births. A nurse or a doctor can do all of it (a mother can't wait for a doctor);
 * every route needs access to the mother (her care team).
 */
@Controller()
export class DeliveriesController {
  constructor(
    private readonly deliveries: DeliveriesService,
    private readonly access: AccessService,
  ) {}

  /** The mother is in labor (she must lie in a delivery ward). */
  @Roles('doctor', 'nurse')
  @Post('patients/:patientId/deliveries')
  async start(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.deliveries.start(patientId, user, requestMeta(req));
  }

  /** Who is in labor now (?status=in_labor, the default), among the caller's patients. */
  @Roles('doctor', 'nurse')
  @Get('deliveries')
  list(
    @Query(new ZodPipe(ListDeliveriesQuery)) query: ListDeliveriesQuery,
    @CurrentUser() user: AuthUser,
  ) {
    return this.deliveries.list(query, user);
  }

  @Roles('doctor', 'nurse')
  @Get('deliveries/:id')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.deliveries.get(id, user);
  }

  @Roles('doctor', 'nurse')
  @Post('deliveries/:id/cancel')
  @HttpCode(200)
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(CancelDeliveryBody)) body: CancelDeliveryBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.deliveries.cancel(id, body, user, requestMeta(req));
  }

  /**
   * A baby is born. 202: the baby's record, access and visit are made by the saga; poll
   * GET deliveries/:id (births[].status "ready") or wait for the live push.
   */
  @Roles('doctor', 'nurse')
  @Post('deliveries/:id/births')
  @HttpCode(202)
  registerBirth(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(RegisterBirthBody)) body: RegisterBirthBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.deliveries.registerBirth(id, body, user, requestMeta(req));
  }

  /** Resend the birth steps that timed out or failed (safe: every step is idempotent). */
  @Roles('doctor', 'nurse')
  @Post('deliveries/:id/births/:babyPatientId/retry')
  @HttpCode(202)
  retry(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('babyPatientId', ParseUUIDPipe) babyPatientId: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.deliveries.retryBirth(
      id,
      babyPatientId,
      user,
      requestMeta(req),
    );
  }
}
