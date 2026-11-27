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
import { CurrentUser, Roles } from '@hospital/auth';
import type { AuthUser } from '@hospital/contracts';
import { ZodPipe } from '@hospital/http';
import { requestMeta } from '@hospital/audit-client';
import { CreateStaffBody, ListStaffQuery } from './staff.schemas.js';
import { StaffService } from './staff.service.js';

@Controller('staff')
export class StaffController {
  constructor(private readonly staff: StaffService) {}

  /** Anyone logged in: their own profile. */
  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.staff.get(user.id);
  }

  @Roles('admin')
  @Get()
  list(@Query(new ZodPipe(ListStaffQuery)) query: ListStaffQuery) {
    return this.staff.list(query);
  }

  /**
   * Active doctors (cards only). The front desk picks a doctor to see and book their schedule;
   * nurses and doctors pick one for a newborn's primary doctor. Declared before ':id'.
   */
  @Roles('receptionist', 'admin', 'nurse', 'doctor')
  @Get('doctors')
  doctors() {
    return this.staff.directory('doctor');
  }

  /** Active nurses (cards only), for the birth form's "who helped" list. */
  @Roles('nurse', 'doctor')
  @Get('nurses')
  nurses() {
    return this.staff.directory('nurse');
  }

  /**
   * Staff card for any logged-in staff: who wrote, prescribed or signed something (names on
   * screens and printed documents). Name, role, department, license only: no email, no login data.
   */
  @Get(':id/card')
  card(@Param('id', ParseUUIDPipe) id: string) {
    return this.staff.card(id);
  }

  @Roles('admin')
  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.staff.get(id);
  }

  @Roles('admin')
  @Post()
  create(
    @Body(new ZodPipe(CreateStaffBody)) body: CreateStaffBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.staff.create(body, user, requestMeta(req));
  }
}
