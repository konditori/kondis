import {
  Column,
  CreateDateColumn,
  Generated,
  PrimaryGeneratedColumn,
  Table,
  Timestamp,
  UpdateDateColumn,
} from 'src/schema/decorators';
import type { ExerciseCategory, ExerciseEquipment, ExerciseMeasure } from 'src/strength/types';

@Table('exercise')
export class ExerciseTable {
  @PrimaryGeneratedColumn()
  id!: Generated<string>;

  /**
  Null for the built-in exercises every user shares.
  */
  @Column({ type: 'uuid', nullable: true })
  user_id!: string | null;

  /**
  Stable key for built-in exercises, used for translation and import matching.
  */
  @Column({ type: 'text', nullable: true, unique: true })
  key!: string | null;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text' })
  equipment!: ExerciseEquipment;

  @Column({ type: 'text' })
  measure!: ExerciseMeasure;

  @Column({ type: 'text' })
  category!: ExerciseCategory;

  @Column({ type: 'boolean', default: false })
  unilateral!: Generated<boolean>;

  @Column({ type: 'timestamp', nullable: true })
  archived_at!: Timestamp | null;

  @CreateDateColumn()
  created_at!: Generated<Timestamp>;

  @UpdateDateColumn()
  updated_at!: Generated<Timestamp>;
}
