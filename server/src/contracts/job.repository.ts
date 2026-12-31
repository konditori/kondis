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

export type TakeQueuedOptions = { transaction?: KondisTransaction; limit?: number };

export abstract class JobRepository {
  abstract queue(item: JobItem, options?: QueueJobOptions): Promise<void>;
  abstract queueAll(items: JobItem[], options?: QueueJobOptions): Promise<void>;
  /**
  Removes the jobs of this name that have not started and returns what each was asked to do, so that one run can
  do the work of all of them. With a limit it takes the oldest.
  */
  abstract takeQueued<T extends JobName>(name: T, options?: TakeQueuedOptions): Promise<JobOf<T>[]>;
  /**
  How many jobs of these names are running or may start now, counted no further than `limit`. A job that waits for
  a later time or in a paused queue is not counted, and neither is one whose worker is gone.
  */
  abstract countUnfinished(names: readonly JobName[], limit: number): Promise<number>;
  /**
  Whether another job has been ready to start for `seconds` in the queue of the job `name`, and waits for a slot. A
  job that runs for minutes can end early then and queue the rest of its work behind the other. Jobs of the same name
  do not count, and neither do the parts of an import. False on a server where jobs of a queue do not wait for each
  other's slots, as ending early would help nobody there.
  */
  abstract holdsUpOthers(name: JobName, seconds: number): Promise<boolean>;
  /**
  Whether a delayed job starts when it falls due. Where it starts at the next sweep of the queues instead, which
  can be a minute later, work is not worth putting off for a few seconds.
  */
  abstract startsDelayedJobsOnTime(): boolean;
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
