import { Table } from 'typeorm';
import {
  createdAt,
  id,
  index,
  nullable,
  text,
  timestamp,
  uuid,
} from '@hospital/db';

/**
 * Table definitions for the migrations of every service that uses the outbox / inbox.
 * Migrations that already ran depend on what these return: never change them, add a
 * new function (and a new migration) instead.
 */
export const outboxEventsTable = () =>
  new Table({
    name: 'outbox_events',
    columns: [
      id(),
      text('topic'),
      text('key'),
      text('type'),
      { name: 'payload', type: 'jsonb' },
      text('request_id', { isNullable: true }),
      createdAt(),
      timestamp('published_at', nullable),
      { name: 'attempts', type: 'int', default: 0 },
    ],
    indices: [
      index('IDX_outbox_events_unpublished', ['id'], {
        where: '"published_at" IS NULL',
      }),
    ],
  });

export const processedEventsTable = () =>
  new Table({
    name: 'processed_events',
    columns: [
      { ...uuid('event_id'), isPrimary: true },
      { ...text('handler'), isPrimary: true },
      timestamp('processed_at', { default: 'now()' }),
    ],
  });
