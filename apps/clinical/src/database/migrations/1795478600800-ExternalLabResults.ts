import { TableColumn } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import { check } from '@hospital/db';

/**
 * Lab results from outside (a report the patient emailed, accepted by a doctor). They have no
 * visit and no order here, so:
 *   - lab_orders.source: internal (ordered here) | external (imported)
 *   - encounter_id becomes optional, but ONLY for external orders (CHECK)
 *   - source_document_id: the documents-service document the values came from
 * Expand-only change: existing rows are internal and keep their encounter.
 */
export class ExternalLabResults1795478600800 implements MigrationInterface {
  name = 'ExternalLabResults1795478600800';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.addColumns('lab_orders', [
      new TableColumn({ name: 'source', type: 'text', default: `'internal'` }),
      new TableColumn({
        name: 'source_document_id',
        type: 'uuid',
        isNullable: true,
      }),
    ]);
    await queryRunner.changeColumn(
      'lab_orders',
      'encounter_id',
      new TableColumn({ name: 'encounter_id', type: 'uuid', isNullable: true }),
    );
    await queryRunner.createCheckConstraints('lab_orders', [
      check('CHK_lab_orders_source', `"source" IN ('internal', 'external')`),
      check(
        'CHK_lab_orders_encounter',
        `"source" = 'external' OR "encounter_id" IS NOT NULL`,
      ),
      check(
        'CHK_lab_orders_source_document',
        `"source" = 'internal' OR "source_document_id" IS NOT NULL`,
      ),
    ]);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // only possible while no external orders exist (they have no encounter)
    await queryRunner.dropCheckConstraint(
      'lab_orders',
      'CHK_lab_orders_source_document',
    );
    await queryRunner.dropCheckConstraint(
      'lab_orders',
      'CHK_lab_orders_encounter',
    );
    await queryRunner.dropCheckConstraint(
      'lab_orders',
      'CHK_lab_orders_source',
    );
    await queryRunner.changeColumn(
      'lab_orders',
      'encounter_id',
      new TableColumn({
        name: 'encounter_id',
        type: 'uuid',
        isNullable: false,
      }),
    );
    await queryRunner.dropColumns('lab_orders', [
      'source_document_id',
      'source',
    ]);
  }
}
