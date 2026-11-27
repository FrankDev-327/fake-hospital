import {
  BadRequestException,
  Controller,
  Get,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AccessService } from '@hospital/access';
import { CurrentUser, Roles } from '@hospital/auth';
import type { AuthUser } from '@hospital/contracts';
import { LiveHub } from './live-hub.js';

const MAX_PATIENTS = 50;
const MAX_WARDS = 20;
/** who may see ward boards (same as GET /admissions/wards/:id/beds) */
const BOARD_ROLES = new Set(['doctor', 'nurse', 'receptionist', 'admin']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /stream?patients=<id>,<id>&wards=<id>,<id>  (Server-Sent Events, text/event-stream)
 *
 * The screen says which patients it shows; each is access-checked now (silently dropped if
 * not allowed: no hint whether it exists). wards = ward boards on screen: it then also gets
 * { type: 'bed.changed', wardId } when beds there change (roles that may see boards only). Browsers' EventSource can't send the Authorization
 * header, so the frontend uses a fetch-based SSE client (a token in the URL would end up in logs).
 */
@Roles('doctor', 'nurse', 'receptionist', 'admin', 'lab_tech', 'pharmacist')
@Controller('stream')
export class StreamController {
  constructor(
    private readonly hub: LiveHub,
    private readonly access: AccessService,
  ) {}

  @Get()
  async open(
    @Query('patients') patients: string | undefined,
    @Query('wards') wards: string | undefined,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const ids = (patients ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (ids.length > MAX_PATIENTS || ids.some((id) => !UUID.test(id))) {
      throw new BadRequestException({ error: 'patients_must_be_up_to_50_ids' });
    }
    const wardIds = (wards ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (wardIds.length > MAX_WARDS || wardIds.some((id) => !UUID.test(id))) {
      throw new BadRequestException({ error: 'wards_must_be_up_to_20_ids' });
    }
    const followedWards = new Set(BOARD_ROLES.has(user.role) ? wardIds : []);
    const allowed = new Set<string>();
    for (const id of ids)
      if (await this.access.canSee(user, id)) allowed.add(id);

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no'); // no proxy buffering
    res.flushHeaders();
    res.write(
      `event: ready\ndata: ${JSON.stringify({ patients: allowed.size, wards: followedWards.size })}\n\n`,
    );
    this.hub.add({ user, res, patients: allowed, wards: followedWards });
    req.on('close', () => res.end());
  }
}
