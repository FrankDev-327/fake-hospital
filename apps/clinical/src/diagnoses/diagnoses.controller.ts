import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { requestMeta } from '@hospital/audit-client';
import { CurrentUser, Roles } from '@hospital/auth';
import type { AuthUser } from '@hospital/contracts';
import { ZodPipe } from '@hospital/http';
import { ClinicalAccess } from '../common/clinical-access.js';
import {
  AddDiagnosisBody,
  DiagnosesService,
  ReviseDiagnosisBody,
} from './diagnoses.service.js';

const ListDiagnosesQuery = z.object({
  history: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});
type ListDiagnosesQuery = z.infer<typeof ListDiagnosesQuery>;

const Icd10Query = z.object({ q: z.string().trim().min(2).max(100) });
type Icd10Query = z.infer<typeof Icd10Query>;

/** Diagnosing is for doctors; nurses can read them. */
@Controller('patients/:patientId')
export class DiagnosesController {
  constructor(
    private readonly diagnoses: DiagnosesService,
    private readonly access: ClinicalAccess,
  ) {}

  @Roles('doctor')
  @Post('encounters/:encounterId/diagnoses')
  async add(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('encounterId', ParseUUIDPipe) encounterId: string,
    @Body(new ZodPipe(AddDiagnosisBody)) body: AddDiagnosisBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.diagnoses.add(
      patientId,
      encounterId,
      body,
      user,
      requestMeta(req),
    );
  }

  @Roles('doctor')
  @Post('diagnoses/:id/revise')
  async revise(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(ReviseDiagnosisBody)) body: ReviseDiagnosisBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.diagnoses.revise(patientId, id, body, user, requestMeta(req));
  }

  @Roles('doctor', 'nurse')
  @Get('diagnoses')
  async list(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Query(new ZodPipe(ListDiagnosesQuery)) query: ListDiagnosesQuery,
    @CurrentUser() user: AuthUser,
  ) {
    await this.access.require(user, patientId);
    return this.diagnoses.list(patientId, query.history);
  }
}

/** Code lookup for the diagnosis form. Reference data, no patient involved. */
@Controller('icd10')
export class Icd10Controller {
  constructor(private readonly dataSource: DataSource) {}

  @Roles('doctor', 'nurse')
  @Get()
  search(@Query(new ZodPipe(Icd10Query)) query: Icd10Query) {
    const term = query.q.replace(/[%_\\]/g, (c) => `\\${c}`); // LIKE wildcards are literal
    return this.dataSource.query(
      `SELECT code, title, chapter FROM icd10_codes
        WHERE code ILIKE $1 || '%' OR title ILIKE '%' || $1 || '%'
        ORDER BY (code ILIKE $1 || '%') DESC, code
        LIMIT 20`,
      [term],
    );
  }
}
