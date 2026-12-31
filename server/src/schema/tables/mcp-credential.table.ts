import type { Generated, Timestamp } from 'src/schema/decorators';

export interface McpCredentialTable {
  id: Generated<string>;
  user_id: string;
  name: string;
  kind: 'key' | 'oauth';
  token_hash: string;
  refresh_hash: string | null;
  client_id: string | null;
  audience: string | null;
  scopes: string[];
  // IP addresses and CIDR ranges the credential works from. Empty allows any address.
  allowed_ips: Generated<string[]>;
  created_at: Generated<Timestamp>;
  last_used_at: Timestamp | null;
  expires_at: Timestamp;
  refresh_expires_at: Timestamp | null;
  revoked_at: Timestamp | null;
}
