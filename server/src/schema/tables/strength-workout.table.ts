import type { Generated, Timestamp } from 'src/schema/decorators';
import type { StoredWorkoutSummary, StrengthWorkoutStatus } from 'src/strength/types';

export interface StrengthWorkoutTable {
  /**
  Chosen by the client, so a retried start is idempotent.
  */
  id: string;
  user_id: string;
  name: string;
  status: StrengthWorkoutStatus;
  started_at: Timestamp;
  ended_at: Timestamp | null;
  paused_at: Timestamp | null;
  paused_seconds: Generated<number>;
  rest_started_at: Timestamp | null;
  rest_ends_at: Timestamp | null;
  routine_id: string | null;
  live_activity_id: string | null;
  activity_id: string | null;
  bodyweight_kg: number | null;
  feeling: number | null;

  /**
  The check-in asked when a workout is finished, each 1 to 5 or null when skipped: last night's sleep (poor to good),
  calories over the last day (deficit, balance at 3, surplus) and stress in life right now (stressful to relaxed).
  */
  sleep: number | null;
  calories: number | null;
  stress: number | null;
  notes: string | null;
  summary: StoredWorkoutSummary | null;
  timezone_offset_minutes: number | null;

  /**
  Where the workout is done, as the client sent it. Both are set or both are null.
  */
  latitude: number | null;
  longitude: number | null;
  revision: Generated<number>;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}
