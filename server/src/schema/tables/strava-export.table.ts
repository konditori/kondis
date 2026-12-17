import { Column, CreateDateColumn, Generated, Table, Timestamp, UpdateDateColumn } from 'src/schema/decorators';

export type StravaExportStatus = 'queued' | 'uploading' | 'done' | 'failed';
export type StravaExportMethod = 'api' | 'session';

@Table('strava_export')
export class StravaExportTable {
  @Column({ type: 'uuid' })
  activity_id!: string;

  @Column({ type: 'uuid' })
  user_id!: string;

  @Column({ type: 'text' })
  status!: StravaExportStatus;

  @Column({ type: 'text', nullable: true })
  method!: Generated<StravaExportMethod | null>;

  @Column({ type: 'text', nullable: true })
  strava_activity_id!: Generated<string | null>;

  @Column({ type: 'text', nullable: true })
  error!: Generated<string | null>;

  @CreateDateColumn()
  created_at!: Generated<Timestamp>;

  @UpdateDateColumn()
  updated_at!: Generated<Timestamp>;
}
