import type { Generated, Timestamp } from 'src/schema/decorators';
import type { WarmupStep } from 'src/strength/calc';
import type { EffortScale } from 'src/strength/types';

export interface StrengthExercisePreferenceTable {
  user_id: string;
  exercise_id: string;
  rest_seconds: number | null;
  increment_kg: number | null;
  bar_kg: number | null;
  effort: Generated<EffortScale>;
  warmup_scheme: WarmupStep[] | null;
  sticky_note: string | null;
  updated_at: Generated<Timestamp>;
}
