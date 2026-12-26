import { Column, Table } from 'src/schema/decorators';
import type { E1rmFormula } from 'src/strength/calc';

/**
"The records of this lifter hold every set that decides the bests of these finished workouts, found with this formula."
It is only believed while `workouts` is the hash of the finished workouts there are, so whoever adds, deletes or edits
one without knowing this table makes the sets be read instead. The hash is 64 bits, more than a JavaScript number
holds, so it is kept as text.
*/
@Table('strength_record_state')
export class StrengthRecordStateTable {
  @Column({ type: 'uuid' })
  user_id!: string;

  @Column({ type: 'text' })
  e1rm_formula!: E1rmFormula;

  @Column({ type: 'text' })
  workouts!: string;
}
