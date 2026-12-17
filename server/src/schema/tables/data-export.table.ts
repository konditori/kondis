import type { DataExportScope, DataExportStatus } from 'src/enum';
import type { ExportCursor, ExportPart, ExportProgress } from 'src/export/types';
import { Column, CreateDateColumn, Generated, Table, Timestamp, UpdateDateColumn } from 'src/schema/decorators';

/**
One takeout of a user's data or export of the whole server. A job writes it as one or more zip parts, each stored
as fixed-size chunk objects under exports/<id>/, and the row tracks how far it has come.
*/
@Table('data_export')
export class DataExportTable {
  @Column({ type: 'uuid' })
  id!: string;

  // Who asked for it: the user whose data a takeout holds, or the admin who exported the server.
  @Column({ type: 'uuid' })
  user_id!: string;

  @Column({ type: 'text' })
  scope!: DataExportScope;

  @Column({ type: 'text' })
  status!: Generated<DataExportStatus>;

  // The size a part is closed at. A single activity folder or file larger than this gets a part of its own.
  @Column({ type: 'bigint' })
  part_size_limit!: string | number;

  // The parts written so far, in order. Only parts whose contents the cursor already accounts for are listed.
  @Column({ type: 'jsonb' })
  parts!: Generated<ExportPart[]>;

  // Where the next pass resumes. Null before the first pass.
  @Column({ type: 'jsonb', nullable: true })
  cursor!: ExportCursor | null;

  @Column({ type: 'jsonb' })
  progress!: Generated<ExportProgress>;

  @Column({ type: 'text', nullable: true })
  error!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  completed_at!: Timestamp | null;

  @Column({ type: 'timestamptz' })
  expires_at!: Timestamp;

  @CreateDateColumn()
  created_at!: Generated<Timestamp>;

  @UpdateDateColumn()
  updated_at!: Generated<Timestamp>;
}
