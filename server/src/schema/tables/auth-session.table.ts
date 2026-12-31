import type { Generated, Timestamp } from 'src/schema/decorators';

export interface AuthSessionTable {
  id: Generated<string>;
  user_id: string;
  token_hash: string;
  created_at: Generated<Timestamp>;
  last_seen_at: Generated<Timestamp>;
  expires_at: Timestamp;
}
