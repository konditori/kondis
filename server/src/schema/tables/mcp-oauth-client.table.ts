import type { Generated, Timestamp } from 'src/schema/decorators';

export interface McpOAuthClientTable {
  id: string;
  name: string;
  redirect_uris: string[];
  created_at: Generated<Timestamp>;
}
