import type { Generated, Timestamp } from 'src/schema/decorators';

export interface NotificationTable {
  id: Generated<string>;
  user_id: string;
  actor_id: string;
  type: 'activity_like' | 'activity_comment' | 'follow_request';
  activity_id: string | null;
  read_at: Timestamp | null;
  created_at: Generated<Timestamp>;
}
