import type { Timestamp } from 'src/schema/decorators';

export interface AuthRateLimitTable {
  key: string;
  attempts: number;
  window_started_at: Timestamp;
}
