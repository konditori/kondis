import type { BestEffortValueKind } from 'src/enum';
import type { Generated } from 'src/schema/decorators';
import type { BestEffortType } from 'src/types';

export interface ActivityBestEffortTable {
  activity_id: string;
  type: BestEffortType;
  distance: number;
  elapsed_time: number;
  start_time: number;
  end_time: number;
  value: number;
  value_kind: BestEffortValueKind;
  avg_hr: number | null;
  elevation_change: number | null;
  year: Generated<number>;
  overall_rank: Generated<number>;
  year_rank: Generated<number>;
}
