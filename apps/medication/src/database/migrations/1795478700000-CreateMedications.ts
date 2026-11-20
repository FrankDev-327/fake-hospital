import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import { bool, id, index, text } from '@hospital/db';

/**
 * Drug catalog with a starter set of common hospital drugs (real WHO ATC codes).
 * The full national list (HALMED) is an import, not a migration. Frozen like every migration.
 */
const DRUGS: [
  name: string,
  ingredient: string,
  atc: string,
  form: string,
  strength: string,
][] = [
  [
    'Amoxicillin 500 mg capsules',
    'amoxicillin',
    'J01CA04',
    'capsule',
    '500 mg',
  ],
  [
    'Amoxicillin/clavulanic acid 875/125 mg tablets',
    'amoxicillin and beta-lactamase inhibitor',
    'J01CR02',
    'tablet',
    '875 mg/125 mg',
  ],
  [
    'Ceftriaxone 1 g powder for injection',
    'ceftriaxone',
    'J01DD04',
    'injection',
    '1 g',
  ],
  [
    'Azithromycin 500 mg tablets',
    'azithromycin',
    'J01FA10',
    'tablet',
    '500 mg',
  ],
  [
    'Ciprofloxacin 500 mg tablets',
    'ciprofloxacin',
    'J01MA02',
    'tablet',
    '500 mg',
  ],
  ['Paracetamol 500 mg tablets', 'paracetamol', 'N02BE01', 'tablet', '500 mg'],
  [
    'Paracetamol 1 g/100 ml infusion',
    'paracetamol',
    'N02BE01',
    'infusion',
    '1 g/100 ml',
  ],
  ['Ibuprofen 400 mg tablets', 'ibuprofen', 'M01AE01', 'tablet', '400 mg'],
  [
    'Diclofenac 75 mg/3 ml injection',
    'diclofenac',
    'M01AB05',
    'injection',
    '75 mg/3 ml',
  ],
  [
    'Metamizole 2.5 g/5 ml injection',
    'metamizole sodium',
    'N02BB02',
    'injection',
    '2.5 g/5 ml',
  ],
  [
    'Morphine 10 mg/ml injection',
    'morphine',
    'N02AA01',
    'injection',
    '10 mg/ml',
  ],
  ['Tramadol 50 mg capsules', 'tramadol', 'N02AX02', 'capsule', '50 mg'],
  [
    'Enoxaparin 40 mg/0.4 ml injection',
    'enoxaparin',
    'B01AB05',
    'injection',
    '40 mg/0.4 ml',
  ],
  [
    'Acetylsalicylic acid 100 mg tablets',
    'acetylsalicylic acid',
    'B01AC06',
    'tablet',
    '100 mg',
  ],
  ['Warfarin 5 mg tablets', 'warfarin', 'B01AA03', 'tablet', '5 mg'],
  ['Amlodipine 5 mg tablets', 'amlodipine', 'C08CA01', 'tablet', '5 mg'],
  ['Ramipril 5 mg tablets', 'ramipril', 'C09AA05', 'tablet', '5 mg'],
  ['Bisoprolol 5 mg tablets', 'bisoprolol', 'C07AB07', 'tablet', '5 mg'],
  ['Furosemide 40 mg tablets', 'furosemide', 'C03CA01', 'tablet', '40 mg'],
  [
    'Furosemide 20 mg/2 ml injection',
    'furosemide',
    'C03CA01',
    'injection',
    '20 mg/2 ml',
  ],
  ['Atorvastatin 20 mg tablets', 'atorvastatin', 'C10AA05', 'tablet', '20 mg'],
  ['Metformin 1000 mg tablets', 'metformin', 'A10BA02', 'tablet', '1000 mg'],
  [
    'Insulin aspart 100 U/ml injection',
    'insulin aspart',
    'A10AB05',
    'injection',
    '100 U/ml',
  ],
  ['Pantoprazole 40 mg tablets', 'pantoprazole', 'A02BC02', 'tablet', '40 mg'],
  [
    'Pantoprazole 40 mg powder for injection',
    'pantoprazole',
    'A02BC02',
    'injection',
    '40 mg',
  ],
  [
    'Ondansetron 4 mg/2 ml injection',
    'ondansetron',
    'A04AA01',
    'injection',
    '4 mg/2 ml',
  ],
  [
    'Salbutamol 100 mcg/dose inhaler',
    'salbutamol',
    'R03AC02',
    'inhaler',
    '100 mcg/dose',
  ],
  ['Prednisone 20 mg tablets', 'prednisone', 'H02AB07', 'tablet', '20 mg'],
  [
    'Levothyroxine 100 mcg tablets',
    'levothyroxine sodium',
    'H03AA01',
    'tablet',
    '100 mcg',
  ],
  [
    'Sodium chloride 0.9% 500 ml infusion',
    'sodium chloride',
    'B05BB01',
    'infusion',
    '0.9% 500 ml',
  ],
];

export class CreateMedications1795478700000 implements MigrationInterface {
  name = 'CreateMedications1795478700000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'medications',
        columns: [
          id(),
          text('name'),
          text('active_ingredient'),
          text('atc_code'),
          text('form'),
          text('strength'),
          bool('is_active', { default: true }),
        ],
        indices: [index('IDX_medications_atc_code', ['atc_code'])],
      }),
    );
    await queryRunner.manager
      .createQueryBuilder()
      .insert()
      .into('medications')
      .values(
        DRUGS.map(([name, ingredient, atc, form, strength]) => ({
          name,
          activeIngredient: ingredient, // entity property names: TypeORM maps .into('medications') to the entity
          atcCode: atc,
          form,
          strength,
        })),
      )
      .execute();
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('medications');
  }
}
