import type { CloudJobConsumer } from 'src/jobs/job-semantics';
import type { Generated, Timestamp } from 'src/schema/decorators';

export type BackgroundJobState = 'created' | 'active' | 'retry' | 'completed' | 'failed' | 'dead';

export interface BackgroundJobTable {
  id: Generated<string>;
  queue: string;
  name: string;
  payload: unknown;
  consumer: CloudJobConsumer;
  state: Generated<BackgroundJobState>;
  priority: Generated<number>;
  singleton_key: string | null;
  retry_count: Generated<number>;
  retry_limit: Generated<number>;
  start_after: Generated<Timestamp>;
  created_on: Generated<Timestamp>;
  started_on: Timestamp | null;
  completed_on: Timestamp | null;
  output: unknown;
  published_on: Timestamp | null;
  dispatch_token: string | null;
  delete_after: Timestamp | null;
  lease_id: string | null;
  lease_expires_at: Timestamp | null;
}
