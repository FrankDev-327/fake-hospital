import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  bytes,
  createdAt,
  fk,
  id,
  index,
  nullable,
  timestamp,
  unique,
  uuid,
} from '@hospital/db';

export class CreateRefreshTokens1795478400200 implements MigrationInterface {
  name = 'CreateRefreshTokens1795478400200';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'refresh_tokens',
        columns: [
          id(),
          createdAt(),
          uuid('staff_id'),
          bytes('token_hash'),
          timestamp('expires_at'),
          timestamp('revoked_at', nullable),
        ],
        uniques: [unique('UQ_refresh_tokens_token_hash', ['token_hash'])],
        indices: [index('IDX_refresh_tokens_staff_id', ['staff_id'])],
        foreignKeys: [fk('staff_id', 'staff')],
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('refresh_tokens');
  }
}
