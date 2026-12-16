import { Column, CreateDateColumn, Generated, Table, Timestamp, UpdateDateColumn } from 'src/schema/decorators';
import type { UploadRequestState } from 'src/types/uploads';

@Table('upload_request')
export class UploadRequestTable {
  @Column({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid' })
  user_id!: string;

  @Column({ type: 'uuid', nullable: true })
  upload_id!: Generated<string | null>;

  @Column({ type: 'text', nullable: true })
  external_id!: string | null;

  @Column({ type: 'text', nullable: true })
  source!: string | null;

  @Column({ type: 'text' })
  original_name!: string;

  @Column({ type: 'integer' })
  byte_size!: number;

  @Column({ type: 'text' })
  status!: Generated<UploadRequestState>;

  @Column({ type: 'text', nullable: true })
  error!: Generated<string | null>;

  @CreateDateColumn()
  created_at!: Generated<Timestamp>;

  @UpdateDateColumn()
  updated_at!: Generated<Timestamp>;
}
