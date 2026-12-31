import type { Generated, Timestamp } from 'src/schema/decorators';

export interface UserFollowTable {
  follower_id: string;
  followee_id: string;
  created_at: Generated<Timestamp>;
}
