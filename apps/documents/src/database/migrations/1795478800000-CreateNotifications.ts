import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  bool,
  check,
  createdAt,
  id,
  index,
  nullable,
  text,
  uuid,
} from '@hospital/db';
import { outboxEventsTable, processedEventsTable } from '@hospital/events';

/** Staff contact copy, sent notifications, outbox (audit records) and inbox (dedupe). */
export class CreateNotifications1795478800000 implements MigrationInterface {
  name = 'CreateNotifications1795478800000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'staff_contacts',
        columns: [
          { ...uuid('staff_id'), isPrimary: true },
          text('role'),
          text('email'),
          bool('is_active'),
          { name: 'version', type: 'int' },
        ],
      }),
    );
    await queryRunner.createTable(
      new Table({
        name: 'notifications',
        columns: [
          id(),
          text('kind'),
          uuid('source_event_id'),
          uuid('recipient_staff_id'),
          uuid('patient_id'),
          text('status'),
          text('error', nullable),
          text('provider_message_id', nullable),
          createdAt(),
        ],
        checks: [
          check('CHK_notifications_status', `"status" IN ('sent', 'failed')`),
          check(
            'CHK_notifications_error',
            `"status" = 'sent' OR "error" IS NOT NULL`,
          ),
        ],
        indices: [
          // one email per event, even if Kafka delivers it twice
          index('UQ_notifications_source_event_id', ['source_event_id'], {
            isUnique: true,
          }),
          index('IDX_notifications_recipient', [
            'recipient_staff_id',
            'created_at',
          ]),
        ],
      }),
    );
    await queryRunner.createTable(outboxEventsTable());
    await queryRunner.createTable(processedEventsTable());
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('processed_events');
    await queryRunner.dropTable('outbox_events');
    await queryRunner.dropTable('notifications');
    await queryRunner.dropTable('staff_contacts');
  }
}
