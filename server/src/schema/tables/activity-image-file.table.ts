import type { Generated, Timestamp } from 'src/schema/decorators';

export type ActivityMediaVariant = 'original' | 'thumbnail' | 'preview' | 'video';

export interface ActivityImageFileTable {
  image_id: string;
  variant: ActivityMediaVariant;
  storage_path: string;
  mime_type: string;
  byte_size: number;
  width: number | null;
  height: number | null;
  created_at: Generated<Timestamp>;
}
