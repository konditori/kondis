import type { Generated, Timestamp } from 'src/schema/decorators';
import type { ExerciseCategory, ExerciseEquipment, ExerciseMeasure } from 'src/strength/types';

export interface ExerciseTable {
  id: Generated<string>;

  /**
  Null for the built-in exercises every user shares.
  */
  user_id: string | null;

  /**
  Stable key for built-in exercises, used for translation and import matching.
  */
  key: string | null;
  name: string;
  equipment: ExerciseEquipment;
  measure: ExerciseMeasure;
  category: ExerciseCategory;
  unilateral: Generated<boolean>;
  archived_at: Timestamp | null;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}
