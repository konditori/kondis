import type { Generated, Timestamp } from 'src/schema/decorators';

export type StrengthImportStatus = 'processing' | 'completed' | 'failed';

/**
Progress of a StrengthLog import, so the upload page can show a progress bar.
*/
export interface StrengthImportTable {
  id: string;
  user_id: string;
  status: Generated<StrengthImportStatus>;
  total: number;
  processed: Generated<number>;
  duplicates: Generated<number>;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}
