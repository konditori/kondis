import type { StreamType } from 'src/enum';

export interface ActivityStreamTable {
  activity_id: string;
  type: StreamType;
  data: number[];
}
