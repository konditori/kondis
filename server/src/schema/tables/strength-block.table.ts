import { Column, Table, Timestamp } from 'src/schema/decorators';

@Table('strength_block')
export class StrengthBlockTable {
  @Column({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid' })
  workout_id!: string;

  @Column({ type: 'uuid' })
  exercise_id!: string;

  /**
  Fractional, chosen by the client: moving a block is an ordinary update.
  */
  @Column({ type: 'double precision' })
  position!: number;

  /**
  Adjacent blocks that share a key form a superset.
  */
  @Column({ type: 'uuid', nullable: true })
  superset_key!: string | null;

  @Column({ type: 'integer', nullable: true })
  rest_seconds!: number | null;

  @Column({ type: 'text', nullable: true })
  note!: string | null;

  @Column({ type: 'timestamp' })
  client_updated_at!: Timestamp;
}
