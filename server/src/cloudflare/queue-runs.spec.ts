import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { Effect } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { WorkerBindings } from 'src/composition.worker';
import { QueueName } from 'src/enum';
import { JOB_CONCURRENCY } from 'src/jobs/job-semantics';
import type { QueueRunOptions, QueueRunResult } from 'src/services/postgres-job.service';

const local = vi.hoisted(() => ({
  compositions: [] as { connections?: number; asyncCommit?: boolean }[],
  closed: 0,
  runQueue: undefined as unknown as (queue: string, options: object) => unknown,
}));

vi.mock('src/composition.worker', () => ({
  workerQueueBindings: (env: Record<string, unknown>) => ({
    activityParsing: env.ACTIVITY_PARSING_QUEUE,
    activityEnrichment: env.ACTIVITY_ENRICHMENT_QUEUE,
    activityRanking: env.ACTIVITY_RANKING_QUEUE,
    backgroundTask: env.BACKGROUND_TASK_QUEUE,
    imageProcessing: env.IMAGE_PROCESSING_QUEUE,
    storage: env.STORAGE_QUEUE,
  }),
  createWorkerInvocationComposition: (_env: unknown, options: { connections?: number; asyncCommit?: boolean }) => {
    local.compositions.push(options);
    return {
      close: () => {
        local.closed += 1;
        return Promise.resolve();
      },
      postgresJobService: { runQueue: (queue: string, runOptions: object) => local.runQueue(queue, runOptions) },
    };
  },
}));

type Runs = typeof import('src/cloudflare/queue-runs');

const deferred = <T>() => Promise.withResolvers<T>();
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const done: QueueRunResult = { processed: 1, more: false };
const BUDGET_MS = 3 * 60 * 1000;
// Lets what is waiting on a promise run, under fake timers.
const turn = () => vi.advanceTimersByTimeAsync(0);

const setup = ({ replicas = 0 } = {}) => {
  const send = vi.fn(() => Promise.resolve());
  const queue = { send };
  const requests: { queue: QueueName; slots: number; connections: number; whole: boolean; budgetMs?: number }[] = [];
  const rings: QueueName[] = [];
  const answers: Promise<QueueRunResult & { busy?: boolean }>[] = [];
  const runner = () => ({
    fetch: vi.fn(async (request: Request) => {
      const body = await request.json();
      if (body.ring) {
        rings.push(body.queue);
        return Response.json({ rung: true });
      }
      requests.push(body);
      const answer = answers.shift();
      return answer ? Response.json(await answer) : Response.json(done);
    }),
  });
  const runners = Array.from({ length: replicas }, runner);
  const env = {
    ACTIVITY_PARSING_QUEUE: queue,
    ACTIVITY_ENRICHMENT_QUEUE: queue,
    ACTIVITY_RANKING_QUEUE: queue,
    BACKGROUND_TASK_QUEUE: queue,
    IMAGE_PROCESSING_QUEUE: queue,
    STORAGE_QUEUE: queue,
    ...Object.fromEntries(runners.map((value, index) => [`JOB_RUNNER_${index + 1}`, value])),
  } as unknown as WorkerBindings;
  // What the local run was asked, and a way to end it.
  const localRuns: { queue: string; options: QueueRunOptions; end: (result: QueueRunResult) => void }[] = [];
  local.runQueue = (name, options) => {
    const run = deferred<QueueRunResult>();
    localRuns.push({ queue: name, options: options as QueueRunOptions, end: run.resolve });
    return Effect.promise(() => run.promise);
  };
  return { answers, env, localRuns, requests, rings, runners, send };
};

// A run that the runtime ended never returns, and the timer that says it is alive never fires again.
const loseNextRun = () => vi.spyOn(globalThis, 'setInterval').mockReturnValueOnce(0 as never);

const JOB_RUNNER_PATH = '/internal/queue-run';
const request = (body: unknown, path = JOB_RUNNER_PATH, method = 'POST') =>
  new Request(`https://job-runner.internal${path}`, {
    method,
    ...(method === 'POST' && { body: JSON.stringify(body) }),
  });

const connectionsOf = (runners: { connections: number }[]) => runners.map(({ connections }) => connections);
const replicas = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ key: `runner-${index + 1}`, remote: { fetch: vi.fn() } }));

