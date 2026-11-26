import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Public } from '@hospital/auth';
import { ZodPipe } from '@hospital/http';
import { requestMeta } from '@hospital/audit-client';
import { AuthService } from './auth.service.js';
import type { Tokens } from './auth.service.js';
import { TokenService } from './token.service.js';

const LoginBody = z.object({
  email: z.email().max(254),
  // max length: argon2 cost grows with input, don't let anyone send megabytes
  password: z.string().min(1).max(200),
});

/**
 * The refresh token lives ONLY in this cookie, never in a JSON body:
 * - httpOnly: page JavaScript can't read it, so an XSS can't steal a 12 h session
 * - Secure: only over HTTPS (browsers treat http://localhost as secure, so dev works)
 * - SameSite=Strict: another site can't make the browser send it (no CSRF on refresh/logout)
 * - Path: sent only to the auth endpoints, not with every API call
 * The path is the one the BROWSER sees (through the gateway), not this service's own path.
 */
export const REFRESH_COOKIE = 'refresh_token';
const REFRESH_COOKIE_PATH = '/api/identity/auth';

const RefreshToken = z.string().min(20).max(200);

function readRefreshCookie(req: Request): string {
  const raw = req.headers.cookie ?? '';
  for (const part of raw.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === REFRESH_COOKIE) {
      // base64url token: nothing to URL-decode (and decodeURIComponent could throw on junk)
      const parsed = RefreshToken.safeParse(rest.join('='));
      if (parsed.success) return parsed.data;
    }
  }
  throw new UnauthorizedException({ error: 'invalid_refresh_token' });
}

/** Sets the cookie and returns the tokens WITHOUT the refresh token. */
function withRefreshCookie(res: Response, tokens: Tokens) {
  const { refreshToken, ...body } = tokens;
  res.cookie(REFRESH_COOKIE, refreshToken, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: REFRESH_COOKIE_PATH,
    expires: new Date(tokens.refreshTokenExpiresAt),
  });
  return body;
}

function clearRefreshCookie(res: Response) {
  res.clearCookie(REFRESH_COOKIE, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: REFRESH_COOKIE_PATH,
  });
}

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
  async login(
    @Body(new ZodPipe(LoginBody)) body: z.infer<typeof LoginBody>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const tokens = await this.auth.login(
      body.email,
      body.password,
      requestMeta(req),
    );
    return withRefreshCookie(res, tokens);
  }

  @Public()
  @Post('auth/refresh')
  @HttpCode(200)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    try {
      const tokens = await this.auth.refresh(
        readRefreshCookie(req),
        requestMeta(req),
      );
      return withRefreshCookie(res, tokens);
    } catch (error) {
      // a dead token stays dead: drop the cookie so the browser stops sending it
      clearRefreshCookie(res);
      throw error;
    }
  }

  /** Always 204, with or without a valid cookie (nothing to leak). */
  @Public()
  @Post('auth/logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    clearRefreshCookie(res);
    let token: string;
    try {
      token = readRefreshCookie(req);
    } catch {
      return;
    }
    await this.auth.logout(token, requestMeta(req));
  }

  /** Public keys other services verify access tokens with. */
  @Public()
  @Get('.well-known/jwks.json')
  jwks() {
    return this.tokens.jwks();
  }
}
