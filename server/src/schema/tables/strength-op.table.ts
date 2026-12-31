import type { Generated, Timestamp } from 'src/schema/decorators';

/**
Op ids already applied to an active workout. Cleared when the workout closes.
*/
export interface StrengthOpTable {
  workout_id: string;
  op_id: string;
  applied_at: Generated<Timestamp>;
}
