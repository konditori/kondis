import type { Generated, Timestamp } from 'src/schema/decorators';
import type { IActivityImageStage } from 'src/types/jobs';

export interface TakeoutImportItemTable {
  import_id: string;

  // A stable client-derived identity: either the validated archive entry path
  // or the activities.csv row identity for manual activities.
  item_key: string;
  kind: 'activity' | 'manual';
  status: Generated<'pending' | 'uploading' | 'queued' | 'completed' | 'failed' | 'duplicate'>;
  metadata: unknown;
  staged_images: Generated<Array<IActivityImageStage & { photoKey: string }>>;
  error: string | null;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}
