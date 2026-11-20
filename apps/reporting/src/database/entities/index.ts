/**
 * Every reporting-service entity, listed explicitly. orm.ts uses this list for the app and the
 * TypeORM CLI. A new entity must be added here.
 */
import { OutboxEvent, ProcessedEvent } from '@hospital/events';
import { FACT_ENTITIES } from './facts.entities.js';

export const ENTITIES = [...FACT_ENTITIES, OutboxEvent, ProcessedEvent];
