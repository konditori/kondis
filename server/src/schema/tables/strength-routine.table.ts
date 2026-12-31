import type { Generated, Timestamp } from 'src/schema/decorators';
import type { RoutinePlan } from 'src/strength/types';

export interface StrengthRoutineTable {
  id: Generated<string>;
  user_id: string;
  name: string;
  notes: string | null;
  position: Generated<number>;
  plan: RoutinePlan;
  last_used_at: Timestamp | null;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}
