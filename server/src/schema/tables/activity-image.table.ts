import type { Generated, Timestamp } from 'src/schema/decorators';

export type ActivityImageStatus = 'uploading' | 'pending' | 'processing' | 'ready' | 'failed';
export type ActivityMediaKind = 'image' | 'video';

export interface ActivityImageTable {
  id: Generated<string>;
  activity_id: string;
  kind: Generated<ActivityMediaKind>;
  checksum: string;
  original_name: string;
  caption: string | null;
  sort_order: Generated<number>;
  mime_type: string | null;
  byte_size: number | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  status: Generated<ActivityImageStatus>;

  // How far a video's conversion has got, from 0 to 1, while it is processing.
  progress: number | null;

  // A video sent in chunks: its size, the size of each chunk but the last, and how many bytes have arrived.
  upload_size: number | null;
  upload_chunk_size: number | null;
  upload_received: number | null;
  error: string | null;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}
