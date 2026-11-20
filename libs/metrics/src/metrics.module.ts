import { Controller, Get, Header, Module, SetMetadata } from '@nestjs/common';
import type {
  DynamicModule,
  MiddlewareConsumer,
  NestModule,
} from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { PUBLIC_ROUTE } from '@hospital/contracts';
import { httpRequestDuration, registry, startMetrics } from './metrics.js';

/**
 * GET /metrics for Alloy to scrape (Prometheus text format). Public for the scraper on the
 * internal network; the gateway never forwards /metrics from outside.
 */
@SetMetadata(PUBLIC_ROUTE, true)
@Controller('metrics')
class MetricsController {
  @Get()
  @Header('Content-Type', registry.contentType)
  scrape() {
    return registry.metrics();
  }
}

/** Times every request; route = the TEMPLATE (/patients/:patientId), never the real URL. */
function httpMetrics(req: Request, res: Response, next: NextFunction) {
  const end = httpRequestDuration.startTimer();
  res.on('finish', () => {
    const route =
      (req.route as { path?: string } | undefined)?.path ?? 'unmatched';
    if (route === '/metrics' || route.startsWith('/health')) return;
    end({ method: req.method, route, status_code: String(res.statusCode) });
  });
  next();
}

@Module({})
export class MetricsModule implements NestModule {
  /** MetricsModule.forRoot('patients') */
  static forRoot(service: string): DynamicModule {
    startMetrics(service);
    return { module: MetricsModule, controllers: [MetricsController] };
  }

  configure(consumer: MiddlewareConsumer) {
    consumer.apply(httpMetrics).forRoutes('*');
  }
}
