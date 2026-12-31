import type { Generated, Timestamp } from 'src/schema/decorators';
import type { E1rmFormula, PlateStock } from 'src/strength/calc';
import type { Gym } from 'src/strength/gyms';

export interface StrengthPreferenceTable {
  user_id: string;
  default_rest_seconds: Generated<number>;

  /**
   * The rest timer is opt in. When off, no timer shows and none starts after a set.
   */
  rest_timer: Generated<boolean>;
  auto_start_rest: Generated<boolean>;
  bar_kg: Generated<number>;
  collar_kg: Generated<number>;
  plates: PlateStock[];

  /**
   * The lifter's gyms for the plate calculator. Empty until first saved: then bar_kg, collar_kg and plates
   * stand for the kilo gym. Once saved, those three mirror the active kilo gym.
   */
  gyms: Generated<Gym[]>;
  e1rm_formula: Generated<E1rmFormula>;
  share_live: Generated<boolean>;
  keep_screen_on: Generated<boolean>;
  updated_at: Generated<Timestamp>;
}
