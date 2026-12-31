import type { Generated, Timestamp } from 'src/schema/decorators';
import type { UploadRequestState } from 'src/types/uploads';

export interface UploadRequestTable {
  id: string;
  user_id: string;
  upload_id: Generated<string | null>;
  external_id: string | null;
  source: string | null;
  original_name: string;
  byte_size: number;
  status: Generated<UploadRequestState>;
  error: Generated<string | null>;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}
