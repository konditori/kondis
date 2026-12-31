import type { Generated, Timestamp } from 'src/schema/decorators';

export interface McpAuditTable {
  id: Generated<string>;
  user_id: string;
  credential_id: string | null;
  action: string;
  target_id: string | null;
  created_at: Generated<Timestamp>;
}
