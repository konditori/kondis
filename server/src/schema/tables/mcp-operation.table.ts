import type { Generated, Timestamp } from 'src/schema/decorators';

export interface McpOperationTable {
  id: Generated<string>;
  user_id: string;
  credential_id: string | null;
  kind: string;
  idempotency_key: string;
  input_hash: string;
  result: unknown;
  created_at: Generated<Timestamp>;
}
