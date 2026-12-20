import {
  Column,
  CreateDateColumn,
  Generated,
  PrimaryGeneratedColumn,
  Table,
  Timestamp,
  UpdateDateColumn,
} from 'src/schema/decorators';

export type ActivityImageStatus = 'uploading' | 'pending' | 'processing' | 'ready' | 'failed';
export type ActivityMediaKind = 'image' | 'video';

@Table('activity_image')
export class ActivityImageTable {
  @PrimaryGeneratedColumn()
  id!: Generated<string>;

  @Column({ type: 'text' })
  activity_id!: string;

  @Column({ type: 'text' })
  kind!: Generated<ActivityMediaKind>;

  @Column({ type: 'text' })
  checksum!: string;

  @Column({ type: 'text' })
  original_name!: string;

  @Column({ type: 'text', nullable: true })
  caption!: string | null;

  @Column({ type: 'integer' })
  sort_order!: Generated<number>;

  @Column({ type: 'text', nullable: true })
  mime_type!: string | null;

  @Column({ type: 'integer', nullable: true })
  byte_size!: number | null;

  @Column({ type: 'integer', nullable: true })
  width!: number | null;

  @Column({ type: 'integer', nullable: true })
  height!: number | null;

  @Column({ type: 'integer', nullable: true })
  duration_ms!: number | null;

  @Column({ type: 'text' })
  status!: Generated<ActivityImageStatus>;

  // How far a video's conversion has got, from 0 to 1, while it is processing.
  @Column({ type: 'real', nullable: true })
  progress!: number | null;

  // A video sent in chunks: its size, the size of each chunk but the last, and how many bytes have arrived.
  @Column({ type: 'bigint', nullable: true })
  upload_size!: number | null;

  @Column({ type: 'integer', nullable: true })
  upload_chunk_size!: number | null;

  @Column({ type: 'bigint', nullable: true })
  upload_received!: number | null;

  @Column({ type: 'text', nullable: true })
  error!: string | null;

  @Column({ type: 'integer' })
  processing_version!: Generated<number>;

  @CreateDateColumn()
  created_at!: Generated<Timestamp>;

  @UpdateDateColumn()
  updated_at!: Generated<Timestamp>;
}
