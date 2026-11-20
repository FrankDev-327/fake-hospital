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
import {
  AssignDoctorBody,
  AssignNurseBody,
  HandoverBody,
  ListDoctorNurseQuery,
  ListDoctorPatientQuery,
} from './assignments.schemas.js';
import { AssignmentsService } from './assignments.service.js';

/**
 * Who may see which patient. Admin only for now; whether reception or a head doctor may also
 * assign is still open (plan.md section 10).
 */
@Controller('assignments')
export class AssignmentsController {
  constructor(private readonly assignments: AssignmentsService) {}

  /** Doctor: my patient ids. Nurse: the patient ids of my doctors. */
  @Roles('doctor', 'nurse')
  @Get('mine')
  mine(@CurrentUser() user: AuthUser) {
    return this.assignments.mine(user);
  }

  @Roles('admin')
  @Post('doctor-patient')
  assignDoctor(
    @Body(new ZodPipe(AssignDoctorBody)) body: AssignDoctorBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.assignments.assignDoctor(body, user, requestMeta(req));
  }

  @Roles('admin')
  @Post('doctor-patient/handover')
  @HttpCode(200)
  handover(
    @Body(new ZodPipe(HandoverBody)) body: HandoverBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.assignments.handover(body, user, requestMeta(req));
  }

  @Roles('admin')
  @Post('doctor-patient/:id/end')
  @HttpCode(200)
  endDoctorPatient(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.assignments.endDoctorPatient(id, user, requestMeta(req));
  }

  @Roles('admin')
  @Get('doctor-patient')
  listDoctorPatient(
    @Query(new ZodPipe(ListDoctorPatientQuery)) query: ListDoctorPatientQuery,
  ) {
    return this.assignments.listDoctorPatient(query);
  }

  @Roles('admin')
  @Post('doctor-nurse')
  assignNurse(
    @Body(new ZodPipe(AssignNurseBody)) body: AssignNurseBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.assignments.assignNurse(body, user, requestMeta(req));
  }

  @Roles('admin')
  @Post('doctor-nurse/:id/end')
  @HttpCode(200)
  endDoctorNurse(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.assignments.endDoctorNurse(id, user, requestMeta(req));
  }

  @Roles('admin')
  @Get('doctor-nurse')
  listDoctorNurse(
    @Query(new ZodPipe(ListDoctorNurseQuery)) query: ListDoctorNurseQuery,
  ) {
    return this.assignments.listDoctorNurse(query);
  }
}
