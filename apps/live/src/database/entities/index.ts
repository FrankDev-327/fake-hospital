/**
 * The live service only keeps the access copy (who may see whom) to filter pushes, plus the
 * inbox for its consumer. No patient data at all.
 */
import { ACCESS_ENTITIES } from '@hospital/access';
import { OutboxEvent, ProcessedEvent } from '@hospital/events';

export const ENTITIES = [...ACCESS_ENTITIES, OutboxEvent, ProcessedEvent];