describe('queue runs', () => {
  let runs: Runs;

  beforeEach(async () => {
    // The time a run has left is told to the millisecond.
    vi.useFakeTimers({ toFake: ['Date'] });
    // The runs that are going are kept for the life of the module.
    vi.resetModules();
    Object.assign(local, { compositions: [], closed: 0 });
    runs = await import('src/cloudflare/queue-runs');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('planQueueRunners', () => {
    it('runs every queue here when there are no replicas', () => {
      for (const queue of Object.values(QueueName)) {
        expect(runs.planQueueRunners(queue, [])).toEqual([
          { key: 'local', slots: JOB_CONCURRENCY[queue], connections: runs.QUEUE_CONNECTIONS[queue] },
        ]);
      }
    });

    it('shares the parse connections over the replicas, whose slots take turns with them', () => {
      const [first, second] = replicas(2);
      expect(runs.planQueueRunners(QueueName.ActivityParsing, [first, second])).toEqual([
        { ...first, slots: 4, connections: 3 },
        { ...second, slots: 4, connections: 3 },
      ]);
      expect(connectionsOf(runs.planQueueRunners(QueueName.ActivityParsing, replicas(1)))).toEqual([6]);
      expect(connectionsOf(runs.planQueueRunners(QueueName.ActivityParsing, replicas(4)))).toEqual([2, 2, 1, 1]);
      expect(connectionsOf(runs.planQueueRunners(QueueName.ActivityParsing, replicas(9)))).toEqual([1, 1, 1, 1, 1, 1]);
    });

    it('gives any other queue that computes to one replica', () => {
      const [first, second] = replicas(2);
      expect(runs.planQueueRunners(QueueName.ActivityEnrichment, [first, second])).toEqual([
        { ...first, slots: 3, connections: 4 },
      ]);
      expect(runs.planQueueRunners(QueueName.ActivityRanking, [first, second])).toEqual([
        { ...first, slots: 1, connections: 1 },
      ]);
    });

    it('keeps a queue that does not compute in this process', () => {
      expect(runs.planQueueRunners(QueueName.BackgroundTask, replicas(2))).toEqual([
        { key: 'local', slots: 3, connections: 3 },
      ]);
    });

    it('never lets jobs take the whole pool, however many processes there are', async () => {
      const pooler = await readFile(resolve(import.meta.dirname, '../../../deployment/workerd/pgbouncer.mjs'), 'utf8');
      const poolSize = Number(/'KONDIS_PGBOUNCER_POOL_SIZE', (\d+)/.exec(pooler)?.[1]);
      const held = (queues: QueueName[], count: number) =>
        queues
          .flatMap((queue) => connectionsOf(runs.planQueueRunners(queue, replicas(count))))
          .reduce((sum, value) => sum + value, 0);
      const ofImport = [
        QueueName.ActivityParsing,
        QueueName.ActivityEnrichment,
        QueueName.ActivityRanking,
        QueueName.BackgroundTask,
        QueueName.ImageProcessing,
      ];

      for (const count of [0, 1, 2, 3, 5, 7, 11, 15, 31, 255]) {
        expect(held(Object.values(QueueName), count)).toBeLessThan(poolSize);
        // An import with photos leaves people a quarter of it.
        expect(held(ofImport, count)).toBeLessThanOrEqual(poolSize * 0.75);
      }
    });

    it('leaves a connection to renew leases where a job can keep a transaction open for minutes', () => {
      for (const queue of [QueueName.ActivityEnrichment, QueueName.Storage]) {
        expect(runs.QUEUE_CONNECTIONS[queue]).toBeGreaterThan(JOB_CONCURRENCY[queue]);
      }
    });
  });

  describe('runWokenQueue', () => {
    it('runs the queue here on a server of one process, with the connections it may hold', async () => {
      const { env, localRuns, send } = setup();

      const run = runs.runWokenQueue(env, QueueName.ActivityParsing);
      await settle();
      localRuns[0].end(done);
      await run;

      expect(localRuns).toHaveLength(1);
      expect(localRuns[0]).toMatchObject({ queue: QueueName.ActivityParsing, options: { slots: 3 } });
      expect(local.compositions).toEqual([expect.objectContaining({ connections: 6, asyncCommit: true })]);
      expect(local.closed).toBe(1);
      expect(send).not.toHaveBeenCalled();
    });

    it('commits synchronously for a queue whose work cannot be worked out again', async () => {
      const { env, localRuns } = setup();

      const run = runs.runWokenQueue(env, QueueName.BackgroundTask);
      await settle();
      localRuns[0].end(done);
      await run;

      expect(local.compositions).toEqual([expect.objectContaining({ connections: 3, asyncCommit: false })]);
    });

    it('asks the replica to run a queue that computes', async () => {
      const { env, localRuns, requests } = setup({ replicas: 1 });

      await runs.runWokenQueue(env, QueueName.ActivityEnrichment);
      await runs.runWokenQueue(env, QueueName.ActivityRanking);

      expect(requests).toEqual([
        { queue: QueueName.ActivityEnrichment, slots: 3, connections: 4, whole: true, budgetMs: BUDGET_MS },
        { queue: QueueName.ActivityRanking, slots: 1, connections: 1, whole: true, budgetMs: BUDGET_MS },
      ]);
      expect(localRuns).toHaveLength(0);
    });

    it('asks every replica to parse, tells each that it does not have the whole queue, and parses nothing here', async () => {
      const { env, localRuns, requests } = setup({ replicas: 2 });

      await runs.runWokenQueue(env, QueueName.ActivityParsing);

      const asked = { queue: QueueName.ActivityParsing, slots: 4, whole: false, budgetMs: BUDGET_MS };
      expect(requests).toEqual([
        { ...asked, connections: 3 },
        { ...asked, connections: 3 },
      ]);
      expect(localRuns).toHaveLength(0);
    });

    it('keeps a queue that moves files in the primary even when there are replicas', async () => {
      const { env, localRuns, requests } = setup({ replicas: 1 });

      const run = runs.runWokenQueue(env, QueueName.BackgroundTask);
      await settle();
      localRuns[0].end(done);
      await run;

      expect(requests).toHaveLength(0);
      expect(localRuns[0]).toMatchObject({ queue: QueueName.BackgroundTask, options: { slots: 3 } });
    });

    it('starts nothing for a queue that is running, and that run looks again before it ends', async () => {
      const { env, localRuns } = setup();

      const first = runs.runWokenQueue(env, QueueName.BackgroundTask);
      await settle();
      await runs.runWokenQueue(env, QueueName.BackgroundTask);

      expect(localRuns).toHaveLength(1);
      // The run is told once that work was announced while it looked.
      expect(localRuns[0].options.shouldContinue?.()).toBe(true);
      expect(localRuns[0].options.shouldContinue?.()).toBe(false);
      localRuns[0].end(done);
      await first;
      expect(localRuns).toHaveLength(1);
    });

    it('runs the queue once more when a wake-up arrived that the run did not see', async () => {
      const { env, localRuns } = setup();

      const first = runs.runWokenQueue(env, QueueName.BackgroundTask);
      await settle();
      await runs.runWokenQueue(env, QueueName.BackgroundTask);
      localRuns[0].end(done);
      await settle();

      expect(localRuns).toHaveLength(2);
      localRuns[1].end(done);
      await first;
      expect(localRuns).toHaveLength(2);
    });

    it('wakes the queue again when a run gave up its place with work left', async () => {
      const { env, localRuns, send } = setup();

      const run = runs.runWokenQueue(env, QueueName.BackgroundTask);
      await settle();
      localRuns[0].end({ processed: 40, more: true });
      await run;

      expect(send).toHaveBeenCalledExactlyOnceWith({ wake: QueueName.BackgroundTask }, undefined);
    });

    it("runs a replica's share here when the replica cannot be reached", async () => {
      const { env, localRuns, runners } = setup({ replicas: 1 });
      runners[0].fetch.mockRejectedValueOnce(new Error('connection refused'));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const run = runs.runWokenQueue(env, QueueName.ActivityEnrichment);
      await settle();
      localRuns[0].end(done);
      await run;

      expect(localRuns[0]).toMatchObject({ queue: QueueName.ActivityEnrichment, options: { slots: 3 } });
      expect(local.compositions).toEqual([expect.objectContaining({ connections: 4 })]);
      expect(warn).toHaveBeenCalledOnce();
    });

    it('wakes the queue as soon as one of its runs gives up its place, while another still goes', async () => {
      const { answers, env, send } = setup({ replicas: 2 });
      const slow = deferred<QueueRunResult>();
      answers.push(Promise.resolve({ processed: 9, more: true }), slow.promise);

      const run = runs.runWokenQueue(env, QueueName.ActivityParsing);
      await settle();

      expect(send).toHaveBeenCalledExactlyOnceWith({ wake: QueueName.ActivityParsing }, undefined);
      slow.resolve(done);
      await run;
      expect(send).toHaveBeenCalledOnce();
    });
  });

  describe('the time a delivery has', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    it('gives each run what is left of it', async () => {
      const { env, localRuns } = setup();

      const run = runs.runWokenQueue(env, QueueName.BackgroundTask);
      await turn();
      expect(localRuns[0].options.budgetMs).toBe(BUDGET_MS);
      await vi.advanceTimersByTimeAsync(60_000);
      await runs.runWokenQueue(env, QueueName.BackgroundTask);
      localRuns[0].end(done);
      await turn();

      expect(localRuns[1].options.budgetMs).toBe(BUDGET_MS - 60_000);
      localRuns[1].end(done);
      await run;
    });

    it('hands over with a wake-up when work is announced after its time is spent', async () => {
      const { env, localRuns, send } = setup();

      const run = runs.runWokenQueue(env, QueueName.BackgroundTask);
      await turn();
      await vi.advanceTimersByTimeAsync(BUDGET_MS);
      await runs.runWokenQueue(env, QueueName.BackgroundTask);
      expect(send).not.toHaveBeenCalled();
      localRuns[0].end(done);
      await run;

      // The announced work is not run in this delivery, which has lasted long enough.
      expect(localRuns).toHaveLength(1);
      expect(send).toHaveBeenCalledExactlyOnceWith({ wake: QueueName.BackgroundTask }, undefined);
    });

    it('gives up its place when it is spent with a long job still running, so the queue gets a new run', async () => {
      const { env, localRuns, send } = setup();
      const first = runs.runWokenQueue(env, QueueName.BackgroundTask);
      await turn();

      // The run takes no more jobs and says so, while one of its jobs still goes.
      localRuns[0].options.onBudgetSpent?.();
      await turn();
      expect(send).toHaveBeenCalledExactlyOnceWith({ wake: QueueName.BackgroundTask }, undefined);
      const next = runs.runWokenQueue(env, QueueName.BackgroundTask);
      await turn();
      expect(localRuns).toHaveLength(2);

      // When the long job ends, the first run neither wakes the queue again nor ends its successor.
      localRuns[0].end({ processed: 3, more: true });
      await first;
      await runs.wakeQueue(env, QueueName.BackgroundTask);
      expect(send).toHaveBeenCalledOnce();
      expect(localRuns[1].options.shouldContinue?.()).toBe(true);
      localRuns[1].end(done);
      await next;
    });

    it('does not give up a place it no longer has', async () => {
      const { env, localRuns, send } = setup();
      const first = runs.runWokenQueue(env, QueueName.BackgroundTask);
      await turn();

      localRuns[0].options.onBudgetSpent?.();
      localRuns[0].options.onBudgetSpent?.();
      await turn();

      expect(send).toHaveBeenCalledOnce();
      localRuns[0].end({ processed: 1, more: true });
      await first;
    });

    it('keeps its place in a replica, whose jobs are short and whose successor the primary starts', async () => {
      const { env, localRuns } = setup();
      const response = runs.handleQueueRunRequest(
        request({ queue: QueueName.ActivityParsing, slots: 5, connections: 2, whole: true }),
        env,
      );
      await turn();

      expect(localRuns[0].options.onBudgetSpent).toBeUndefined();
      localRuns[0].end(done);
      await response;
    });

    it('tells the replica how long it has, which shrinks as the primary asks again', async () => {
      const { answers, env, requests } = setup({ replicas: 1 });
      const first = deferred<QueueRunResult>();
      answers.push(first.promise);

      const run = runs.runWokenQueue(env, QueueName.ActivityEnrichment);
      await turn();
      await vi.advanceTimersByTimeAsync(90_000);
      await runs.wakeQueue(env, QueueName.ActivityEnrichment);
      first.resolve(done);
      await run;

      expect(requests.map(({ budgetMs }) => budgetMs)).toEqual([BUDGET_MS, BUDGET_MS - 90_000]);
    });

    it('waits for a run of the replica that it lost track of, and asks again', async () => {
      const { answers, env, requests, send } = setup({ replicas: 1 });
      answers.push(Promise.resolve({ processed: 0, more: false, busy: true }));

      const run = runs.runWokenQueue(env, QueueName.ActivityEnrichment);
      await turn();
      expect(requests).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(999);
      expect(requests).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      await run;

      expect(requests).toHaveLength(2);
      expect(send).not.toHaveBeenCalled();
    });

    it('stops waiting for such a run when its own time is spent, and hands over', async () => {
      const { env, runners, send } = setup({ replicas: 1 });
      runners[0].fetch.mockImplementation(() =>
        Promise.resolve(Response.json({ processed: 0, more: false, busy: true })),
      );

      const run = runs.runWokenQueue(env, QueueName.ActivityEnrichment);
      await vi.advanceTimersByTimeAsync(BUDGET_MS + 1000);
      await run;

      // It asked about once a second for as long as it had.
      expect(runners[0].fetch.mock.calls).toHaveLength(BUDGET_MS / 1000);
      expect(send).toHaveBeenCalledExactlyOnceWith({ wake: QueueName.ActivityEnrichment }, undefined);
    });
  });

  describe('a run that the runtime ended', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.spyOn(console, 'warn').mockImplementation(() => {});
    });

    it('is replaced by the next wake-up once it has been silent for half a minute', async () => {
      const { env, localRuns, send } = setup();
      loseNextRun();
      void runs.runWokenQueue(env, QueueName.BackgroundTask);
      await turn();

      await vi.advanceTimersByTimeAsync(29_000);
      await runs.runWokenQueue(env, QueueName.BackgroundTask);
      await runs.wakeQueue(env, QueueName.BackgroundTask);
      // Still taken for alive: the wake-ups only marked it.
      expect(localRuns).toHaveLength(1);
      expect(send).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1000);
      await runs.wakeQueue(env, QueueName.BackgroundTask);
      expect(send).toHaveBeenCalledExactlyOnceWith({ wake: QueueName.BackgroundTask }, undefined);
      const next = runs.runWokenQueue(env, QueueName.BackgroundTask);
      await turn();

      expect(localRuns).toHaveLength(2);
      expect(console.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('was lost'));
      localRuns[1].end(done);
      await next;
    });

    it('does not end the run that replaced it if it returns after all', async () => {
      const { env, localRuns, send } = setup();
      loseNextRun();
      const lost = runs.runWokenQueue(env, QueueName.BackgroundTask);
      await turn();
      await vi.advanceTimersByTimeAsync(30_000);
      const next = runs.runWokenQueue(env, QueueName.BackgroundTask);
      await turn();

      localRuns[0].end(done);
      await lost;
      await runs.wakeQueue(env, QueueName.BackgroundTask);

      // The second run is still the queue's run: the wake-up marked it and sent nothing.
      expect(send).not.toHaveBeenCalled();
      expect(localRuns[1].options.shouldContinue?.()).toBe(true);
      localRuns[1].end(done);
      await next;
    });

    it('is not mistaken for a run that simply takes long', async () => {
      const { env, localRuns, send } = setup();
      const run = runs.runWokenQueue(env, QueueName.BackgroundTask);
      await turn();

      await vi.advanceTimersByTimeAsync(3 * 60 * 1000);
      await runs.runWokenQueue(env, QueueName.BackgroundTask);
      await runs.wakeQueue(env, QueueName.BackgroundTask);

      expect(localRuns).toHaveLength(1);
      expect(send).not.toHaveBeenCalled();
      expect(console.warn).not.toHaveBeenCalled();
      localRuns[0].end({ processed: 1, more: true });
      await run;
    });

    it('is replaced in a replica too, which then runs what the primary asks', async () => {
      const { env, localRuns } = setup();
      loseNextRun();
      void runs.handleQueueRunRequest(
        request({ queue: QueueName.ActivityParsing, slots: 5, connections: 2, whole: true }),
        env,
      );
      await turn();
      await vi.advanceTimersByTimeAsync(30_000);

      const response = runs.handleQueueRunRequest(
        request({ queue: QueueName.ActivityParsing, slots: 5, connections: 2, whole: true }),
        env,
      );
      await turn();
      localRuns[1].end({ processed: 3, more: false });

      const answered = await response;
      await expect(answered.json()).resolves.toEqual({ processed: 3, more: false });
    });
  });

  describe('wakeQueue', () => {
    it('only tells the runs of a queue whose runs are all going in the primary', async () => {
      const { answers, env, requests, rings, send } = setup({ replicas: 1 });
      const first = deferred<QueueRunResult>();
      answers.push(first.promise);

      const run = runs.runWokenQueue(env, QueueName.ActivityEnrichment);
      await settle();
      await runs.wakeQueue(env, QueueName.ActivityEnrichment);
      expect(send).not.toHaveBeenCalled();
      expect(rings).toEqual([QueueName.ActivityEnrichment]);
      first.resolve(done);
      await run;

      // The mark made the primary ask the replica once more.
      expect(requests).toHaveLength(2);
    });

    it('does without a replica that cannot be asked to ring', async () => {
      const { answers, env, requests, runners } = setup({ replicas: 1 });
      const first = deferred<QueueRunResult>();
      answers.push(first.promise);
      const run = runs.runWokenQueue(env, QueueName.ActivityEnrichment);
      await settle();

      runners[0].fetch.mockRejectedValueOnce(new Error('connection refused'));
      await expect(runs.wakeQueue(env, QueueName.ActivityEnrichment)).resolves.toBeUndefined();
      first.resolve(done);
      await run;

      expect(requests).toHaveLength(2);
    });

    it('ends the wait of a run in this process, each time it waits again', async () => {
      const { env, localRuns } = setup();
      const run = runs.runWokenQueue(env, QueueName.BackgroundTask);
      await settle();
      const { nextAnnouncement } = localRuns[0].options;
      const heard = vi.fn();

      for (const times of [1, 2]) {
        void nextAnnouncement?.().then(heard);
        await settle();
        expect(heard).toHaveBeenCalledTimes(times - 1);
        await runs.wakeQueue(env, QueueName.BackgroundTask);
        await settle();
        expect(heard).toHaveBeenCalledTimes(times);
      }
      localRuns[0].options.shouldContinue?.();
      localRuns[0].end(done);
      await run;
    });

    it('is heard by the run that has the queue, not by one that gave up its place', async () => {
      const { env, localRuns } = setup();
      const first = runs.runWokenQueue(env, QueueName.BackgroundTask);
      await settle();
      localRuns[0].options.onBudgetSpent?.();
      const second = runs.runWokenQueue(env, QueueName.BackgroundTask);
      await settle();

      const heard = vi.fn();
      void localRuns[1].options.nextAnnouncement?.().then(() => heard('second'));
      void localRuns[0].options.nextAnnouncement?.().then(() => heard('first'));
      await runs.wakeQueue(env, QueueName.BackgroundTask);
      await settle();

      expect(heard).toHaveBeenCalledExactlyOnceWith('second');
      localRuns[1].options.shouldContinue?.();
      for (const { end } of localRuns) {
        end(done);
      }
      await Promise.all([first, second]);
    });

    it('always sends a delayed wake as a message, which carries the delay', async () => {
      const { env, localRuns, send } = setup();

      const run = runs.runWokenQueue(env, QueueName.ActivityRanking);
      await settle();
      await runs.wakeQueue(env, QueueName.ActivityRanking, 2.2);
      localRuns[0].end(done);
      await run;

      expect(send).toHaveBeenCalledExactlyOnceWith({ wake: QueueName.ActivityRanking }, { delaySeconds: 3 });
    });
  });

  describe('handleQueueRunRequest', () => {
    it('runs the slots it is asked for on its share of the connections and answers with the result', async () => {
      const { env, localRuns } = setup();

      const response = runs.handleQueueRunRequest(
        request({ queue: QueueName.ActivityParsing, slots: 5, connections: 2, whole: true }),
        env,
      );
      await settle();
      localRuns[0].end({ processed: 7, more: false });

      const answered = await response;
      await expect(answered.json()).resolves.toEqual({ processed: 7, more: false });
      expect(localRuns[0]).toMatchObject({ queue: QueueName.ActivityParsing, options: { slots: 5 } });
      expect(local.compositions).toEqual([expect.objectContaining({ connections: 2 })]);
    });

    it('tells the primary when it already has a run of the queue, and has that run look again', async () => {
      const { env, localRuns } = setup();
      const first = runs.handleQueueRunRequest(
        request({ queue: QueueName.ActivityParsing, slots: 5, connections: 2, whole: true }),
        env,
      );
      await settle();

      const second = await runs.handleQueueRunRequest(
        request({ queue: QueueName.ActivityParsing, slots: 5, connections: 2, whole: true }),
        env,
      );

      await expect(second.json()).resolves.toEqual({ processed: 0, more: false, busy: true });
      expect(localRuns).toHaveLength(1);
      expect(localRuns[0].options.shouldContinue?.()).toBe(true);
      localRuns[0].end(done);
      await first;
    });

    it('rings for its run when the primary asks it to, and starts none', async () => {
      const { env, localRuns } = setup();
      const ring = () => runs.handleQueueRunRequest(request({ queue: QueueName.ActivityParsing, ring: true }), env);

      await expect(ring()).resolves.toMatchObject({ status: 200 });
      expect(localRuns).toHaveLength(0);

      const run = runs.handleQueueRunRequest(
        request({ queue: QueueName.ActivityParsing, slots: 5, connections: 2, whole: true }),
        env,
      );
      await settle();
      const heard = vi.fn();
      void localRuns[0].options.nextAnnouncement?.().then(heard);
      await ring();
      await settle();

      expect(heard).toHaveBeenCalledOnce();
      expect(localRuns[0].options.shouldContinue?.()).toBe(true);
      expect(localRuns).toHaveLength(1);
      localRuns[0].end(done);
      await run;
    });

    it.each([
      ['the time the primary has left', 5000, 5000],
      ['no more than a run may take', 1e9, BUDGET_MS],
      ['nothing when the primary has none left', -5, 0],
      ['a whole run when what the primary says is no number', 'soon', BUDGET_MS],
    ])('gives its run %s', async (_name, budgetMs, expected) => {
      const { env, localRuns } = setup();

      const response = runs.handleQueueRunRequest(
        request({ queue: QueueName.ActivityParsing, slots: 5, connections: 2, whole: true, budgetMs }),
        env,
      );
      await settle();
      localRuns[0].end(done);
      await response;

      expect(localRuns[0].options.budgetMs).toBe(expected);
    });

    it('marks its own run for a wake-up when it has the whole queue, and sends a message when it has a share', async () => {
      const { env, localRuns, send } = setup();

      const whole = runs.handleQueueRunRequest(
        request({ queue: QueueName.ActivityParsing, slots: 5, connections: 2, whole: true }),
        env,
      );
      const share = runs.handleQueueRunRequest(
        request({ queue: QueueName.ActivityEnrichment, slots: 2, connections: 2, whole: false }),
        env,
      );
      await settle();
      await runs.wakeQueue(env, QueueName.ActivityParsing);
      expect(send).not.toHaveBeenCalled();
      await runs.wakeQueue(env, QueueName.ActivityEnrichment);
      expect(send).toHaveBeenCalledExactlyOnceWith({ wake: QueueName.ActivityEnrichment }, undefined);

      for (const run of localRuns) {
        run.end(done);
      }
      await settle();
      // The marked run looked again.
      expect(localRuns.filter((run) => run.queue === QueueName.ActivityParsing)).toHaveLength(2);
      localRuns.at(-1)!.end(done);
      await Promise.all([whole, share]);
    });

    it.each([
      ['another path', () => request({ queue: QueueName.ActivityParsing, slots: 1 }, '/elsewhere'), 404],
      ['another method', () => request(undefined, JOB_RUNNER_PATH, 'GET'), 404],
      ['an unknown queue', () => request({ queue: 'nope', slots: 1, connections: 1 }), 400],
      ['no slots', () => request({ queue: QueueName.ActivityParsing, connections: 1 }), 400],
      ['a fraction of a slot', () => request({ queue: QueueName.ActivityParsing, slots: 1.5, connections: 1 }), 400],
      ['too many slots', () => request({ queue: QueueName.ActivityParsing, slots: 65, connections: 1 }), 400],
      ['no connections', () => request({ queue: QueueName.ActivityParsing, slots: 1 }), 400],
      ['too many connections', () => request({ queue: QueueName.ActivityParsing, slots: 1, connections: 65 }), 400],
      [
        'a body that is not JSON',
        () => new Request('https://job-runner.internal/internal/queue-run', { method: 'POST', body: '{' }),
        400,
      ],
    ])('refuses %s', async (_name, make, status) => {
      const { env, localRuns } = setup();

      const response = await runs.handleQueueRunRequest(make(), env);

      expect(response.status).toBe(status);
      expect(localRuns).toHaveLength(0);
    });
  });
});
