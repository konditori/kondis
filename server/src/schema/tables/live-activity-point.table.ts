import type { Timestamp } from 'src/schema/decorators';

export interface LiveActivityPointTable {
  live_activity_id: string;
  sequence: number;
  recorded_at: Timestamp;
  latitude: number;
  longitude: number;
  altitude: number | null;
  accuracy_meters: number;
}
