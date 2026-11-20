import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import type { Relation } from 'typeorm';

/** A ward (e.g. INT-2, Internal medicine 2nd floor). departmentId: identity's department. */
@Entity('wards')
@Index('UQ_wards_code', ['code'], { unique: true })
export class Ward {
  @PrimaryColumn({ type: 'uuid', default: () => 'uuidv7()' })
  id: string;

  @Column('text')
  code: string;

  @Column('text')
  name: string;

  @Column({ type: 'uuid', nullable: true })
  departmentId: string | null;

  @Column({ type: 'boolean', default: true })
  isActive: boolean;
}

@Entity('rooms')
@Index('UQ_rooms_ward_code', ['wardId', 'code'], { unique: true })
export class Room {
  @PrimaryColumn({ type: 'uuid', default: () => 'uuidv7()' })
  id: string;

  @Column('uuid')
  wardId: string;

  @ManyToOne(() => Ward, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'ward_id' })
  ward: Relation<Ward>;

  @Column('text')
  code: string;
}

/** A bed. Deactivated (broken, closed for cleaning) only while nobody is in it. */
@Entity('beds')
@Index('UQ_beds_room_code', ['roomId', 'code'], { unique: true })
export class Bed {
  @PrimaryColumn({ type: 'uuid', default: () => 'uuidv7()' })
  id: string;

  @Column('uuid')
  roomId: string;

  @ManyToOne(() => Room, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'room_id' })
  room: Relation<Room>;

  @Column('text')
  code: string;

  @Column({ type: 'boolean', default: true })
  isActive: boolean;
}
