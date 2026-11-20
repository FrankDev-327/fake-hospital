import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { FieldCrypto } from './field-crypto.js';
import type { RecordKey } from './field-crypto.js';
import { PatientKey } from './patient-key.entity.js';

/**
 * One data key per patient per service (patient_keys table), and sealing/opening fields with it.
 * Used by every service that stores free-text health data (clinical, medication, ...).
 *
 * Every ciphertext is bound to "<field>:<row id>" (AAD): a note body copied onto another note,
 * or into another column, fails to decrypt instead of showing the wrong text.
 */
@Injectable()
export class ChartKeys {
  constructor(
    private readonly dataSource: DataSource,
    private readonly crypto: FieldCrypto,
  ) {}

  /**
   * For writes, inside the caller's transaction: the patient's key, created on first use.
   * Two first writes at once: the second INSERT waits for the first, does nothing, and both
   * then read the same row, so a patient never ends up with two keys.
   */
  async forWrite(m: EntityManager, patientId: string): Promise<RecordKey> {
    const existing = await m.findOneBy(PatientKey, { patientId });
    if (existing) return this.crypto.recordKey(existing.dekEnc);
    const fresh = await this.crypto.newRecordKey();
    await m.query(
      `INSERT INTO patient_keys (patient_id, dek_enc) VALUES ($1, $2) ON CONFLICT (patient_id) DO NOTHING`,
      [patientId, fresh.dekEnc],
    );
    const winner = await m.findOneByOrFail(PatientKey, { patientId });
    return this.crypto.recordKey(winner.dekEnc);
  }

  /** For reads: null when the patient has no clinical data yet (nothing to decrypt). */
  async forRead(
    patientId: string,
    m: EntityManager = this.dataSource.manager,
  ): Promise<RecordKey | null> {
    const row = await m.findOneBy(PatientKey, { patientId });
    return row ? this.crypto.recordKey(row.dekEnc) : null;
  }

  seal(key: RecordKey, field: string, rowId: string, value: string): Buffer {
    return this.crypto.encrypt(key, `${field}:${rowId}`, value);
  }

  sealOptional(
    key: RecordKey,
    field: string,
    rowId: string,
    value: string | null | undefined,
  ): Buffer | null {
    return value === null || value === undefined
      ? null
      : this.seal(key, field, rowId, value);
  }

  open(key: RecordKey, field: string, rowId: string, blob: Buffer): string {
    return this.crypto.decrypt(key, `${field}:${rowId}`, blob);
  }

  openOptional(
    key: RecordKey | null,
    field: string,
    rowId: string,
    blob: Buffer | null,
  ): string | null {
    if (blob === null) return null;
    if (!key) throw new Error(`encrypted ${field} without a patient key`);
    return this.open(key, field, rowId, blob);
  }
}
