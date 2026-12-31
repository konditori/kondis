import type { Generated, Timestamp } from 'src/schema/decorators';
import type { SetKind } from 'src/strength/calc';
import type { WeightUnit } from 'src/strength/types';

export interface StrengthSetTable {
  id: string;
  block_id: string;
  position: number;
  kind: SetKind;
  weight_kg: number | null;

  /**
  The unit the weight was typed in, so 225 lb shows as 225 and never as 224.9.
  */
  entered_unit: Generated<WeightUnit>;
  reps: number | null;
  duration_seconds: number | null;
  distance_m: number | null;
  rpe: number | null;
  rir: number | null;
  failed: Generated<boolean>;

  /**
  The set was taken to as many reps as the lifter could do.
  */
  max_reps: Generated<boolean>;
  note: string | null;

  /**
  Null until the set is checked off.
  */
  completed_at: Timestamp | null;
  target_weight_kg: number | null;
  target_reps: number | null;

  /**
  The RPE a routine or an earlier session asked for. The lifter's own RPE goes in `rpe`.
  */
  target_rpe: number | null;
  client_updated_at: Timestamp;
}
