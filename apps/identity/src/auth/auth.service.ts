import { Injectable, UnauthorizedException } from '@nestjs/common';
import { DataSource, IsNull } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { RefreshToken } from '../database/entities/refresh-token.entity.js';
import { Staff } from '../database/entities/staff.entity.js';
import { AuditPublisher } from '@hospital/audit-client';
import type { RequestMeta } from '@hospital/audit-client';
import { verifyPassword } from './password.js';
import { ACCESS_TOKEN_TTL_SECONDS, TokenService } from './token.service.js';
import { logins } from '../metrics.js';

export interface Tokens {
  accessToken: string;
  accessTokenExpiresIn: number;
  refreshToken: string;
  refreshTokenExpiresAt: string;
}

const invalidCredentials = () =>
  new UnauthorizedException({ error: 'invalid_credentials' });
const invalidRefresh = () =>
  new UnauthorizedException({ error: 'invalid_refresh_token' });

@Injectable()
export class AuthService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly tokens: TokenService,
    private readonly audit: AuditPublisher,
  ) {}

  /**
   * Same error for unknown email, wrong password and deactivated account, so the response
   * doesn't tell an attacker which emails exist. Every attempt is audited (ids only, never
   * the email that was typed).
   */
  async login(
    email: string,
    password: string,
    meta: RequestMeta,
  ): Promise<Tokens> {
    const staff = await this.dataSource
      .getRepository(Staff)
      .findOneBy({ email: email.trim().toLowerCase() });
    const passwordOk = await verifyPassword(staff?.passwordHash, password);

    if (!staff || !passwordOk || !staff.isActive) {
      await this.dataSource.transaction((m) =>
        this.audit.record(m, meta, {
          action: 'login_failed',
          actorId: staff?.id ?? null,
          actorRole: staff?.role ?? null,
          metadata: {
            reason: !staff
              ? 'unknown_email'
              : !passwordOk
                ? 'wrong_password'
                : 'inactive',
          },
        }),
      );
      logins.inc({ result: 'failed' });
      throw invalidCredentials();
    }

    return this.dataSource.transaction(async (m) => {
      await m.update(Staff, { id: staff.id }, { lastLoginAt: new Date() });
      await this.audit.record(m, meta, {
        action: 'login_succeeded',
        actorId: staff.id,
        actorRole: staff.role,
      });
      logins.inc({ result: 'succeeded' });
      return this.issue(m, staff);
    });
  }

  /**
   * Rotation: every refresh revokes the used token and returns a new one.
   * Reuse detection: a token that was already rotated being used again means two parties have
   * it (likely stolen). Then every session of that user is revoked; the real user logs in again.
   */
  async refresh(refreshToken: string, meta: RequestMeta): Promise<Tokens> {
    const hash = this.tokens.hash(refreshToken);
    const outcome = await this.dataSource.transaction(async (m) => {
      // FOR UPDATE: two parallel refreshes with the same token can't both succeed
      const row = await m.findOne(RefreshToken, {
        where: { tokenHash: hash },
        lock: { mode: 'pessimistic_write' },
      });
      if (!row) return { ok: false as const };

      if (row.revokedAt) {
        await m.update(
          RefreshToken,
          { staffId: row.staffId, revokedAt: IsNull() },
          { revokedAt: new Date() },
        );
        await this.audit.record(m, meta, {
          action: 'refresh_token_reused',
          actorId: row.staffId,
        });
        return { ok: false as const }; // commit the revocation, then answer 401
      }
      const staff = await m.findOneBy(Staff, { id: row.staffId });
      if (row.expiresAt <= new Date() || !staff?.isActive)
        return { ok: false as const };

      await m.update(RefreshToken, { id: row.id }, { revokedAt: new Date() });
      return { ok: true as const, tokens: await this.issue(m, staff) };
    });
    if (!outcome.ok) throw invalidRefresh();
    return outcome.tokens;
  }

  /** Revokes one session. Always 204, even for an unknown token (nothing to leak). */
  async logout(refreshToken: string, meta: RequestMeta): Promise<void> {
    await this.dataSource.transaction(async (m) => {
      const row = await m.findOneBy(RefreshToken, {
        tokenHash: this.tokens.hash(refreshToken),
        revokedAt: IsNull(),
      });
      if (!row) return;
      await m.update(RefreshToken, { id: row.id }, { revokedAt: new Date() });
      await this.audit.record(m, meta, {
        action: 'logout',
        actorId: row.staffId,
      });
    });
  }

  private async issue(m: EntityManager, staff: Staff): Promise<Tokens> {
    const refresh = this.tokens.newRefreshToken();
    await m.insert(RefreshToken, {
      staffId: staff.id,
      tokenHash: refresh.hash,
      expiresAt: refresh.expiresAt,
    });
    return {
      accessToken: await this.tokens.accessToken(staff.id, staff.role),
      accessTokenExpiresIn: ACCESS_TOKEN_TTL_SECONDS,
      refreshToken: refresh.token,
      refreshTokenExpiresAt: refresh.expiresAt.toISOString(),
    };
  }
}
