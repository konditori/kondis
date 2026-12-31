import type { Timestamp } from 'src/schema/decorators';

export interface McpUploadTable {
  id: string;
  user_id: string;
  checksum: string;
  original_name: string;
  storage_path: string;
  byte_size: number;
  expires_at: Timestamp;
  consumed_at: Timestamp | null;
}
