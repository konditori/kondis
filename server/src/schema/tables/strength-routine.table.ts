import {
  Column,
  CreateDateColumn,
  Generated,
  PrimaryGeneratedColumn,
  Table,
  Timestamp,
  UpdateDateColumn,
} from 'src/schema/decorators';
import type { RoutinePlan } from 'src/strength/types';

@Table('strength_routine')
export class StrengthRoutineTable {
  @PrimaryGeneratedColumn()
  id!: Generated<string>;

  @Column({ type: 'uuid' })
  user_id!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text', nullable: true })
  notes!: string | null;

  @Column({ type: 'double precision', default: 0 })
  position!: Generated<number>;

  @Column({ type: 'jsonb' })
  plan!: RoutinePlan;

  @Column({ type: 'timestamp', nullable: true })
  last_used_at!: Timestamp | null;

  @CreateDateColumn()
  created_at!: Generated<Timestamp>;

  @UpdateDateColumn()
  updated_at!: Generated<Timestamp>;
}
