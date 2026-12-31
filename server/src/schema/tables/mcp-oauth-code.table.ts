import type { Timestamp } from 'src/schema/decorators';

export interface McpOAuthCodeTable {
  hash: string;
  user_id: string;
  client_id: string;
  redirect_uri: string;
  challenge: string;
  audience: string;
  scopes: string[];
  expires_at: Timestamp;
}
