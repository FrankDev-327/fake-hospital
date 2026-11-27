import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { DataSource } from 'typeorm';
import { AccessService } from '@hospital/access';
import { requestMeta } from '@hospital/audit-client';
import { CurrentUser, Roles } from '@hospital/auth';
import type { AuthUser } from '@hospital/contracts';
import { ZodPipe } from '@hospital/http';
import {
  AppointmentsService,
  AvailabilityBody,
  BookBody,
  CancelBody,
  RangeQuery,
} from './appointments.service.js';
import { PatientCardsClient } from './patient-cards.client.js';

const FRONT_DESK = new Set(['receptionist', 'admin']);

/**
 * Who may do what:
 *   reception/admin: book, cancel, see any doctor's schedule (the front desk and the phone)
 *   doctor/nurse:    book, cancel and see appointments of patients they may see (access rule);
 *                    a doctor sees their own day list, a nurse her doctors' day lists
 *   working hours:   the doctor themself or admin
 */
@Controller()
export class AppointmentsController {
  constructor(
    private readonly appointments: AppointmentsService,
    private readonly access: AccessService,
    private readonly dataSource: DataSource,
    private readonly patientCards: PatientCardsClient,
  ) {}

  // ---- working hours and free slots ----

  @Roles('doctor', 'admin')
  @Post('doctors/:doctorId/availability')
  addAvailability(
    @Param('doctorId', ParseUUIDPipe) doctorId: string,
    @Body(new ZodPipe(AvailabilityBody)) body: AvailabilityBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.appointments.addAvailability(
      doctorId,
      body,
      user,
      requestMeta(req),
    );
  }

  @Roles('doctor', 'nurse', 'receptionist', 'admin')
  @Get('doctors/:doctorId/availability')
  listAvailability(@Param('doctorId', ParseUUIDPipe) doctorId: string) {
    return this.appointments.listAvailability(doctorId);
  }

  @Roles('doctor', 'admin')
  @Delete('doctors/:doctorId/availability/:id')
  @HttpCode(204)
  async removeAvailability(
    @Param('doctorId', ParseUUIDPipe) doctorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.appointments.removeAvailability(
      doctorId,
      id,
      user,
      requestMeta(req),
    );
  }

  @Roles('doctor', 'nurse', 'receptionist', 'admin')
  @Get('doctors/:doctorId/free-slots')
  freeSlots(
    @Param('doctorId', ParseUUIDPipe) doctorId: string,
    @Query(new ZodPipe(RangeQuery)) range: RangeQuery,
  ) {
    return this.appointments.freeSlots(doctorId, range);
  }

  @Roles('doctor', 'nurse', 'receptionist', 'admin')
  @Get('doctors/:doctorId/appointments')
  async schedule(
    @Param('doctorId', ParseUUIDPipe) doctorId: string,
    @Query(new ZodPipe(RangeQuery)) range: RangeQuery,
    @CurrentUser() user: AuthUser,
  ) {
    await this.requireScheduleAccess(user, doctorId);
    const rows = await this.appointments.doctorSchedule(doctorId, range);
    // Names from the patients service: the front desk can't work from ids, and a doctor's
    // first-visit patients aren't assigned to them yet, so they couldn't look them up.
    // Who may see this list is decided above (schedule access), not by patient access.
    const cards = await this.patientCards.cards(rows.map((r) => r.patientId));
    return {
      items: rows.map((r) => ({
        ...r,
        patient: cards?.get(r.patientId) ?? null,
      })),
      /** false = patients service unreachable: times are right, names are missing */
      patientNamesAvailable: cards !== null,
    };
  }

  // ---- appointments ----

  @Roles('doctor', 'nurse', 'receptionist', 'admin')
  @Post('appointments')
  async book(
    @Body(new ZodPipe(BookBody)) body: BookBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    if (!FRONT_DESK.has(user.role))
      await this.access.require(user, body.patientId);
    return this.appointments.book(body, user, requestMeta(req));
  }

  @Roles('doctor', 'nurse', 'receptionist', 'admin')
  @Get('patients/:patientId/appointments')
  async forPatient(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @CurrentUser() user: AuthUser,
  ) {
    if (!FRONT_DESK.has(user.role)) await this.access.require(user, patientId);
    return { items: await this.appointments.patientAppointments(patientId) };
  }

  @Roles('doctor', 'nurse', 'receptionist', 'admin')
  @Post('appointments/:id/cancel')
  @HttpCode(200)
  async cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(CancelBody)) body: CancelBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const a = await this.appointments.get(id);
    if (!FRONT_DESK.has(user.role))
      await this.access.require(user, a.patientId);
    return this.appointments.cancel(id, body, user, requestMeta(req));
  }

  @Roles('doctor', 'nurse')
  @Post('appointments/:id/complete')
  @HttpCode(200)
  async complete(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const a = await this.appointments.get(id);
    await this.requireScheduleAccess(user, a.doctorId);
    return this.appointments.close(id, 'completed', user, requestMeta(req));
  }

  @Roles('doctor', 'nurse')
  @Post('appointments/:id/no-show')
  @HttpCode(200)
  async noShow(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const a = await this.appointments.get(id);
    await this.requireScheduleAccess(user, a.doctorId);
    return this.appointments.close(id, 'no_show', user, requestMeta(req));
  }

  /** Front desk: any doctor. Doctor: own. Nurse: doctors she is assigned to. */
  private async requireScheduleAccess(user: AuthUser, doctorId: string) {
    if (
      FRONT_DESK.has(user.role) ||
      (user.role === 'doctor' && user.id === doctorId)
    )
      return;
    if (user.role === 'nurse') {
      const [row] = (await this.dataSource.query(
        `SELECT 1 FROM access_doctor_nurse
          WHERE nurse_id = $1 AND doctor_id = $2
            AND starts_at <= now() AND (ends_at IS NULL OR ends_at > now())`,
        [user.id, doctorId],
      )) as unknown[];
      if (row) return;
    }
    throw new ForbiddenException({ error: 'not_your_schedule' });
  }
}
