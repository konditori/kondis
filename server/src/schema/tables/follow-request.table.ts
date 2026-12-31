import type { Generated, Timestamp } from 'src/schema/decorators';

export interface FollowRequestTable {
  id: Generated<string>;
  requester_id: string;
  target_id: string;
  created_at: Generated<Timestamp>;
}
