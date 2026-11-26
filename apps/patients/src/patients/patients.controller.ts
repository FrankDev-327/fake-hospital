import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { requestMeta } from '@hospital/audit-client';
import { CurrentUser, Roles } from '@hospital/auth';
import type { AuthUser } from '@hospital/contracts';
import { ZodPipe } from '@hospital/http';
import { PatientAccessPolicy } from './patient-access.policy.js';
import {
  AddContactBody,
  RegisterPatientBody,
  SearchPatientsQuery,
  UpdatePatientBody,
} from './patients.schemas.js';
import { PatientsService } from './patients.service.js';
import { VisitorLookup, VisitorLookupQuery } from './visitor-lookup.js';

/**
 * Lab and pharmacy have no route here (they see work items, not patient records).
 * Every GET is audited by the AuditInterceptor; routes with :patientId record which patient.
 */
@Controller('patients')
export class PatientsController {
  constructor(
    private readonly patients: PatientsService,
    private readonly policy: PatientAccessPolicy,
    private readonly visitors: VisitorLookup,
  ) {}

  @Roles('receptionist', 'admin')
  @Post()
  register(
    @Body(new ZodPipe(RegisterPatientBody)) body: RegisterPatientBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.patients.register(body, user, requestMeta(req));
  }

  /** Front desk: find a patient by name (fuzzy), OIB or MBO. */
  @Roles('receptionist', 'admin')
  @Get('search')
  search(@Query(new ZodPipe(SearchPatientsQuery)) query: SearchPatientsQuery) {
    return this.patients.search(query);
  }

  /** Front desk: where is an admitted patient (ward + room). Hidden patients never match. */
  @Roles('receptionist')
  @Get('visitor-lookup')
  visitorLookup(
    @Query(new ZodPipe(VisitorLookupQuery)) query: VisitorLookupQuery,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.visitors.lookup(query, user, requestMeta(req));
  }

  /** Doctor/nurse: my patients. */
  @Roles('doctor', 'nurse')
  @Get('mine')
  mine(@CurrentUser() user: AuthUser) {
    return this.patients.mine(user);
  }

  @Roles('receptionist', 'admin', 'doctor', 'nurse')
  @Get(':patientId')
  async get(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @CurrentUser() user: AuthUser,
  ) {
    await this.policy.require(user, patientId);
    return this.patients.get(patientId);
  }

  /** Corrections to identity/contact details: reception and admin. */
  @Roles('receptionist', 'admin')
  @Patch(':patientId')
  update(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Body(new ZodPipe(UpdatePatientBody)) body: UpdatePatientBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.patients.update(patientId, body, user, requestMeta(req));
  }

  /** Mother of a newborn / babies of a mother. Same access as the patient itself. */
  @Roles('receptionist', 'admin', 'doctor', 'nurse')
  @Get(':patientId/relations')
  async relations(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @CurrentUser() user: AuthUser,
  ) {
    await this.policy.require(user, patientId);
    return this.patients.relations(patientId);
  }

  @Roles('receptionist', 'admin', 'doctor', 'nurse')
  @Get(':patientId/contacts')
  async listContacts(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @CurrentUser() user: AuthUser,
  ) {
    await this.policy.require(user, patientId);
    return this.patients.listContacts(patientId);
  }

  @Roles('receptionist', 'admin')
  @Post(':patientId/contacts')
  addContact(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Body(new ZodPipe(AddContactBody)) body: AddContactBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.patients.addContact(patientId, body, user, requestMeta(req));
  }
}
