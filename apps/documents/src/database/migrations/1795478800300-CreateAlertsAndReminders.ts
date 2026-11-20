import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  check,
  createdAt,
  index,
  nullable,
  text,
  textDefault,
  timestamp,
  uuid,
} from '@hospital/db';

/** Critical result escalation state and appointment reminders. */
export class CreateAlertsAndReminders1795478800300 implements MigrationInterface {
  name = 'CreateAlertsAndReminders1795478800300';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'critical_alerts',
        columns: [
          { ...uuid('lab_result_id'), isPrimary: true },
          uuid('patient_id'),
          uuid('lab_order_id'),
          uuid('ordered_by'),
          { ...createdAt(), name: 'raised_at' },
          { name: 'level', type: 'int', default: 0 },
          timestamp('next_escalation_at', nullable),
          timestamp('acknowledged_at', nullable),
        ],
        checks: [check('CHK_critical_alerts_level', '"level" BETWEEN 0 AND 2')],
        indices: [
          index('IDX_critical_alerts_due', ['next_escalation_at'], {
            where:
              '"acknowledged_at" IS NULL AND "next_escalation_at" IS NOT NULL',
          }),
        ],
      }),
    );
    await queryRunner.createTable(
      new Table({
        name: 'appointment_reminders',
        columns: [
          { ...uuid('appointment_id'), isPrimary: true },
          uuid('patient_id'),
          timestamp('starts_at'),
          text('appointment_status'),
          text('status', textDefault('pending')),
          timestamp('handled_at', nullable),
          { name: 'version', type: 'int' },
        ],
        checks: [
          check(
            'CHK_appointment_reminders_status',
            `"status" IN ('pending', 'sent', 'no_email', 'failed', 'not_needed')`,
          ),
        ],
        indices: [
          index('IDX_appointment_reminders_due', ['starts_at'], {
            where: `"status" = 'pending'`,
          }),
        ],
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('appointment_reminders');
    await queryRunner.dropTable('critical_alerts');
  }
}
