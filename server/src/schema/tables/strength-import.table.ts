import { Column, CreateDateColumn, Generated, Table, Timestamp, UpdateDateColumn } from 'src/schema/decorators';

export type StrengthImportStatus = 'processing' | 'completed' | 'failed';

/**
Progress of a StrengthLog import, so the upload page can show a progress bar.
*/
@Table('strength_import')
export class StrengthImportTable {
  @Column({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid' })
  user_id!: string;

  @Column({ type: 'text', default: 'processing' })
  status!: Generated<StrengthImportStatus>;

  @Column({ type: 'integer' })
  total!: number;

  @Column({ type: 'integer', default: 0 })
  processed!: Generated<number>;

  @Column({ type: 'integer', default: 0 })
  duplicates!: Generated<number>;

  @CreateDateColumn()
  created_at!: Generated<Timestamp>;

  @UpdateDateColumn()
  updated_at!: Generated<Timestamp>;
}
