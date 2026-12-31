import type { Generated, Timestamp } from 'src/schema/decorators';
import type { RecordKind } from 'src/strength/calc';

/**
"This set was a record when it was lifted." The current best is the maximum over what remains.
*/
export interface StrengthRecordTable {
  id: Generated<string>;
  user_id: string;
  exercise_id: string;
  workout_id: string;
  set_id: string;
  kind: RecordKind;
  value: number;
  previous_value: number | null;
  weight_kg: number;
  reps: number;
  achieved_at: Timestamp;
}
