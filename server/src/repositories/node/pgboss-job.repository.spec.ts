import { Effect } from 'effect';
import { describe, expect, it, vi } from 'vitest';

import { JobName, JobStatus } from 'src/enum';
import { createJobHandlers, type AnyJobHandlerDescriptor } from 'src/jobs/job-handler';
import { CLOUD_JOB_CONSUMER, JOB_QUEUE } from 'src/jobs/job-semantics';

const makeHandlers = (): AnyJobHandlerDescriptor[] =>
  Object.values(JobName).map((jobName) => ({
    jobName,
    queueName: JOB_QUEUE[jobName],
    handler: vi.fn(() => Effect.succeed(JobStatus.Success)),
    label: `TestService.${jobName}`,
    cloudConsumer: CLOUD_JOB_CONSUMER[jobName],
  })) as AnyJobHandlerDescriptor[];

describe('job handler registration', () => {
  it('rejects duplicate handlers with useful labels', () => {
    const handlers = makeHandlers();

    expect(() => createJobHandlers([...handlers, { ...handlers[0]!, label: 'DuplicateService.handle' }])).toThrow(
      `Failed to add job handler for DuplicateService.handle. JobName.${handlers[0]!.jobName} is already handled by ${handlers[0]!.label}.`,
    );
  });

  it('requires a handler for every JobName', () => {
    const handlers = makeHandlers();

    expect(() => createJobHandlers(handlers.slice(1))).toThrow(
      `Failed to find a job handler for JobName.${handlers[0]!.jobName}`,
    );
  });
});
