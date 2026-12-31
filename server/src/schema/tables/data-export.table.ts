import type { DataExportScope, DataExportStatus } from 'src/enum';
import type { ExportCursor, ExportPart, ExportProgress } from 'src/export/types';
import type { Generated, Timestamp } from 'src/schema/decorators';

/**
One takeout of a user's data or export of the whole server. A job writes it as one or more zip parts, each stored
as fixed-size chunk objects under exports/<id>/, and the row tracks how far it has come.
*/
export interface DataExportTable {
  id: string;

  // Who asked for it: the user whose data a takeout holds, or the admin who exported the server.
  user_id: string;
  scope: DataExportScope;
  status: Generated<DataExportStatus>;

  // The size a part is closed at. A single activity folder or file larger than this gets a part of its own.
  part_size_limit: string | number;

  // The parts written so far, in order. Only parts whose contents the cursor already accounts for are listed.
  parts: Generated<ExportPart[]>;

  // Where the next pass resumes. Null before the first pass.
  cursor: ExportCursor | null;
  progress: Generated<ExportProgress>;
  error: string | null;
  completed_at: Timestamp | null;
  expires_at: Timestamp;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}
