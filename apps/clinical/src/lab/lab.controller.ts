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
import { z } from 'zod';
import { requestMeta } from '@hospital/audit-client';
import { CurrentUser, Roles } from '@hospital/auth';
import type { AuthUser } from '@hospital/contracts';
import { ZodPipe } from '@hospital/http';
import { ClinicalAccess } from '../common/clinical-access.js';
import {
  CorrectResultBody,
  EnterResultsBody,
  ExternalResultBody,
  LabService,
  OrderLabBody,
} from './lab.service.js';

const SeriesQuery = z.object({
  testCode: z
    .string()
    .trim()
    .regex(/^\d{1,7}-\d$/),
});
type SeriesQuery = z.infer<typeof SeriesQuery>;
const WorklistQuery = z.object({
  status: z.enum(['ordered', 'collected']).default('collected'),
});
type WorklistQuery = z.infer<typeof WorklistQuery>;

/** The lab test catalog: same for every logged-in user (no patient data, no role check). */
@Controller('lab-tests')
export class LabTestsController {
  constructor(private readonly lab: LabService) {}

  @Get()
  list() {
    return this.lab.catalog();
  }
}

/** The treating team's side: order, collect on the ward, read, acknowledge criticals. */
@Controller('patients/:patientId')
export class PatientLabController {
  constructor(
    private readonly lab: LabService,
    private readonly access: ClinicalAccess,
  ) {}

  @Roles('doctor')
  @Post('encounters/:encounterId/lab-orders')
  async order(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('encounterId', ParseUUIDPipe) encounterId: string,
    @Body(new ZodPipe(OrderLabBody)) body: OrderLabBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.lab.order(patientId, encounterId, body, user, requestMeta(req));
  }

  @Roles('doctor', 'nurse')
  @Get('lab-orders')
  async list(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @CurrentUser() user: AuthUser,
  ) {
    await this.access.require(user, patientId);
    return this.lab.listOrders(patientId);
  }

  @Roles('nurse', 'doctor')
  @Post('lab-orders/:id/collect')
  @HttpCode(200)
  async collect(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.lab.collect(id, patientId, user, requestMeta(req));
  }

  @Roles('doctor')
  @Post('lab-orders/:id/cancel')
  @HttpCode(200)
  async cancel(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.lab.cancel(id, patientId, user, requestMeta(req));
  }

  @Roles('doctor', 'nurse')
  @Get('lab-results')
  async series(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Query(new ZodPipe(SeriesQuery)) query: SeriesQuery,
    @CurrentUser() user: AuthUser,
  ) {
    await this.access.require(user, patientId);
    return this.lab.series(patientId, query.testCode);
  }

  /** A value from an external report (email intake), accepted by the doctor. */
  @Roles('doctor')
  @Post('lab-results/external')
  async importExternal(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Body(new ZodPipe(ExternalResultBody)) body: ExternalResultBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.lab.importExternal(patientId, body, user, requestMeta(req));
  }

  @Roles('doctor')
  @Post('lab-results/:id/acknowledge')
  async acknowledge(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.lab.acknowledge(patientId, id, user, requestMeta(req));
  }
}

/**
 * The lab's side: a worklist across patients (role based: lab techs aren't assigned to
 * patients). They see orders and tests, not charts.
 */
@Roles('lab_tech')
@Controller('lab')
export class LabWorkController {
  constructor(private readonly lab: LabService) {}

  @Get('worklist')
  worklist(@Query(new ZodPipe(WorklistQuery)) query: WorklistQuery) {
    return this.lab.worklist(query.status);
  }

  @Post('orders/:id/collect')
  @HttpCode(200)
  collect(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.lab.collect(id, null, user, requestMeta(req));
  }

  @Post('orders/:id/results')
  enterResults(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(EnterResultsBody)) body: EnterResultsBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.lab.enterResults(id, body, user, requestMeta(req));
  }

  @Post('results/:id/correct')
  correct(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(CorrectResultBody)) body: CorrectResultBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.lab.correct(id, body, user, requestMeta(req));
  }
}
