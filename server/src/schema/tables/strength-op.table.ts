import { Column, Generated, Table, Timestamp } from 'src/schema/decorators';

/**
Op ids already applied to an active workout. Cleared when the workout closes.
*/
@Table('strength_op')
export class StrengthOpTable {
  @Column({ type: 'uuid' })
  workout_id!: string;

  @Column({ type: 'uuid' })
  op_id!: string;

  @Column({ type: 'timestamp' })
  applied_at!: Generated<Timestamp>;
}
