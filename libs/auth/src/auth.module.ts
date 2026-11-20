import { Module } from '@nestjs/common';
import type { DynamicModule, Provider } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { createRemoteJWKSet } from 'jose';
import type { JWTVerifyGetKey } from 'jose';
import { AuthGuard, JWKS } from './auth.guard.js';

/**
 * Every service except identity:
 *   AuthModule.forRoot({ jwksUrl: process.env.JWKS_URL })   // http://identity:3000/.well-known/jwks.json
 * Identity itself verifies with its own key, no HTTP call to itself:
 *   AuthModule.forRoot({ jwks: { inject: [TokenSigner], useFactory: (s) => s.localJwks() } })
 */
@Module({})
export class AuthModule {
  static forRoot(
    options:
      | { jwksUrl: string }
      | {
          jwks: {
            inject: unknown[];
            useFactory: (...deps: never[]) => JWTVerifyGetKey;
          };
        },
  ): DynamicModule {
    const jwksProvider: Provider =
      'jwksUrl' in options
        ? {
            provide: JWKS,
            // Keys are cached; an unknown kid (key rotation) triggers a refetch at most every 30s.
            useFactory: () =>
              createRemoteJWKSet(new URL(options.jwksUrl), {
                cooldownDuration: 30_000,
                cacheMaxAge: 10 * 60_000,
              }),
          }
        : {
            provide: JWKS,
            inject: options.jwks.inject as never[],
            useFactory: options.jwks.useFactory,
          };
    return {
      module: AuthModule,
      providers: [jwksProvider, { provide: APP_GUARD, useClass: AuthGuard }],
    };
  }
}
