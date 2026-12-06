import { Column, Generated, PrimaryGeneratedColumn, Table, Timestamp } from 'src/schema/decorators';
import type { RecordKind } from 'src/strength/calc';

/**
"This set was a record when it was lifted." The current best is the maximum over what remains.
*/
@Table('strength_record')
export class StrengthRecordTable {
  @PrimaryGeneratedColumn()
  id!: Generated<string>;

  @Column({ type: 'uuid' })
  user_id!: string;

  @Column({ type: 'uuid' })
  exercise_id!: string;

  @Column({ type: 'uuid' })
  workout_id!: string;

  @Column({ type: 'uuid' })
  set_id!: string;

  @Column({ type: 'text' })
  kind!: RecordKind;

  @Column({ type: 'double precision' })
  value!: number;

  @Column({ type: 'double precision', nullable: true })
  previous_value!: number | null;

  @Column({ type: 'double precision' })
  weight_kg!: number;

  @Column({ type: 'integer' })
  reps!: number;

  @Column({ type: 'timestamp' })
  achieved_at!: Timestamp;
}
