import { Column, Generated, Table, Timestamp, UpdateDateColumn } from 'src/schema/decorators';
import type { E1rmFormula, PlateStock } from 'src/strength/calc';
import type { Gym } from 'src/strength/gyms';

@Table('strength_preference')
export class StrengthPreferenceTable {
  @Column({ type: 'uuid' })
  user_id!: string;

  @Column({ type: 'integer', default: 120 })
  default_rest_seconds!: Generated<number>;

  /**
   * The rest timer is opt in. When off, no timer shows and none starts after a set.
   */
  @Column({ type: 'boolean', default: false })
  rest_timer!: Generated<boolean>;

  @Column({ type: 'boolean', default: true })
  auto_start_rest!: Generated<boolean>;

  @Column({ type: 'double precision', default: 20 })
  bar_kg!: Generated<number>;

  @Column({ type: 'double precision', default: 0 })
  collar_kg!: Generated<number>;

  @Column({ type: 'jsonb' })
  plates!: PlateStock[];

  /**
   * The lifter's gyms for the plate calculator. Empty until first saved: then bar_kg, collar_kg and plates
   * stand for the kilo gym. Once saved, those three mirror the active kilo gym.
   */
  @Column({ type: 'jsonb', default: "'[]'::jsonb" })
  gyms!: Generated<Gym[]>;

  @Column({ type: 'text', default: 'epley' })
  e1rm_formula!: Generated<E1rmFormula>;

  @Column({ type: 'boolean', default: true })
  share_live!: Generated<boolean>;

  @Column({ type: 'boolean', default: true })
  keep_screen_on!: Generated<boolean>;

  @UpdateDateColumn()
  updated_at!: Generated<Timestamp>;
}
