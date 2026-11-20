import {
  CreateDateColumn,
  PrimaryColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';

/** Every row gets a time-ordered UUIDv7 id (built into PostgreSQL 18) and a creation time. */
export abstract class BaseRow {
  @PrimaryColumn({ type: 'uuid', default: () => 'uuidv7()' })
  id: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}

/** Rows people edit: last change time + optimistic locking (409 instead of silent overwrite). */
export abstract class MutableRow extends BaseRow {
  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;

  @VersionColumn({ type: 'int' })
  version: number;
}
