import type { ImportProgressStatus, TakeoutSource } from 'src/enum';
import type { Generated, Timestamp } from 'src/schema/decorators';

export interface TakeoutImportTable {
  id: string;
  user_id: string;
  status: Generated<ImportProgressStatus>;

  // A Strava export or a Kondis takeout: the endpoint the import was started at.
  source: Generated<TakeoutSource>;
  total: number | null;
  processed: Generated<number>;
  uploaded: Generated<number>;
  failed: Generated<number>;
  duplicates: Generated<number>;
  error: string | null;

  // The uploaded takeout .zip, stored in chunks until the extraction job has read it.
  archive_name: string | null;
  archive_size: string | number | null;
  archive_received: Generated<string | number>;
  archive_chunk_size: number | null;
  archive_stored: Generated<boolean>;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}
