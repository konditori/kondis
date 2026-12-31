import type { Generated, Timestamp } from 'src/schema/decorators';

export interface UserBlockTable {
  blocker_id: string;
  blocked_id: string;
  created_at: Generated<Timestamp>;
}
