import type { ActivityType } from 'src/enum';
import type { Generated, Timestamp } from 'src/schema/decorators';
import type { LiveStrengthProgress } from 'src/strength/types';

export type LiveActivityStatus = 'recording' | 'paused' | 'ended' | 'discarded';

export interface LiveActivityTable {
  id: Generated<string>;
  user_id: string;
  client_session_id: string;
  sport: ActivityType;
  started_at: Timestamp;
  status: LiveActivityStatus;
  elapsed_seconds: number;
  distance_meters: number;
  last_sequence: number;
  last_point_at: Timestamp | null;
  last_received_at: Timestamp | null;
  share_token_hash: string | null;
  share_expires_at: Timestamp | null;

  /**
  Set for strength workouts: what followers see. GPS activities leave it null.
  */
  progress: Generated<LiveStrengthProgress | null>;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}
