import type { MigrationInterface, QueryRunner } from 'typeorm';
import { TableForeignKey } from 'typeorm';
import { check, index } from '@hospital/db';

/**
 * Vital signs. Raw SQL where the QueryRunner API can't express it:
 *   1. PARTITION BY RANGE (recorded_at): this month + 2 + DEFAULT (partitionMaintenance in the
 *      app keeps creating the next months)
 *   2. the protection trigger: only active -> entered_in_error (with a reason), no DELETE
 * CHECKs, indexes and the FK go through the API (on a partitioned table they apply to every
 * partition).
 */
export class CreateObservations1795478600600 implements MigrationInterface {
  name = 'CreateObservations1795478600600';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "observations" (
        "id" uuid NOT NULL,
        "recorded_at" timestamptz NOT NULL,
        "encounter_id" uuid NOT NULL,
        "patient_id" uuid NOT NULL,
        "type" text NOT NULL,
        "value_enc" bytea NOT NULL,
        "value2_enc" bytea,
        "unit" text NOT NULL,
        "status" text NOT NULL DEFAULT 'active',
        "error_reason" text,
        "recorded_by" uuid NOT NULL,
        CONSTRAINT "PK_observations" PRIMARY KEY ("id", "recorded_at")
      ) PARTITION BY RANGE ("recorded_at")
    `);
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
            'CREATE TABLE %I PARTITION OF "observations" FOR VALUES FROM (%L) TO (%L)',
            'observations_' || to_char(p_from, 'YYYY_MM'), p_from, p_to
          );
        END LOOP;
      END
      $$
    `);
    await queryRunner.query(
      `CREATE TABLE "observations_default" PARTITION OF "observations" DEFAULT`,
    );

    await queryRunner.query(`
      CREATE FUNCTION protect_observation() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'UPDATE'
           AND OLD.status = 'active' AND NEW.status = 'entered_in_error'
           AND NEW.error_reason IS NOT NULL
           AND (NEW.id, NEW.recorded_at, NEW.encounter_id, NEW.patient_id, NEW.type, NEW.value_enc, NEW.unit, NEW.recorded_by)
               = (OLD.id, OLD.recorded_at, OLD.encounter_id, OLD.patient_id, OLD.type, OLD.value_enc, OLD.unit, OLD.recorded_by)
           AND NEW.value2_enc IS NOT DISTINCT FROM OLD.value2_enc
        THEN
          RETURN NEW;
        END IF;
        RAISE EXCEPTION 'observation % can only be marked entered_in_error (%)', OLD.id, TG_OP
          USING ERRCODE = 'restrict_violation';
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER "trg_observations_protect"
        BEFORE UPDATE OR DELETE ON "observations"
        FOR EACH ROW EXECUTE FUNCTION protect_observation()
    `);

    await queryRunner.createCheckConstraints('observations', [
      check(
        'CHK_observations_type',
        `"type" IN ('bp', 'pulse', 'resp_rate', 'temperature', 'spo2', 'weight', 'height', 'pain', 'glucose')`,
      ),
      check(
        'CHK_observations_status',
        `"status" IN ('active', 'entered_in_error')`,
      ),
      check(
        'CHK_observations_value2',
        `("type" = 'bp') = ("value2_enc" IS NOT NULL)`,
      ),
      check(
        'CHK_observations_error_reason',
        `"status" = 'active' OR "error_reason" IS NOT NULL`,
      ),
    ]);
    await queryRunner.createIndices('observations', [
      // vitals chart: one patient, one type, a time range
      index('IDX_observations_patient_type_time', [
        'patient_id',
        'type',
        'recorded_at',
      ]),
      index('IDX_observations_encounter_id', ['encounter_id']),
    ]);
    await queryRunner.createForeignKey(
      'observations',
      new TableForeignKey({
        columnNames: ['encounter_id'],
        referencedTableName: 'encounters',
        referencedColumnNames: ['id'],
        onDelete: 'RESTRICT',
        onUpdate: 'NO ACTION',
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "observations"`); // partitions, indexes, trigger go with it
    await queryRunner.query(`DROP FUNCTION protect_observation()`);
  }
}
