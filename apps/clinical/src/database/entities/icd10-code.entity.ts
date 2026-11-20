import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * ICD-10 (MKB-10 in Croatia) codes. Seeded with a small starter set in the migration; the full
 * list (~14k codes, official Croatian titles from HZJZ) would be imported by a script.
 */
@Entity('icd10_codes')
export class Icd10Code {
  @PrimaryColumn('text')
  code: string;

  @Column('text')
  title: string;

  @Column('text')
  chapter: string;
}
