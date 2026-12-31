import type { Generated, Timestamp } from 'src/schema/decorators';

export type StravaExportStatus = 'queued' | 'uploading' | 'done' | 'failed';
export type StravaExportMethod = 'api' | 'session';

export interface StravaExportTable {
  activity_id: string;
  user_id: string;
  status: StravaExportStatus;
  method: Generated<StravaExportMethod | null>;
  strava_activity_id: Generated<string | null>;
  error: Generated<string | null>;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}
