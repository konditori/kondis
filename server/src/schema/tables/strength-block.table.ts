import type { Timestamp } from 'src/schema/decorators';

export interface StrengthBlockTable {
  id: string;
  workout_id: string;
  exercise_id: string;

  /**
  Fractional, chosen by the client: moving a block is an ordinary update.
  */
  position: number;

  /**
  Adjacent blocks that share a key form a superset.
  */
  superset_key: string | null;
  rest_seconds: number | null;
  note: string | null;
  client_updated_at: Timestamp;
}
