import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import { text } from '@hospital/db';

/**
 * Starter set of common ICD-10 codes (WHO English titles) so diagnoses work from day one.
 * The full MKB-10 list with official Croatian titles (HZJZ) is a separate import, not a migration.
 * Frozen like every migration: new codes go in a new migration or the import.
 */
const CODES: [code: string, title: string, chapter: string][] = [
  [
    'A09',
    'Infectious gastroenteritis and colitis, unspecified',
    'I Infectious diseases',
  ],
  ['B34.9', 'Viral infection, unspecified', 'I Infectious diseases'],
  ['E03.9', 'Hypothyroidism, unspecified', 'IV Endocrine and metabolic'],
  [
    'E11.9',
    'Type 2 diabetes mellitus without complications',
    'IV Endocrine and metabolic',
  ],
  ['E78.5', 'Hyperlipidaemia, unspecified', 'IV Endocrine and metabolic'],
  ['F32.9', 'Depressive episode, unspecified', 'V Mental and behavioural'],
  ['F41.1', 'Generalized anxiety disorder', 'V Mental and behavioural'],
  ['G40.9', 'Epilepsy, unspecified', 'VI Nervous system'],
  ['G43.9', 'Migraine, unspecified', 'VI Nervous system'],
  ['I10', 'Essential (primary) hypertension', 'IX Circulatory system'],
  ['I20.9', 'Angina pectoris, unspecified', 'IX Circulatory system'],
  [
    'I21.9',
    'Acute myocardial infarction, unspecified',
    'IX Circulatory system',
  ],
  [
    'I48.9',
    'Atrial fibrillation and atrial flutter, unspecified',
    'IX Circulatory system',
  ],
  ['I50.9', 'Heart failure, unspecified', 'IX Circulatory system'],
  ['I63.9', 'Cerebral infarction, unspecified', 'IX Circulatory system'],
  [
    'J06.9',
    'Acute upper respiratory infection, unspecified',
    'X Respiratory system',
  ],
  ['J18.9', 'Pneumonia, unspecified', 'X Respiratory system'],
  [
    'J44.9',
    'Chronic obstructive pulmonary disease, unspecified',
    'X Respiratory system',
  ],
  ['J45.9', 'Asthma, unspecified', 'X Respiratory system'],
  [
    'K21.9',
    'Gastro-oesophageal reflux disease without oesophagitis',
    'XI Digestive system',
  ],
  ['K35.8', 'Acute appendicitis, other and unspecified', 'XI Digestive system'],
  [
    'K80.2',
    'Calculus of gallbladder without cholecystitis',
    'XI Digestive system',
  ],
  ['M17.9', 'Gonarthrosis, unspecified', 'XIII Musculoskeletal system'],
  ['M54.5', 'Low back pain', 'XIII Musculoskeletal system'],
  ['N18.9', 'Chronic kidney disease, unspecified', 'XIV Genitourinary system'],
  [
    'N39.0',
    'Urinary tract infection, site not specified',
    'XIV Genitourinary system',
  ],
  ['R07.4', 'Chest pain, unspecified', 'XVIII Symptoms and signs'],
  ['R50.9', 'Fever, unspecified', 'XVIII Symptoms and signs'],
  ['R51', 'Headache', 'XVIII Symptoms and signs'],
  ['S06.0', 'Concussion', 'XIX Injury and poisoning'],
  ['S72.0', 'Fracture of neck of femur', 'XIX Injury and poisoning'],
  ['U07.1', 'COVID-19, virus identified', 'XXII Special purposes'],
  [
    'Z00.0',
    'General medical examination',
    'XXI Factors influencing health status',
  ],
];

export class CreateIcd10Codes1795478600100 implements MigrationInterface {
  name = 'CreateIcd10Codes1795478600100';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'icd10_codes',
        columns: [
          { ...text('code'), isPrimary: true },
          text('title'),
          text('chapter'),
        ],
      }),
    );
    await queryRunner.manager
      .createQueryBuilder()
      .insert()
      .into('icd10_codes')
      .values(CODES.map(([code, title, chapter]) => ({ code, title, chapter })))
      .execute();
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('icd10_codes');
  }
}
