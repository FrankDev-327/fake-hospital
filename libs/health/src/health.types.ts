/** Injection token for the list of readiness checks. */
export const HEALTH_CHECKS = Symbol('HEALTH_CHECKS');

/**
 * One readiness check, declared like a Nest factory provider so it can inject what it needs
 * (e.g. the DataSource). useFactory returns the function that runs on every /health/ready.
 * It throws (or rejects) when the dependency is not usable.
 */
export interface HealthCheckDefinition {
  name: string;
  /**
   * false = this dependency failing makes the service "degraded", not "down": it still gets
   * traffic (e.g. stale allergy data: prescribing still works with an override). Default true.
   */
  critical?: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  inject?: any[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  useFactory: (...deps: any[]) => () => Promise<unknown>;
}

export interface HealthCheck {
  name: string;
  critical: boolean;
  run: () => Promise<unknown>;
}
