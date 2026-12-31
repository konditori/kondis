import { Effect } from 'effect';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { JobRepository } from 'src/contracts/job.repository';
import { JobName, JobStatus, ManualJobName, QueueCommand, QueueName } from 'src/enum';
import { ConsoleLogger } from 'src/logger';
import { type PostgresRealtimeRepository } from 'src/repositories/node/postgres-realtime.repository';
import { JobService } from 'src/services/job.service';
import { newServiceDeps, newTestService } from 'test/utils';

describe('JobService', () => {
  const run = vi.fn<() => Effect.Effect<JobStatus, Error>>();
  const queue = vi.fn(async () => {});
  const getJobCounts = vi.fn(() =>
    Promise.resolve({ active: 0, queued: 0, deferred: 0, ready: 0, failed: 0, total: 0 }),
  );
  const getAllJobCounts = vi.fn(() =>
    Promise.resolve(
      Object.fromEntries(
        Object.values(QueueName).map((queue) => [
          queue,
          { active: 0, queued: 0, deferred: 0, ready: 0, failed: 0, total: 0 },
        ]),
      ) as Record<QueueName, Awaited<ReturnType<typeof getJobCounts>>>,
    ),
  );
  const isPaused = vi.fn(() => false);
  const pause = vi.fn(async () => {});
  const resume = vi.fn(async () => {});
  const empty = vi.fn(async () => {});
  const clearFailed = vi.fn(async () => {});
  const emit = vi.fn(async () => {});

  const jobRepository = {
    queue,
    getJobCounts,
    getAllJobCounts,
    isPaused,
    pause,
    resume,
    empty,
    clearFailed,
  } as unknown as JobRepository;

  const makeService = () =>
    newTestService(
      JobService,
      [
        newServiceDeps({
          jobRepository,
          eventRepository: { emit } as unknown as PostgresRealtimeRepository,
          logger: new ConsoleLogger({ logLevels: [] }),
        }),
        {
          [JobName.FileDelete]: run,
          [JobName.ActivityParse]: run,
        },
      ],
      {},
    ).sut;

  beforeEach(() => {
    vi.clearAllMocks();
    run.mockReturnValue(Effect.succeed(JobStatus.Success));
    isPaused.mockReturnValue(false);
  });

  describe('running a job', () => {
    it('rethrows an unexpected error so the queue can retry it', async () => {
      run.mockReturnValue(Effect.fail(new Error('connection reset')));

      // Swallowing here would mark the job complete and lose the work silently.
      await expect(makeService().execute({ name: JobName.FileDelete, data: { paths: [] } })).rejects.toThrow(
        'connection reset',
      );
    });

    it('does not rethrow when a handler reports an expected failure', async () => {
      run.mockReturnValue(Effect.succeed(JobStatus.Failed));

      // JobStatus.Failed means "retrying cannot help", so the job is settled rather than retried.
      await expect(makeService().execute({ name: JobName.FileDelete, data: { paths: [] } })).resolves.toBe(
        JobStatus.Failed,
      );
    });

    it('rejects an unregistered job', async () => {
      await expect(makeService().execute({ name: JobName.AuthCredentialCleanup, data: {} })).rejects.toThrow(
        'No handler registered for job AuthCredentialCleanup',
      );
    });

    it('lets the batch boundary report updates once for Queue deliveries', async () => {
      await makeService().execute({ name: JobName.FileDelete, data: { paths: [] } }, { notify: false });
      expect(run).toHaveBeenCalledOnce();
      expect(emit).not.toHaveBeenCalled();
    });
  });

  describe('manual jobs', () => {
    it.each([
      [ManualJobName.ReparseFailedUploads, false],
      [ManualJobName.ReparseAllUploads, true],
    ])('maps %s to a fan-out with force=%s', async (name, force) => {
      await makeService().create(name);

      expect(queue).toHaveBeenCalledWith({ name: JobName.ActivityParseQueueAll, data: { force } });
    });

    it('starts the processing of photos that failed', async () => {
      await makeService().create(ManualJobName.ReprocessFailedPhotos);

      expect(queue).toHaveBeenCalledExactlyOnceWith({ name: JobName.ActivityImageGenerateQueueAll, data: {} });
    });
  });

  describe('queue commands', () => {
    it.each([
      [QueueCommand.Pause, pause],
      [QueueCommand.Resume, resume],
      [QueueCommand.Empty, empty],
      [QueueCommand.ClearFailed, clearFailed],
    ])('%s reaches the repository', async (command, expected) => {
      await makeService().handleCommand(QueueName.Storage, command);

      expect(expected).toHaveBeenCalledWith(QueueName.Storage);
    });

    it('answers with the state after the command, not before it', async () => {
      isPaused.mockReturnValue(true);

      const report = await makeService().handleCommand(QueueName.Storage, QueueCommand.Pause);

      expect(report.queueStatus.paused).toBe(true);
      expect(report.jobCounts.total).toBe(0);
    });
  });

  describe('status', () => {
    it('reports on every queue', async () => {
      const status = await makeService().getAllJobStatus();

      expect(Object.keys(status).sort()).toEqual(Object.values(QueueName).sort());
      expect(getAllJobCounts).toHaveBeenCalledOnce();
      expect(getJobCounts).not.toHaveBeenCalled();
    });
  });
});
