import type { ImportProgressStatus, TakeoutSource } from 'src/enum';
import { Column, CreateDateColumn, Generated, Table, Timestamp, UpdateDateColumn } from 'src/schema/decorators';

@Table('takeout_import')
export class TakeoutImportTable {
  @Column({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid' })
  user_id!: string;

  @Column({ type: 'text' })
  status!: Generated<ImportProgressStatus>;

  // A Strava export or a Kondis takeout: the endpoint the import was started at.
  @Column({ type: 'text', default: 'strava' })
  source!: Generated<TakeoutSource>;

  @Column({ type: 'integer', nullable: true })
  total!: number | null;

  @Column({ type: 'integer' })
  processed!: Generated<number>;

  @Column({ type: 'integer' })
  uploaded!: Generated<number>;

  @Column({ type: 'integer' })
  failed!: Generated<number>;

  @Column({ type: 'integer' })
  duplicates!: Generated<number>;

  @Column({ type: 'text', nullable: true })
  error!: string | null;

  // The uploaded takeout .zip, stored in chunks until the extraction job has read it.
  @Column({ type: 'text', nullable: true })
  archive_name!: string | null;

  @Column({ type: 'bigint', nullable: true })
  archive_size!: string | number | null;

  @Column({ type: 'bigint', default: 0 })
  archive_received!: Generated<string | number>;

  @Column({ type: 'integer', nullable: true })
  archive_chunk_size!: number | null;

  @Column({ type: 'boolean', default: false })
  archive_stored!: Generated<boolean>;

  @CreateDateColumn()
  created_at!: Generated<Timestamp>;

  @UpdateDateColumn()
  updated_at!: Generated<Timestamp>;
}
