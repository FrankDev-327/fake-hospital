import type { MigrationInterface, QueryRunner } from 'typeorm';
import { check, index, oneOf } from '@hospital/db';

const ROLES = [
  'doctor',
  'nurse',
  'lab_tech',
  'pharmacist',
  'receptionist',
  'admin',
];

/**
 * The audit log. Two parts need raw SQL because the QueryRunner API can't express them:
 * 1. PARTITION BY RANGE (monthly partitions + a DEFAULT one as a safety net). A scheduled job
 *    will create the next months ahead of time; old months are dropped as whole partitions.
 * 2. Append-only trigger: UPDATE and DELETE raise an error.
 * The CHECK and indexes go through the API (on a partitioned table they apply to every partition).
 */
export class CreateAuditEvents1795478400400 implements MigrationInterface {
  name = 'CreateAuditEvents1795478400400';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Partitioned table. The partition key must be part of the primary key.
    await queryRunner.query(`
      CREATE TABLE "audit_events" (
        "id" bigint GENERATED ALWAYS AS IDENTITY,
        "occurred_at" timestamptz NOT NULL DEFAULT now(),
        "actor_id" uuid,
        "actor_role" text,
        "action" text NOT NULL,
        "entity_type" text,
        "entity_id" uuid,
        "patient_id" uuid,
        "ip" inet,
        "user_agent" text,
        "request_id" text,
        "reason" text,
        "metadata" jsonb,
        CONSTRAINT "PK_audit_events" PRIMARY KEY ("id", "occurred_at")
      ) PARTITION BY RANGE ("occurred_at")
    `);

    // This month and the next two, then DEFAULT for anything outside them.
    await queryRunner.query(`
      DO $$
      DECLARE
        month_start date := date_trunc('month', now())::date;
        p_from date;
        p_to date;
      BEGIN
        FOR i IN 0..2 LOOP
          p_from := (month_start + make_interval(months => i))::date;
          p_to := (month_start + make_interval(months => i + 1))::date;
          EXECUTE format(
            'CREATE TABLE %I PARTITION OF "audit_events" FOR VALUES FROM (%L) TO (%L)',
            'audit_events_' || to_char(p_from, 'YYYY_MM'), p_from, p_to
          );
        END LOOP;
      END
      $$
    `);
    await queryRunner.query(
      `CREATE TABLE "audit_events_default" PARTITION OF "audit_events" DEFAULT`,
    );

    // 2. Append-only.
    await queryRunner.query(`
      CREATE FUNCTION reject_append_only_change() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
          USING ERRCODE = 'restrict_violation';
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER "trg_audit_events_append_only"
        BEFORE UPDATE OR DELETE ON "audit_events"
        FOR EACH ROW EXECUTE FUNCTION reject_append_only_change()
    `);

    // Through the API.
    await queryRunner.createCheckConstraint(
      'audit_events',
      check(
        'CHK_audit_events_actor_role',
        `"actor_role" IS NULL OR ${oneOf('actor_role', ROLES)}`,
      ),
    );
    await queryRunner.createIndices('audit_events', [
      index('IDX_audit_events_patient_id_occurred_at', [
        'patient_id',
        'occurred_at',
      ]),
      index('IDX_audit_events_actor_id_occurred_at', [
        'actor_id',
        'occurred_at',
      ]),
    ]);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Dropping the parent drops every partition, the indexes and the trigger.
    await queryRunner.query(`DROP TABLE "audit_events"`);
    await queryRunner.query(`DROP FUNCTION reject_append_only_change()`);
  }
}
