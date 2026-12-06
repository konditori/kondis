import { Column, Generated, Table, Timestamp, UpdateDateColumn } from 'src/schema/decorators';
import type { WarmupStep } from 'src/strength/calc';
import type { EffortScale } from 'src/strength/types';

@Table('strength_exercise_preference')
export class StrengthExercisePreferenceTable {
  @Column({ type: 'uuid' })
  user_id!: string;

  @Column({ type: 'uuid' })
  exercise_id!: string;

  @Column({ type: 'integer', nullable: true })
  rest_seconds!: number | null;

  @Column({ type: 'double precision', nullable: true })
  increment_kg!: number | null;

  @Column({ type: 'double precision', nullable: true })
  bar_kg!: number | null;

  @Column({ type: 'text', default: 'none' })
  effort!: Generated<EffortScale>;

  @Column({ type: 'jsonb', nullable: true })
  warmup_scheme!: WarmupStep[] | null;

  @Column({ type: 'text', nullable: true })
  sticky_note!: string | null;

  @UpdateDateColumn()
  updated_at!: Generated<Timestamp>;
}
