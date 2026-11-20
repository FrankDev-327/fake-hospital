import type { MigrationInterface, QueryRunner } from 'typeorm';
import { check } from '@hospital/db';

/** Discharge saga steps can now be waiting (not sent yet) and timed_out (no reply in time). */
export class DischargeStepTimeouts1795478900200 implements MigrationInterface {
  name = 'DischargeStepTimeouts1795478900200';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropCheckConstraint(
      'discharge_steps',
      'CHK_discharge_steps_status',
    );
    await queryRunner.createCheckConstraint(
      'discharge_steps',
      check(
        'CHK_discharge_steps_status',
        `"status" IN ('waiting', 'pending', 'done', 'failed', 'timed_out')`,
      ),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // map the new states back so the old CHECK holds
    await queryRunner.query(
      `UPDATE discharge_steps SET status = 'pending' WHERE status IN ('waiting', 'timed_out')`,
    );
    await queryRunner.dropCheckConstraint(
      'discharge_steps',
      'CHK_discharge_steps_status',
    );
    await queryRunner.createCheckConstraint(
      'discharge_steps',
      check(
        'CHK_discharge_steps_status',
        `"status" IN ('pending', 'done', 'failed')`,
      ),
    );
  }
}
