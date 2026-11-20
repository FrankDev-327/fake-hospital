/** Every audit entity, listed explicitly (see apps/identity for the same pattern). */
import { ProcessedEvent } from '@hospital/events';
import { AuditEvent } from './audit-event.entity.js';

export const ENTITIES = [AuditEvent, ProcessedEvent];

export { AuditEvent };
