import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

/**
 * The drug catalog (what can be prescribed). Seeded with a starter set; a real install imports
 * the national list (HALMED in Croatia). atcCode is the full WHO ATC code of the active
 * ingredient (level 5, e.g. J01CA04 = amoxicillin): allergy and duplicate checks match on it.
 * Several products can share an ATC code (tablet and injection of the same ingredient).
 */
@Entity('medications')
@Index('IDX_medications_atc_code', ['atcCode'])
export class Medication {
  @PrimaryColumn({ type: 'uuid', default: () => 'uuidv7()' })
  id: string;

  @Column('text')
  name: string;

  @Column('text')
  activeIngredient: string;

  @Column('text')
  atcCode: string;

  /** tablet, capsule, injection, infusion, inhaler... */
  @Column('text')
  form: string;

  /** "500 mg", "1 g/100 ml" */
  @Column('text')
  strength: string;

  @Column({ type: 'boolean', default: true })
  isActive: boolean;
}
