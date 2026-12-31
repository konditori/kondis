import { Effect, Fiber, TestClock, TestContext } from 'effect';
import { sql } from 'kysely';
import { runEffect } from 'src/effect';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ActivityType, JobName, JobStatus, QueueName } from 'src/enum';
import { JobError } from 'src/errors';
import type { JobHandlers } from 'src/jobs/job-handler';
import { QueueWaker } from 'src/jobs/queue-waker';
import { NoopRealtimeRepository } from 'src/repositories/noop-realtime.repository';
import { PostgresJobRepository } from 'src/repositories/postgres-job.repository';
import { TakeoutRepository } from 'src/repositories/takeout.repository';
import { JobService } from 'src/services/job.service';
import { PostgresJobService, type PostgresJobServiceOptions } from 'src/services/postgres-job.service';
import type { KondisDatabase } from 'src/types';
import type { JobItem } from 'src/types/jobs';

import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';
import { newServiceDeps } from 'test/utils';

// Jobs of the background queue that differ only in what they name, so none replaces another.
const remove = (number: number): JobItem => ({
  name: JobName.ActivityDelete,
  data: { id: `00000000-0000-4000-8000-${String(number).padStart(12, '0')}` },
});
const compute = (number: number): JobItem => ({
  name: JobName.ActivityBestEffortCompute,
  data: { id: `00000000-0000-4000-8000-${String(number).padStart(12, '0')}` },
});
const photo = (name: string, imported?: boolean): JobItem => ({
  name: JobName.ActivityImageIngest,
  data: {
    imageId: name,
    uploadId: 'upload',
    storagePath: `temporary/${name}.jpg`,
    originalName: `${name}.jpg`,
    checksum: name,
    ...(imported && { imported }),
  },
});
const video = (videoId: string, imported?: boolean): JobItem => ({
  name: JobName.ActivityVideoIngest,
  data: { videoId, parts: [`temporary/${videoId}.mp4`], ...(imported && { imported }) },
});
const parse = (id: string, takeoutImportId?: string): JobItem => ({
  name: JobName.ActivityParse,
  data: { id, ...(takeoutImportId && { takeoutImportId, takeoutItemKey: id }) },
});
const parseAgain = (id: string, force: boolean): JobItem => ({ name: JobName.ActivityParse, data: { id, force } });
const numberOf = (data: { id: string }) => Number(data.id.slice(-12));
const succeed = () => Effect.succeed(JobStatus.Success);
const run = (service: PostgresJobService, ...args: Parameters<PostgresJobService['runQueue']>) =>
  runEffect(service.runQueue(...args));

