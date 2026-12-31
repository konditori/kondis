import type { Generated, Timestamp } from 'src/schema/decorators';

export interface LapTable {
  id: Generated<string>;
  activity_id: string;
  lap_index: number;
  started_at: Timestamp | null;
  elapsed_time: number | null;
  moving_time: number | null;
  distance: number | null;
  avg_hr: number | null;
  max_hr: number | null;
  avg_power: number | null;
  avg_speed_mps: number | null;
}
