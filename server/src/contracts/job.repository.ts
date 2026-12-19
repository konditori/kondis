import type { JobName, QueueName } from 'src/enum';
import type { KondisTransaction } from 'src/types';
import type { JobCounts, JobHistoryEntry, JobItem, JobOf } from 'src/types/jobs';

export type QueueJobOptions = {
  transaction?: KondisTransaction;
  /**
  How long the jobs wait before they may start.
  */
  delaySeconds?: number;
};

export abstract class JobRepository {
  abstract queue(item: JobItem, options?: QueueJobOptions): Promise<void>;
  abstract queueAll(items: JobItem[], options?: QueueJobOptions): Promise<void>;
  /**
  Removes the jobs of this name that have not started and returns what each was asked to do, so that one run can
  do the work of all of them.
  */
  abstract takeQueued<T extends JobName>(name: T, options?: { transaction?: KondisTransaction }): Promise<JobOf<T>[]>;
  /**
  How many jobs of these names are waiting or running, counted no further than `limit`.
  */
  abstract countUnfinished(names: readonly JobName[], limit: number): Promise<number>;
  abstract getJobCounts(queue: QueueName): Promise<JobCounts>;
  abstract getAllJobCounts(): Promise<Record<QueueName, JobCounts>>;
  abstract getJobHistory(limit: number, offset?: number): Promise<{ jobs: JobHistoryEntry[]; total: number }>;
  abstract getReferencedTemporaryPaths(): Promise<Set<string>>;
  abstract isPaused(queue: QueueName): boolean | Promise<boolean>;
  abstract pause(queue: QueueName): Promise<void>;
  abstract resume(queue: QueueName): Promise<void>;
  abstract empty(queue: QueueName): Promise<void>;
  abstract clearFailed(queue: QueueName): Promise<void>;
}
