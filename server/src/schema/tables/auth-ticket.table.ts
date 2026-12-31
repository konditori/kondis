import type { Generated, Timestamp } from 'src/schema/decorators';

export type AuthTicketScope = 'activity-events' | 'initial-setup' | 'job-events';

export interface AuthTicketTable {
  token_hash: string;
  user_id: string | null;
  session_id: string | null;
  scope: AuthTicketScope;
  created_at: Generated<Timestamp>;
  expires_at: Timestamp;
}