describe('the jobs of a self-hosted server', () => {
  let db: KondisDatabase;
  let jobs: PostgresJobRepository;

  const createService = (handlers: JobHandlers, options: Partial<PostgresJobServiceOptions> = {}) => {
    const realtime = new NoopRealtimeRepository();
    const service = new JobService(newServiceDeps({ jobRepository: jobs, eventRepository: realtime }), handlers);
    return new PostgresJobService(jobs, service.execute.bind(service), {
      hasHandler: service.hasHandler.bind(service),
      realtime,
      takeout: new TakeoutRepository(db),
      ...options,
    });
  };
  // Each in its own statement, so that each is older than the next.
  const queueInOrder = async (items: JobItem[]) => {
    for (const item of items) {
      await jobs.queue(item);
    }
  };
  const heldUp = (seconds = 1) => jobs.holdsUpOthers(JobName.TakeoutArchiveExtract, seconds);
  // As if every job had been ready to start for this long.
  const letWait = (seconds: number) =>
    db
      .updateTable('background_job')
      .set({ start_after: sql`now() - ${seconds} * interval '1 second'` })
      .execute();
  const states = async () => {
    const rows = await db.selectFrom('background_job').select(['payload', 'state']).execute();
    return Object.fromEntries(
      rows.map(({ payload, state }) => [numberOf((payload as { data: { id: string } }).data), state]),
    );
  };

  // The database compares leases with its own clock, so time passes for them by moving their ends.
  const age = (seconds: number) =>
    sql`UPDATE background_job SET lease_expires_at = lease_expires_at - ${seconds} * interval '1 second'`.execute(db);

  beforeAll(() => {
    db = createMediumTestDatabase();
  });

  beforeEach(async () => {
    await resetMediumTestDatabase(db);
    jobs = new PostgresJobRepository(db, true);
  });

  afterAll(async () => {
    await db?.destroy();
  });

  describe('claimNextJobs', () => {
    it('takes as many jobs as asked for, the most urgent and then the oldest first', async () => {
      await queueInOrder([remove(1), remove(2), remove(3), remove(4)]);
      await db
        .updateTable('background_job')
        .set({ priority: 5 })
        .where('payload', '@>', JSON.stringify({ data: remove(4).data }) as never)
        .execute();

      const first = await jobs.claimNextJobs(QueueName.BackgroundTask, 3);
      const rest = await jobs.claimNextJobs(QueueName.BackgroundTask, 3);

      expect(first.map(({ payload }) => numberOf((payload as { data: { id: string } }).data))).toEqual([4, 1, 2]);
      expect(rest.map(({ payload }) => numberOf((payload as { data: { id: string } }).data))).toEqual([3]);
      expect(first.every(({ lease_id }) => typeof lease_id === 'string')).toBe(true);
      await expect(states()).resolves.toEqual({ 1: 'active', 2: 'active', 3: 'active', 4: 'active' });
    });

    it('takes a photo added by hand before the waiting photos of an import, also when one of those failed', async () => {
      const claim = async (limit: number) => {
        const claimed = await jobs.claimNextJobs(QueueName.ImageProcessing, limit);
        return {
          claimed,
          names: claimed.map(({ payload }) => (payload as { data: { imageId: string } }).data.imageId),
        };
      };
      await queueInOrder([
        photo('imported 1', true),
        photo('imported 2', true),
        { name: JobName.ActivityImageAttach, data: { uploadId: 'upload', images: [] } },
        photo('by hand 1'),
        photo('imported 3', true),
        photo('by hand 2'),
      ]);

      await expect(claim(2)).resolves.toMatchObject({ names: ['by hand 1', 'by hand 2'] });

      const first = await claim(1);
      expect(first.names).toEqual(['imported 1']);
      await jobs.recordFailure(first.claimed[0], { delaySeconds: 0, exhausted: false, retryCount: 1 }, 'failed', true);
      await jobs.queue(photo('by hand 3'));

      // The photos of the import keep their order among themselves: the retried one is still the oldest.
      const rest = await claim(5);
      expect(rest.names).toEqual(['by hand 3', 'imported 1', 'imported 2', undefined, 'imported 3']);
      expect(rest.claimed[3].name).toBe(JobName.ActivityImageAttach);
      const { priority } = await db
        .selectFrom('background_job')
        .select('priority')
        .where('retry_count', '=', 1)
        .executeTakeFirstOrThrow();
      expect(priority).toBe(-1);
    });

    it('takes a video added by hand before the waiting videos of an import, which keep their order', async () => {
      await queueInOrder([
        video('imported 1', true),
        video('imported 2', true),
        video('by hand 1'),
        video('imported 3', true),
        video('by hand 2'),
      ]);

      const claimed = await jobs.claimNextJobs(QueueName.VideoProcessing, 5);

      expect(claimed.map(({ payload }) => (payload as { data: { videoId: string } }).data.videoId)).toEqual([
        'by hand 1',
        'by hand 2',
        'imported 1',
        'imported 2',
        'imported 3',
      ]);
    });

    it('takes an uploaded activity before the waiting activities of two imports, which keep their order', async () => {
      const claim = async (limit: number) => {
        const claimed = await jobs.claimNextJobs(QueueName.ActivityParsing, limit);
        return { claimed, ids: claimed.map(({ payload }) => (payload as { data: { id: string } }).data.id) };
      };
      await queueInOrder([
        parse('a1', 'import a'),
        parse('before the upgrade', 'import a'),
        parse('b1', 'import b'),
        {
          name: JobName.ActivityManualCreate,
          data: {
            id: 'a2 without a file',
            activitySport: ActivityType.Run,
            startedAt: '2026-06-01T08:00:00.000Z',
            elapsedTime: 1800,
            takeoutImportId: 'import a',
            takeoutItemKey: 'a2',
          },
        },
        parse('b2', 'import b'),
        parse('uploaded 1'),
      ]);
      // An older version queued every job with priority 0.
      await db
        .updateTable('background_job')
        .set({ priority: 0 })
        .where('payload', '@>', JSON.stringify({ data: { id: 'before the upgrade' } }) as never)
        .execute();

      await expect(claim(2)).resolves.toMatchObject({ ids: ['before the upgrade', 'uploaded 1'] });

      const first = await claim(1);
      expect(first.ids).toEqual(['a1']);
      await jobs.recordFailure(first.claimed[0], { delaySeconds: 0, exhausted: false, retryCount: 1 }, 'failed', true);
      await jobs.queue(parse('b1', 'import b'));
      await jobs.queue(parse('uploaded 2'));

      // The retried activity is still the oldest of the imports, and queueing one again adds no second job.
      await expect(claim(9)).resolves.toMatchObject({
        ids: ['uploaded 2', 'a1', 'b1', 'a2 without a file', 'b2'],
      });
    });

    it('takes an uploaded activity before the waiting uploads that are parsed again', async () => {
      const claim = async (limit: number) => {
        const claimed = await jobs.claimNextJobs(QueueName.ActivityParsing, limit);
        return claimed.map(({ payload }) => (payload as { data: { id: string } }).data.id);
      };
      await jobs.queueAll([parseAgain('again 1', true), parseAgain('again 2', true)]);
      await queueInOrder([parseAgain('failed before', false), parse('uploaded 1')]);

      await expect(claim(2)).resolves.toEqual(['failed before', 'uploaded 1']);
      await expect(claim(1)).resolves.toHaveLength(1);

      await jobs.queue(parse('uploaded 2'));
      await expect(claim(1)).resolves.toEqual(['uploaded 2']);
      await expect(claim(9)).resolves.toHaveLength(1);
    });

    it('gives each job to one of several claims made at once', async () => {
      await queueInOrder([remove(1), remove(2), remove(3), remove(4), remove(5)]);

      const claims = await Promise.all([
        jobs.claimNextJobs(QueueName.BackgroundTask, 3),
        jobs.claimNextJobs(QueueName.BackgroundTask, 3),
        jobs.claimNextJobs(QueueName.BackgroundTask, 3),
      ]);

      const ids = claims.flat().map(({ id }) => id);
      expect(ids).toHaveLength(5);
      expect(new Set(ids).size).toBe(5);
    });

    it('leaves a job that may not start yet, and every job of a paused queue', async () => {
      await jobs.queue(remove(1), { delaySeconds: 60 });
      await jobs.queue(compute(2));
      await jobs.pause(QueueName.ActivityEnrichment);

      await expect(jobs.claimNextJobs(QueueName.BackgroundTask, 3)).resolves.toEqual([]);
      await expect(jobs.claimNextJobs(QueueName.ActivityEnrichment, 3)).resolves.toEqual([]);

      await jobs.resume(QueueName.ActivityEnrichment);
      await expect(jobs.claimNextJobs(QueueName.ActivityEnrichment, 3)).resolves.toHaveLength(1);
    });

    it('takes only the jobs of the queue asked for', async () => {
      await jobs.queueAll([remove(1), compute(2)]);

      const claimed = await jobs.claimNextJobs(QueueName.ActivityEnrichment, 5);

      expect(claimed.map(({ name }) => name)).toEqual([JobName.ActivityBestEffortCompute]);
    });
  });

  describe('readyQueues', () => {
    it('names the queues with a job that may start now', async () => {
      await jobs.queueAll([remove(1), compute(2)]);
      await jobs.queue({ name: JobName.ActivityBestEffortRank, data: {} }, { delaySeconds: 60 });

      const ready = await jobs.readyQueues();

      expect(ready.toSorted()).toEqual([QueueName.ActivityEnrichment, QueueName.BackgroundTask].toSorted());
    });

    it('leaves out a paused queue, and a queue whose jobs are all running or done', async () => {
      await jobs.queueAll([remove(1), compute(2)]);
      await jobs.pause(QueueName.BackgroundTask);
      const [running] = await jobs.claimNextJobs(QueueName.ActivityEnrichment, 1);

      await expect(jobs.readyQueues()).resolves.toEqual([]);

      await jobs.complete(running, JobStatus.Success);
      await expect(jobs.readyQueues()).resolves.toEqual([]);
    });
  });

  describe('countUnfinished', () => {
    const names = [JobName.ActivityDelete, JobName.ActivityBestEffortCompute];

    it('counts the jobs that are running or may start now, no further than the limit', async () => {
      await queueInOrder([remove(1), remove(2), remove(3), compute(4)]);
      await jobs.claimNextJobs(QueueName.BackgroundTask, 1);

      await expect(jobs.countUnfinished(names, 10)).resolves.toBe(4);
      await expect(jobs.countUnfinished(names, 2)).resolves.toBe(2);
      await expect(jobs.countUnfinished([JobName.ActivityBestEffortCompute], 10)).resolves.toBe(1);
      await expect(jobs.countUnfinished([], 10)).resolves.toBe(0);
    });

    it('does not count a finished job', async () => {
      await jobs.queue(remove(1));
      const [job] = await jobs.claimNextJobs(QueueName.BackgroundTask, 1);
      await jobs.complete(job, JobStatus.Success);

      await expect(jobs.countUnfinished(names, 10)).resolves.toBe(0);
    });

    it('does not count a job that waits for a later time', async () => {
      await jobs.queue(remove(1), { delaySeconds: 60 });

      await expect(jobs.countUnfinished(names, 10)).resolves.toBe(0);
    });

    it('does not count the waiting jobs of a paused queue, but does count its running ones', async () => {
      await queueInOrder([remove(1), remove(2)]);
      await jobs.claimNextJobs(QueueName.BackgroundTask, 1);
      await jobs.pause(QueueName.BackgroundTask);

      await expect(jobs.countUnfinished(names, 10)).resolves.toBe(1);
    });

    it('does not count a running job whose worker is gone', async () => {
      await jobs.queue(remove(1));
      await jobs.claimNextJobs(QueueName.BackgroundTask, 1);
      await db
        .updateTable('background_job')
        .set({ lease_expires_at: new Date(0) })
        .execute();

      await expect(jobs.countUnfinished(names, 10)).resolves.toBe(0);
    });
  });

  describe('holdsUpOthers', () => {
    it('tells of a job that has waited that long in the same queue', async () => {
      await expect(heldUp()).resolves.toBe(false);
      await jobs.queue(remove(1));
      await letWait(5);

      await expect(heldUp(1)).resolves.toBe(true);
      await expect(heldUp(60)).resolves.toBe(false);
    });

    it('leaves out jobs of another queue, running ones, delayed ones and a paused queue', async () => {
      await jobs.queue(compute(1));
      await letWait(5);
      await expect(heldUp()).resolves.toBe(false);

      await jobs.queue(remove(2), { delaySeconds: 60 });
      await expect(heldUp()).resolves.toBe(false);

      await letWait(5);
      await expect(heldUp()).resolves.toBe(true);
      await jobs.pause(QueueName.BackgroundTask);
      await expect(heldUp()).resolves.toBe(false);
      await jobs.resume(QueueName.BackgroundTask);

      await jobs.claimNextJobs(QueueName.BackgroundTask, 1);
      await expect(heldUp()).resolves.toBe(false);
    });

    it('leaves out other imports and their activities', async () => {
      const importId = '00000000-0000-4000-8000-000000000009';
      await jobs.queueAll([
        { name: JobName.TakeoutArchiveExtract, data: { importId, userId: importId, pass: 0 } },
        {
          name: JobName.ActivityUpload,
          data: { originalName: 'a.gpx', storagePath: 'temporary/a.gpx', takeoutImportId: importId },
        },
      ]);
      await letWait(5);

      await expect(heldUp()).resolves.toBe(false);
    });

    it('is never so in the cloud', async () => {
      await jobs.queue(remove(1));
      await letWait(5);

      await expect(new PostgresJobRepository(db).holdsUpOthers(JobName.TakeoutArchiveExtract, 1)).resolves.toBe(false);
    });
  });

  describe('a delayed job', () => {
    it('is announced with its delay, and starts on time only where something listens', async () => {
      expect(jobs.startsDelayedJobsOnTime()).toBe(false);
      const queued = vi.fn();
      jobs.onQueued = queued;

      await jobs.queue({ name: JobName.ActivityBestEffortRank, data: {} }, { delaySeconds: 3 });
      await jobs.queue(remove(1));

      expect(jobs.startsDelayedJobsOnTime()).toBe(true);
      expect(queued.mock.calls).toEqual([
        [QueueName.ActivityRanking, 3],
        [QueueName.BackgroundTask, 0],
      ]);
      const { wait } = await db
        .selectFrom('background_job')
        .select(({ eb, fn }) => eb(eb.ref('start_after'), '-', fn<Date>('now')).as('wait'))
        .where('queue', '=', QueueName.ActivityRanking)
        .executeTakeFirstOrThrow();
      expect(wait).toMatchObject({ seconds: expect.any(Number) });
    });
  });

  describe('runQueue', () => {
    it('runs every ready job, as many at a time as it has slots, and ends when the queue is empty', async () => {
      await queueInOrder([remove(1), remove(2), remove(3), remove(4), remove(5), remove(6), remove(7)]);
      const running = { now: 0, most: 0 };
      const handler = vi.fn(() =>
        Effect.gen(function* () {
          running.now += 1;
          running.most = Math.max(running.most, running.now);
          yield* Effect.sleep(30);
          running.now -= 1;
          return JobStatus.Success;
        }),
      );

      const result = await run(createService({ [JobName.ActivityDelete]: handler }), QueueName.BackgroundTask, {
        slots: 3,
        lingerMs: 0,
      });

      expect(result).toEqual({ processed: 7, more: false });
      expect(handler).toHaveBeenCalledTimes(7);
      expect(running.most).toBe(3);
      await expect(db.selectFrom('background_job').select('state').distinct().execute()).resolves.toEqual([
        { state: 'completed' },
      ]);
    });

    it('takes no job once its time is spent, and says that work is left', async () => {
      await queueInOrder([remove(1), remove(2), remove(3)]);
      const handler = vi.fn(() => Effect.as(Effect.sleep(120), JobStatus.Success));

      const result = await run(createService({ [JobName.ActivityDelete]: handler }), QueueName.BackgroundTask, {
        slots: 1,
        budgetMs: 60,
      });

      // The job that was running when the time ran out is finished, not abandoned.
      expect(result).toEqual({ processed: 1, more: true });
      await expect(states()).resolves.toEqual({ 1: 'completed', 2: 'created', 3: 'created' });
    });

    it('says once when its time is spent while a job still runs', async () => {
      await queueInOrder([remove(1), remove(2)]);
      const handler = vi.fn(() => Effect.as(Effect.sleep(1300), JobStatus.Success));
      const onBudgetSpent = vi.fn();

      const result = await run(createService({ [JobName.ActivityDelete]: handler }), QueueName.BackgroundTask, {
        slots: 1,
        budgetMs: 50,
        onBudgetSpent,
      });

      expect(onBudgetSpent).toHaveBeenCalledOnce();
      expect(result).toEqual({ processed: 1, more: true });
    });

    it('does not say so when its jobs ended within its time', async () => {
      await jobs.queue(remove(1));
      const onBudgetSpent = vi.fn();

      await run(createService({ [JobName.ActivityDelete]: vi.fn(succeed) }), QueueName.BackgroundTask, {
        lingerMs: 0,
        onBudgetSpent,
      });

      expect(onBudgetSpent).not.toHaveBeenCalled();
    });

    it('starts nothing when it is given no time', async () => {
      await jobs.queue(remove(1));
      const handler = vi.fn(succeed);

      const result = await run(createService({ [JobName.ActivityDelete]: handler }), QueueName.BackgroundTask, {
        budgetMs: 0,
      });

      expect(result).toEqual({ processed: 0, more: true });
      expect(handler).not.toHaveBeenCalled();
    });

    it('looks again when told that work was announced while it looked', async () => {
      await jobs.queue(remove(1));
      const handler = vi.fn(succeed);
      let announced = 0;
      const shouldContinue = vi.fn(() => {
        announced += 1;
        if (announced > 1) {
          return false;
        }
        // The job is queued after the run found the queue empty, as a job of another process would be.
        void jobs.queue(remove(2));
        return true;
      });

      const result = await run(createService({ [JobName.ActivityDelete]: handler }), QueueName.BackgroundTask, {
        lingerMs: 100,
        shouldContinue,
      });

      expect(result).toEqual({ processed: 2, more: false });
    });

    it('stays for a while after its last job, so a queue fed one job at a time keeps its run', async () => {
      await jobs.queue(remove(1));
      const handler = vi.fn((data: { id: string }) =>
        Effect.sync(() => {
          if (numberOf(data) === 1) {
            // Arrives a moment after the first job ends.
            setTimeout(() => void jobs.queue(remove(2)), 60);
          }
          return JobStatus.Success;
        }),
      );

      const result = await run(createService({ [JobName.ActivityDelete]: handler }), QueueName.BackgroundTask, {
        lingerMs: 400,
      });

      expect(result).toEqual({ processed: 2, more: false });
    });

    it.each([
      ['while it waits for work', 0],
      ['while another job runs', 1],
    ])('takes announced work at once %s', async (_name, running) => {
      const bell = { ring: () => {} };
      const startedAt: Record<number, number> = {};
      const gate = Promise.withResolvers<void>();
      const handler = vi.fn((data: { id: string }) =>
        Effect.gen(function* () {
          startedAt[numberOf(data)] = Date.now();
          if (numberOf(data) === 1 && running) {
            yield* Effect.promise(() => gate.promise);
          }
          return JobStatus.Success;
        }),
      );
      await jobs.queue(remove(1));
      const result = run(createService({ [JobName.ActivityDelete]: handler }), QueueName.BackgroundTask, {
        slots: 2,
        lingerMs: 1200,
        nextAnnouncement: () =>
          new Promise((resolve) => {
            bell.ring = resolve;
          }),
      });

      // By now the run looks only once in 800 ms.
      await new Promise((resolve) => setTimeout(resolve, 900));
      await jobs.queue(remove(2));
      const rungAt = Date.now();
      bell.ring();
      await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(2), { timeout: 3000, interval: 5 });
      gate.resolve();

      expect(startedAt[2] - rungAt).toBeLessThan(200);
      await expect(result).resolves.toEqual({ processed: 2, more: false });
    });

    it('leaves the jobs of a paused queue', async () => {
      await jobs.queue(remove(1));
      await jobs.pause(QueueName.BackgroundTask);
      const handler = vi.fn(succeed);

      const result = await run(createService({ [JobName.ActivityDelete]: handler }), QueueName.BackgroundTask, {
        lingerMs: 0,
      });

      expect(result).toEqual({ processed: 0, more: false });
      expect(handler).not.toHaveBeenCalled();
    });

    it('puts a failed job off for a retry and wakes its queue when the retry is due', async () => {
      await jobs.queue(remove(1));
      const send = vi.fn(() => Promise.resolve());
      const waker = new QueueWaker(send, console, new Map());
      const handler = vi.fn(() => Effect.fail(new JobError({ message: 'temporary failure' })));

      const result = await run(
        createService({ [JobName.ActivityDelete]: handler }, { waker }),
        QueueName.BackgroundTask,
        { lingerMs: 0 },
      );

      expect(result).toEqual({ processed: 1, more: false });
      expect(handler).toHaveBeenCalledOnce();
      await expect(
        db.selectFrom('background_job').select(['state', 'retry_count', 'lease_id']).executeTakeFirstOrThrow(),
      ).resolves.toEqual({ state: 'retry', retry_count: 1, lease_id: null });
      expect(send).toHaveBeenCalledExactlyOnceWith(QueueName.BackgroundTask, expect.any(Number));
      const [[, delaySeconds]] = send.mock.calls as unknown as [[QueueName, number]];
      expect(delaySeconds).toBeGreaterThan(0);
    });

    it('has a job whose server died taken back two minutes after its last renewal, and not before', async () => {
      await jobs.queue(remove(1));
      const started = Promise.withResolvers<void>();
      const service = createService({
        [JobName.ActivityDelete]: () => Effect.zipRight(Effect.sync(started.resolve), Effect.never),
      });
      const server = Effect.runFork(service.runQueue(QueueName.BackgroundTask));
      await started.promise;
      await Effect.runPromise(Fiber.interrupt(server));

      await age(110);
      await expect(runEffect(service.reclaimStaleJobs())).resolves.toBe(0);
      await expect(states()).resolves.toEqual({ 1: 'active' });

      await age(10);
      await expect(runEffect(service.reclaimStaleJobs())).resolves.toBe(1);
      await expect(states()).resolves.toEqual({ 1: 'retry' });
    });

    it('keeps a job that runs for ten minutes, renewing its lease in time', async () => {
      await jobs.queue(remove(1));
      const started = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      const handler = vi.fn(() =>
        Effect.promise(async () => {
          started.resolve();
          await finish.promise;
          return JobStatus.Success;
        }),
      );
      const service = createService({ [JobName.ActivityDelete]: handler });
      const reclaimed: number[] = [];

      const result = await runEffect(
        Effect.gen(function* () {
          const server = yield* Effect.fork(service.runQueue(QueueName.BackgroundTask, { lingerMs: 0 }));
          yield* Effect.promise(() => started.promise);
          for (let seconds = 0; seconds < 600; seconds += 10) {
            yield* Effect.promise(() => age(10));
            yield* TestClock.adjust('10 seconds');
            reclaimed.push(yield* service.reclaimStaleJobs());
          }
          finish.resolve();
          return yield* Fiber.join(server);
        }).pipe(Effect.provide(TestContext.TestContext)),
      );

      expect(reclaimed.every((count) => count === 0)).toBe(true);
      expect(result).toEqual({ processed: 1, more: false });
      expect(handler).toHaveBeenCalledOnce();
      await expect(states()).resolves.toEqual({ 1: 'completed' });
    });

    it('fails a job for good when it has no retries left', async () => {
      await jobs.queue(remove(1));
      await db.updateTable('background_job').set({ retry_count: 3 }).execute();
      const handler = vi.fn(() => Effect.fail(new JobError({ message: 'still failing' })));

      await run(createService({ [JobName.ActivityDelete]: handler }), QueueName.BackgroundTask, { lingerMs: 0 });

      await expect(
        db.selectFrom('background_job').select(['state', 'retry_count']).executeTakeFirstOrThrow(),
      ).resolves.toEqual({ state: 'failed', retry_count: 4 });
    });

    it('fails a job that nothing handles, and carries on with the rest', async () => {
      await queueInOrder([{ name: JobName.AuthCredentialCleanup, data: {} }, remove(2)]);
      const handler = vi.fn(succeed);

      const result = await run(createService({ [JobName.ActivityDelete]: handler }), QueueName.BackgroundTask, {
        slots: 1,
        lingerMs: 0,
      });

      expect(result).toEqual({ processed: 2, more: false });
      const rows = await db.selectFrom('background_job').select(['name', 'state']).orderBy('name').execute();
      expect(rows).toEqual([
        { name: JobName.ActivityDelete, state: 'completed' },
        { name: JobName.AuthCredentialCleanup, state: 'failed' },
      ]);
    });

    it('wakes the queues its jobs fed, while they run and once more when they have ended', async () => {
      await jobs.queue(remove(1));
      const send = vi.fn(() => Promise.resolve());
      const waker = new QueueWaker(send, console, new Map());
      jobs.onQueued = (queue, delaySeconds) => waker.note(queue, delaySeconds);
      const handler = vi.fn(() =>
        Effect.promise(async () => {
          await jobs.queue(compute(5));
          return JobStatus.Success;
        }),
      );

      await run(createService({ [JobName.ActivityDelete]: handler }, { waker }), QueueName.BackgroundTask, {
        lingerMs: 0,
      });

      expect(send).toHaveBeenCalledWith(QueueName.ActivityEnrichment, 0);
      expect(waker.idle).toBe(true);
    });

    it('fails when it cannot take jobs and has none running', async () => {
      const broken = new PostgresJobRepository(db, true);
      vi.spyOn(broken, 'claimNextJobs').mockRejectedValue(new Error('the database went away'));
      const realtime = new NoopRealtimeRepository();
      const service = new JobService(newServiceDeps({ jobRepository: broken, eventRepository: realtime }), {});
      const sut = new PostgresJobService(broken, service.execute.bind(service), {
        hasHandler: service.hasHandler.bind(service),
        realtime,
      });

      await expect(runEffect(sut.runQueue(QueueName.BackgroundTask, { lingerMs: 0 }))).rejects.toThrow();
    });
  });
});
