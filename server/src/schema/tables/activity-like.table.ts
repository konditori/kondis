import type { Generated, Timestamp } from 'src/schema/decorators';

export interface ActivityLikeTable {
  activity_id: string;
  user_id: string;
  created_at: Generated<Timestamp>;
}
