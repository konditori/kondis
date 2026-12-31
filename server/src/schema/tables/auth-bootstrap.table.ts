import type { Generated, Timestamp } from 'src/schema/decorators';

export interface AuthBootstrapTable {
  id: Generated<boolean>;
  token_hash: string;
  created_at: Generated<Timestamp>;
}
