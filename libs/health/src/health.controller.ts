import {
  Controller,
  Get,
  HttpStatus,
  Inject,
  Res,
  SetMetadata,
} from '@nestjs/common';
import { PUBLIC_ROUTE } from '@hospital/contracts';
import type { Response } from 'express';
import { HEALTH_CHECKS } from './health.types.js';
import type { HealthCheck } from './health.types.js';

/** A check that takes longer than this counts as failed, so /health/ready never hangs. */
const CHECK_TIMEOUT_MS = 2_000;

const withTimeout = <T>(promise: Promise<T>, ms: number) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`timed out after ${ms}ms`)),
      ms,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });

/**
 * live:  the process is up. Used to decide "restart me". Never checks dependencies, otherwise
 *        a database outage would make every copy restart in a loop.
 * ready: this copy can serve requests (its own database answers). Used by the gateway and
 *        the orchestrator to decide "send me traffic". Kafka is NOT a readiness check on
 *        purpose: events wait in the outbox, so a Kafka outage must not take the service out.
 *
 * Responses never include error messages from dependencies (they can leak hosts or users),
 * only the check name and up/down.
 */
@SetMetadata(PUBLIC_ROUTE, true) // probes don't log in
@Controller('health')
export class HealthController {
  constructor(@Inject(HEALTH_CHECKS) private readonly checks: HealthCheck[]) {}

  @Get('live')
  live() {
    return { status: 'up' };
  }

  /**
   * up: everything fine. degraded: a non-critical dependency fails (still 200: keep sending
   * traffic). down: a critical one fails (503: the gateway skips this copy).
   */
  @Get('ready')
  async ready(@Res({ passthrough: true }) res: Response) {
    const results = await Promise.all(
      this.checks.map(async (check) => {
        try {
          await withTimeout(check.run(), CHECK_TIMEOUT_MS);
          return { name: check.name, critical: check.critical, up: true };
        } catch {
          return { name: check.name, critical: check.critical, up: false };
        }
      }),
    );
    const down = results.some((r) => !r.up && r.critical);
    const degraded = results.some((r) => !r.up && !r.critical);
    res.status(down ? HttpStatus.SERVICE_UNAVAILABLE : HttpStatus.OK);
    return {
      status: down ? 'down' : degraded ? 'degraded' : 'up',
      checks: Object.fromEntries(
        results.map((r) => [r.name, r.up ? 'up' : 'down']),
      ),
    };
  }
}
