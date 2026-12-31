import type { Generated, Timestamp } from 'src/schema/decorators';
import type { UploadStatus } from 'src/types/uploads';

export interface UploadTable {
  id: Generated<string>;
  checksum: string;
  original_name: string;
  byte_size: number;
  storage_path: string;
  user_id: string;
  status: Generated<UploadStatus>;
  error: string | null;
  source: Generated<string | null>;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}
