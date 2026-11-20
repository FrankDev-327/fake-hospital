import { Global, Module } from '@nestjs/common';
import { AccessProjection } from './access.projection.js';
import { AccessService } from './access.service.js';
import { AccessCache } from './access-cache.js';

/**
 * In every service with patient data (needs EventsModule with consume: true, and the two
 * access tables + processed_events migrated, entities in the entity list).
 */
@Global()
@Module({
  providers: [AccessCache, AccessProjection, AccessService],
  exports: [AccessService],
})
export class AccessModule {}
