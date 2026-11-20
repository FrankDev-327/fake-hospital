import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { Public } from '@hospital/auth';
import { ZodPipe } from '@hospital/http';
import { requestMeta } from '@hospital/audit-client';
import { AuthService } from './auth.service.js';
import { TokenService } from './token.service.js';

const LoginBody = z.object({
  email: z.email().max(254),
  // max length: argon2 cost grows with input, don't let anyone send megabytes
  password: z.string().min(1).max(200),
});
const RefreshBody = z.object({ refreshToken: z.string().min(20).max(200) });

@Controller()
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly tokens: TokenService,
  ) {}

  /** Brute force protection (rate limit per IP + email) comes with the gateway hardening. */
  @Public()
  @Post('auth/login')
  @HttpCode(200)
  login(
    @Body(new ZodPipe(LoginBody)) body: z.infer<typeof LoginBody>,
    @Req() req: Request,
  ) {
    return this.auth.login(body.email, body.password, requestMeta(req));
  }

  @Public()
  @Post('auth/refresh')
  @HttpCode(200)
  refresh(
    @Body(new ZodPipe(RefreshBody)) body: z.infer<typeof RefreshBody>,
    @Req() req: Request,
  ) {
    return this.auth.refresh(body.refreshToken, requestMeta(req));
  }

  @Public()
  @Post('auth/logout')
  @HttpCode(204)
  async logout(
    @Body(new ZodPipe(RefreshBody)) body: z.infer<typeof RefreshBody>,
    @Req() req: Request,
  ) {
    await this.auth.logout(body.refreshToken, requestMeta(req));
  }

  /** Public keys other services verify access tokens with. */
  @Public()
  @Get('.well-known/jwks.json')
  jwks() {
    return this.tokens.jwks();
  }
}
