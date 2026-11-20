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
import { requestMeta } from '@hospital/audit-client';
import { CurrentUser, Roles } from '@hospital/auth';
import type { AuthUser } from '@hospital/contracts';
import { ZodPipe } from '@hospital/http';
import {
  CreateCodeBody,
  CreateWardBody,
  WardsService,
} from './wards.service.js';

@Controller()
export class WardsController {
  constructor(private readonly wards: WardsService) {}

  @Roles('doctor', 'nurse', 'receptionist', 'admin')
  @Get('wards')
  list() {
    return this.wards.listWards();
  }

  /** Bed board: free/occupied for everyone; who is in the bed only for their own care team. */
  @Roles('doctor', 'nurse', 'receptionist', 'admin')
  @Get('wards/:id/beds')
  board(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.wards.board(id, user);
  }

  @Roles('admin')
  @Post('wards')
  createWard(
    @Body(new ZodPipe(CreateWardBody)) body: CreateWardBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.wards.createWard(body, user, requestMeta(req));
  }

  @Roles('admin')
  @Post('wards/:id/rooms')
  createRoom(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(CreateCodeBody)) body: CreateCodeBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.wards.createRoom(id, body, user, requestMeta(req));
  }

  @Roles('admin')
  @Post('rooms/:id/beds')
  createBed(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(CreateCodeBody)) body: CreateCodeBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.wards.createBed(id, body, user, requestMeta(req));
  }

  @Roles('admin', 'nurse')
  @Post('beds/:id/deactivate')
  @HttpCode(200)
  deactivate(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.wards.setBedActive(id, false, user, requestMeta(req));
  }

  @Roles('admin', 'nurse')
  @Post('beds/:id/activate')
  @HttpCode(200)
  activate(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.wards.setBedActive(id, true, user, requestMeta(req));
  }
}
