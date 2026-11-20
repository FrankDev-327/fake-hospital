import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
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
  AmendNoteBody,
  CreateNoteBody,
  EditNoteBody,
  NotesService,
  VoidNoteBody,
} from './notes.service.js';

const ListNotesQuery = z.object({ encounterId: z.uuid().optional() });
type ListNotesQuery = z.infer<typeof ListNotesQuery>;

/** Doctors write soap/procedure/discharge notes, nurses nursing notes (checked in the service). */
@Roles('doctor', 'nurse')
@Controller('patients/:patientId')
export class NotesController {
  constructor(
    private readonly notes: NotesService,
    private readonly access: ClinicalAccess,
  ) {}

  @Post('encounters/:encounterId/notes')
  async create(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('encounterId', ParseUUIDPipe) encounterId: string,
    @Body(new ZodPipe(CreateNoteBody)) body: CreateNoteBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.notes.create(
      patientId,
      encounterId,
      body,
      user,
      requestMeta(req),
    );
  }

  @Get('notes')
  async list(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Query(new ZodPipe(ListNotesQuery)) query: ListNotesQuery,
    @CurrentUser() user: AuthUser,
  ) {
    await this.access.require(user, patientId);
    return this.notes.list(patientId, query.encounterId, user);
  }

  @Patch('notes/:id')
  async edit(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(EditNoteBody)) body: EditNoteBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.notes.edit(patientId, id, body, user, requestMeta(req));
  }

  @Delete('notes/:id')
  @HttpCode(204)
  async discard(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    await this.notes.discard(patientId, id, user, requestMeta(req));
  }

  @Post('notes/:id/sign')
  @HttpCode(200)
  async sign(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.notes.sign(patientId, id, user, requestMeta(req));
  }

  @Post('notes/:id/amend')
  async amend(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(AmendNoteBody)) body: AmendNoteBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.notes.amend(patientId, id, body, user, requestMeta(req));
  }

  @Post('notes/:id/void')
  @HttpCode(200)
  async void(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(VoidNoteBody)) body: VoidNoteBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.access.require(user, patientId);
    return this.notes.void(patientId, id, body, user, requestMeta(req));
  }
}
