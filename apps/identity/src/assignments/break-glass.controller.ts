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
import { z } from 'zod';
import { requestMeta } from '@hospital/audit-client';
import { CurrentUser, Roles } from '@hospital/auth';
import type { AuthUser } from '@hospital/contracts';
import { ZodPipe } from '@hospital/http';
import { AssignmentsService } from './assignments.service.js';

const BreakGlassBody = z.object({
  patientId: z.uuid(),
  /** Why: read by the reviewer. A real sentence, not "x". */
  reason: z.string().trim().min(15).max(500),
});
type BreakGlassBody = z.infer<typeof BreakGlassBody>;

const ReviewBody = z.object({
  outcome: z.enum(['justified', 'unjustified']),
  note: z.string().trim().min(3).max(500).nullable().default(null),
});
type ReviewBody = z.infer<typeof ReviewBody>;

/**
 * Break-the-glass. A doctor takes emergency access (4 h); an admin reviews every use.
 * The access works in every service through the normal access events.
 */
@Controller('break-glass')
export class BreakGlassController {
  constructor(private readonly assignments: AssignmentsService) {}

  @Roles('doctor')
  @Post()
  breakGlass(
    @Body(new ZodPipe(BreakGlassBody)) body: BreakGlassBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.assignments.breakGlass(
      body.patientId,
      body.reason,
      user,
      requestMeta(req),
    );
  }

  @Roles('doctor')
  @Post(':id/end')
  @HttpCode(200)
  end(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.assignments.endEmergency(id, user, requestMeta(req));
  }

  @Roles('admin')
  @Get('review')
  reviewQueue() {
    return this.assignments.reviewQueue();
  }

  @Roles('admin')
  @Post(':id/review')
  review(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(ReviewBody)) body: ReviewBody,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.assignments.review(
      id,
      body.outcome,
      body.note,
      user,
      requestMeta(req),
    );
  }
}
