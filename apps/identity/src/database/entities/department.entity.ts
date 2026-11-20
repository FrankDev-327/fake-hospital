import { Column, Entity, Unique } from 'typeorm';
import { BaseRow } from '@hospital/db';

/** A hospital department (cardiology, emergency, lab...). Doctors and nurses belong to one. */
@Entity('departments')
@Unique('UQ_departments_code', ['code'])
@Unique('UQ_departments_name', ['name'])
export class Department extends BaseRow {
  /** Short code, e.g. CARD, ER. */
  @Column('text')
  code: string;

  @Column('text')
  name: string;
}
