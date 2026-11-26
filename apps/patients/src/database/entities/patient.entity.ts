import { Check, Column, Entity, Index } from 'typeorm';
import { MutableRow } from '@hospital/db';

export const SEXES = ['female', 'male', 'other', 'unknown'] as const;
export type Sex = (typeof SEXES)[number];

export const BLOOD_TYPES = [
  'A+',
  'A-',
  'B+',
  'B-',
  'AB+',
  'AB-',
  '0+',
  '0-',
] as const;
export type BloodType = (typeof BLOOD_TYPES)[number];

/**
 * A patient's identity and contact details (no clinical data: that lives in `clinical`).
 *
 * Plain text (decided 2026-11-19): first/last name, so reception can do fuzzy search with
 * pg_trgm on search_name. Everything else personal is encrypted with this patient's own data
 * key (dek_enc, wrapped by KMS): *_enc columns. OIB/MBO/email also get a blind index (*_hash)
 * for exact lookups without decrypting.
 *
 * The GIN trigram index on search_name is created in the migration (raw SQL: TypeORM can't
 * declare an operator class). It's declared here only by name with synchronize: false, so the
 * drift check knows it and leaves it alone.
 */
@Entity('patients')
@Check('CHK_patients_sex', `"sex" IN ('female', 'male', 'other', 'unknown')`)
@Check(
  'CHK_patients_first_name',
  `"first_name" IS NOT NULL OR "born_at_enc" IS NOT NULL`,
)
@Check(
  'CHK_patients_blood_type',
  `"blood_type" IS NULL OR "blood_type" IN ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', '0+', '0-')`,
)
@Index('UQ_patients_mrn', ['mrn'], { unique: true })
@Index('UQ_patients_oib_hash', ['oibHash'], { unique: true })
@Index('UQ_patients_mbo_hash', ['mboHash'], { unique: true })
@Index('IDX_patients_email_hash', ['emailHash'])
@Index('IDX_patients_search_name_trgm', { synchronize: false })
export class Patient extends MutableRow {
  /** Hospital record number: short, human readable, printed on wristbands and papers. */
  @Column({
    type: 'bigint',
    generated: 'identity',
    generatedIdentity: 'ALWAYS',
  })
  mrn: string; // pg returns bigint as string

  /** This patient's data key, wrapped by KMS. */
  @Column('bytea')
  dekEnc: Buffer;

  /** null only for a newborn whose parents haven't chosen a name yet (CHECK). */
  @Column({ type: 'text', nullable: true })
  firstName: string | null;

  @Column('text')
  lastName: string;

  /** lower + no accents, "first last": what pg_trgm searches. Filled by the app. */
  @Column('text')
  searchName: string;

  @Column('bytea')
  dateOfBirthEnc: Buffer;

  /** Exact time of birth, only for patients born here (registered by the birth saga). */
  @Column({ type: 'bytea', nullable: true })
  bornAtEnc: Buffer | null;

  @Column('text')
  sex: Sex;

  /** Nullable: foreigners and newborns may not have one yet. */
  @Column({ type: 'bytea', nullable: true })
  oibEnc: Buffer | null;

  @Column({ type: 'bytea', nullable: true })
  oibHash: Buffer | null;

  /** HZZO insurance number. */
  @Column({ type: 'bytea', nullable: true })
  mboEnc: Buffer | null;

  @Column({ type: 'bytea', nullable: true })
  mboHash: Buffer | null;

  @Column({ type: 'bytea', nullable: true })
  emailEnc: Buffer | null;

  /** Not unique: family members can share an email. Used to match emailed documents. */
  @Column({ type: 'bytea', nullable: true })
  emailHash: Buffer | null;

  @Column({ type: 'bytea', nullable: true })
  phoneEnc: Buffer | null;

  @Column({ type: 'bytea', nullable: true })
  addressEnc: Buffer | null;

  @Column({ type: 'text', nullable: true })
  bloodType: BloodType | null;

  @Column({ type: 'timestamptz', nullable: true })
  deceasedAt: Date | null;

  /** Staff id from identity (no FK: other database). */
  @Column('uuid')
  createdBy: string;
}
