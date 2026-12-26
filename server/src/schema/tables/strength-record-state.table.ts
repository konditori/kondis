import { Column, Table } from 'src/schema/decorators';
import type { E1rmFormula } from 'src/strength/calc';

/**
"The records of this lifter hold every set that decides their bests, found with this formula." Without a row, as while
an import adds workouts, only the sets themselves can tell. Written under the history lock.
*/
@Table('strength_record_state')
export class StrengthRecordStateTable {
  @Column({ type: 'uuid' })
  user_id!: string;

  @Column({ type: 'text' })
  e1rm_formula!: E1rmFormula;
}
