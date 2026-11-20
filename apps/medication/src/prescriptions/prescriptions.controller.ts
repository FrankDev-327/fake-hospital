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
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { AccessService } from '@hospital/access';
import { requestMeta } from '@hospital/audit-client';
import { CurrentUser, Roles } from '@hospital/auth';
import type { AuthUser } from '@hospital/contracts';
import { ZodPipe } from '@hospital/http';
import {
  AdministrationsService,
  RecordDoseBody,
} from '../administrations/administrations.service.js';
import {
  PrescribeBody,
  PrescriptionsService,
  StopBody,
} from './prescriptions.service.js';

const ListQuery = z.object({
  active: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
});
type ListQuery = z.infer<typeof ListQuery>;

const CatalogQuery = z.object({ q: z.string().trim().min(2).max(100) });
type CatalogQuery = z.infer<typeof CatalogQuery>;

/**
 * Doctors prescribe and stop; nurses (and doctors) record doses; both read.
 * Every route checks the shared access rule first (404 for someone else's patient).
 */
@Controller('patients/:patientId/prescriptions')
export class PrescriptionsController {
  constructor(
    private readonly prescriptions: PrescriptionsService,
    private readonly administrations: AdministrationsService,
    private readonly access: AccessService,
  ) {}

  @Roles('doctor')
  @Post()
  async prescribe(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Body(new ZodPipe(PrescribeBody)) body: PrescribeBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.prescriptions.prescribe(
      patientId,
      body,
      user,
      requestMeta(req),
    );
  }

  @Roles('doctor', 'nurse')
  @Get()
  async list(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Query(new ZodPipe(ListQuery)) query: ListQuery,
    @CurrentUser() user: AuthUser,
  ) {
    await this.access.require(user, patientId);
    return this.prescriptions.list(patientId, query.active);
  }

  @Roles('doctor', 'nurse')
  @Get(':id')
  async get(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    await this.access.require(user, patientId);
    return this.prescriptions.get(patientId, id);
  }

  @Roles('doctor')
  @Post(':id/stop')
  @HttpCode(200)
  async stop(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(StopBody)) body: StopBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.prescriptions.stop(patientId, id, body, user, requestMeta(req));
  }

  @Roles('doctor')
  @Post(':id/void')
  @HttpCode(200)
  async void(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(StopBody)) body: StopBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.prescriptions.void(patientId, id, body, user, requestMeta(req));
  }

  /** 201 for a new dose, 200 when the same idempotencyKey was already recorded (replay). */
  @Roles('nurse', 'doctor')
  @Post(':id/administrations')
  async recordDose(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(RecordDoseBody)) body: RecordDoseBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.access.require(user, patientId);
    const result = await this.administrations.record(
      patientId,
      id,
      body,
      user,
      requestMeta(req),
    );
    res.status(result.replayed ? 200 : 201);
    return result;
  }

  @Roles('doctor', 'nurse')
  @Get(':id/administrations')
  async listDoses(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    await this.access.require(user, patientId);
    return this.administrations.list(patientId, id);
  }
}

/** Drug catalog lookup for the prescribing form. Reference data, no patient. */
@Controller('medications')
export class CatalogController {
  constructor(private readonly dataSource: DataSource) {}

  @Roles('doctor', 'nurse', 'pharmacist')
  @Get()
  search(@Query(new ZodPipe(CatalogQuery)) query: CatalogQuery) {
    const term = query.q.replace(/[%_\\]/g, (c) => `\\${c}`); // LIKE wildcards are literal
    return this.dataSource.query(
      `SELECT id, name, active_ingredient AS "activeIngredient", atc_code AS "atcCode", form, strength
         FROM medications
        WHERE is_active AND (name ILIKE '%' || $1 || '%' OR active_ingredient ILIKE '%' || $1 || '%' OR atc_code ILIKE $1 || '%')
        ORDER BY name
        LIMIT 20`,
      [term],
    );
  }
}
