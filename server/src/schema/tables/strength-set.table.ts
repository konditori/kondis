import { Column, Generated, Table, Timestamp } from 'src/schema/decorators';
import type { SetKind } from 'src/strength/calc';
import type { WeightUnit } from 'src/strength/types';

@Table('strength_set')
export class StrengthSetTable {
  @Column({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid' })
  block_id!: string;

  @Column({ type: 'double precision' })
  position!: number;

  @Column({ type: 'text' })
  kind!: SetKind;

  @Column({ type: 'double precision', nullable: true })
  weight_kg!: number | null;

  /**
  The unit the weight was typed in, so 225 lb shows as 225 and never as 224.9.
  */
  @Column({ type: 'text', default: 'kg' })
  entered_unit!: Generated<WeightUnit>;

  @Column({ type: 'integer', nullable: true })
  reps!: number | null;

  @Column({ type: 'integer', nullable: true })
  duration_seconds!: number | null;

  @Column({ type: 'double precision', nullable: true })
  distance_m!: number | null;

  @Column({ type: 'real', nullable: true })
  rpe!: number | null;

  @Column({ type: 'smallint', nullable: true })
  rir!: number | null;

  @Column({ type: 'boolean', default: false })
  failed!: Generated<boolean>;

  /**
  The set was taken to as many reps as the lifter could do.
  */
  @Column({ type: 'boolean', default: false })
  max_reps!: Generated<boolean>;

  @Column({ type: 'text', nullable: true })
  note!: string | null;

  /**
  Null until the set is checked off.
  */
  @Column({ type: 'timestamp', nullable: true })
  completed_at!: Timestamp | null;

  @Column({ type: 'double precision', nullable: true })
  target_weight_kg!: number | null;

  @Column({ type: 'integer', nullable: true })
  target_reps!: number | null;

  /**
  The RPE a routine or an earlier session asked for. The lifter's own RPE goes in `rpe`.
  */
  @Column({ type: 'real', nullable: true })
  target_rpe!: number | null;

  @Column({ type: 'timestamp' })
  client_updated_at!: Timestamp;
}
