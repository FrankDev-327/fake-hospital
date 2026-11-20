import { Controller, Get } from '@nestjs/common';
import { ProxyService } from './proxy.service.js';

/**
 * GET /status: how many copies of each service are ready. The frontend uses it to show a
 * "degraded" banner per feature instead of leaving staff guessing what's broken.
 */
@Controller('status')
export class StatusController {
  constructor(private readonly proxy: ProxyService) {}

  @Get()
  status() {
    return this.proxy.status();
  }
}
