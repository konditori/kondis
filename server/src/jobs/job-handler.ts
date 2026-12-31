import type { Effect } from 'effect';
import type { JobName, JobStatus } from 'src/enum';
import type { AppError } from 'src/errors';
import { CLOUD_JOB_CONSUMER, type CloudJobConsumer } from 'src/jobs/job-semantics';
import type { JobItem, JobOf } from 'src/types/jobs';

/**
A handler for every job.
*/
export type JobHandlerRegistry = { [T in JobName]: (data: JobOf<T>) => Effect.Effect<JobStatus, AppError> };

export type JobHandler = (data: never) => Effect.Effect<JobStatus, AppError>;
export type JobHandlers = Partial<Record<JobName, JobHandler>>;
export type JobExecutor = (item: JobItem, options?: { notify?: boolean }) => Effect.Effect<JobStatus, AppError>;

export const handlersFor = (consumers: readonly CloudJobConsumer[], registry: JobHandlerRegistry): JobHandlers =>
  Object.fromEntries(
    Object.entries(registry).filter(([name]) => consumers.includes(CLOUD_JOB_CONSUMER[name as JobName])),
  );
