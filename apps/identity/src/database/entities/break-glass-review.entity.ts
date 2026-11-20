import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import type { Relation } from 'typeorm';
import { DoctorPatient } from './doctor-patient.entity.js';

/**
 * An admin's review of one break-the-glass access (kind = 'emergency' assignment): was it
 * justified? Unjustified ones are a matter for the hospital (data protection officer).
 * One review per access.
 */
@Entity('break_glass_reviews')
@Check(
  'CHK_break_glass_reviews_outcome',
  `"outcome" IN ('justified', 'unjustified')`,
)
export class BreakGlassReview {
  @PrimaryColumn('uuid')
  assignmentId: string;

  @ManyToOne(() => DoctorPatient, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'assignment_id' })
  assignment: Relation<DoctorPatient>;

  @Column('text')
  outcome: 'justified' | 'unjustified';

  @Column({ type: 'text', nullable: true })
  note: string | null;

  @Column('uuid')
  reviewedBy: string;

  @CreateDateColumn({ type: 'timestamptz' })
  reviewedAt: Date;
}
