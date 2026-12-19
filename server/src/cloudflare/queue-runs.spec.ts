import { Effect } from 'effect';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { WorkerBindings } from 'src/composition.worker';
import { QueueName } from 'src/enum';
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

const setup = ({ replicas = 0 } = {}) => {
  const send = vi.fn(() => Promise.resolve());
  const queue = { send };
  const requests: { queue: QueueName; slots: number; whole: boolean }[] = [];
  const answers: Promise<QueueRunResult>[] = [];
  const runner = () => ({
    fetch: vi.fn(async (request: Request) => {
      requests.push(await request.json());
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
  return { answers, env, localRuns, requests, runners, send };
};

const JOB_RUNNER_PATH = '/internal/queue-run';
const request = (body: unknown, path = JOB_RUNNER_PATH, method = 'POST') =>
  new Request(`https://job-runner.internal${path}`, {
    method,
    ...(method === 'POST' && { body: JSON.stringify(body) }),
  });

describe('queue runs', () => {
  let runs: Runs;

  beforeEach(async () => {
    // The runs that are going are kept for the life of the module.
    vi.resetModules();
    Object.assign(local, { compositions: [], closed: 0 });
    runs = await import('src/cloudflare/queue-runs');
  });

  describe('planQueueRunners', () => {
    const remotes = [1, 2].map((index) => ({ key: `runner-${index}`, remote: { fetch: vi.fn() } }));

    it('runs every slot here when there are no replicas', () => {
      expect(runs.planQueueRunners(3, [])).toEqual([{ key: 'local', slots: 3 }]);
    });

    it('shares the slots of a queue that computes over the replicas alone', () => {
      expect(runs.planQueueRunners(5, remotes)).toEqual([
        { ...remotes[0], slots: 3 },
        { ...remotes[1], slots: 2 },
      ]);
      expect(runs.planQueueRunners(1, remotes)).toEqual([{ ...remotes[0], slots: 1 }]);
    });

    it('keeps a queue that does not compute in this process', () => {
      expect(runs.planQueueRunners(3, remotes, false)).toEqual([{ key: 'local', slots: 3 }]);
    });
  });

  describe('runWokenQueue', () => {
    it('runs the queue here on a server of one process, with a connection for each slot and two to spare', async () => {
      const { env, localRuns, send } = setup();

      const run = runs.runWokenQueue(env, QueueName.ActivityParsing);
      await settle();
      localRuns[0].end(done);
      await run;

      expect(localRuns).toHaveLength(1);
      expect(localRuns[0]).toMatchObject({ queue: QueueName.ActivityParsing, options: { slots: 3 } });
      expect(local.compositions).toEqual([expect.objectContaining({ connections: 5, asyncCommit: true })]);
      expect(local.closed).toBe(1);
      expect(send).not.toHaveBeenCalled();
    });

    it('commits synchronously for a queue whose work cannot be worked out again', async () => {
      const { env, localRuns } = setup();

      const run = runs.runWokenQueue(env, QueueName.BackgroundTask);
      await settle();
      localRuns[0].end(done);
      await run;

      expect(local.compositions).toEqual([expect.objectContaining({ connections: 5, asyncCommit: false })]);
    });

    it('asks the replica to run a queue that computes, with more parse slots than one process gets', async () => {
      const { env, localRuns, requests } = setup({ replicas: 1 });

      await runs.runWokenQueue(env, QueueName.ActivityParsing);
      await runs.runWokenQueue(env, QueueName.ActivityRanking);

      expect(requests).toEqual([
        { queue: QueueName.ActivityParsing, slots: 5, whole: true },
        { queue: QueueName.ActivityRanking, slots: 1, whole: true },
      ]);
      expect(localRuns).toHaveLength(0);
    });

    it('tells each of several replicas that it does not have the whole queue', async () => {
      const { env, requests } = setup({ replicas: 2 });

      await runs.runWokenQueue(env, QueueName.ActivityParsing);

      expect(requests.toSorted((a, b) => b.slots - a.slots)).toEqual([
        { queue: QueueName.ActivityParsing, slots: 3, whole: false },
        { queue: QueueName.ActivityParsing, slots: 2, whole: false },
      ]);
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
      expect(warn).toHaveBeenCalledOnce();
      warn.mockRestore();
    });
  });

  describe('wakeQueue', () => {
    it('sends a message for a queue that is not running', async () => {
      const { env, send } = setup();

      await runs.wakeQueue(env, QueueName.ActivityParsing);

      expect(send).toHaveBeenCalledExactlyOnceWith({ wake: QueueName.ActivityParsing }, undefined);
    });

    it('only marks a queue whose runs are all going in the primary', async () => {
      const { answers, env, requests, send } = setup({ replicas: 1 });
      const first = deferred<QueueRunResult>();
      answers.push(first.promise);

      const run = runs.runWokenQueue(env, QueueName.ActivityParsing);
      await settle();
      await runs.wakeQueue(env, QueueName.ActivityParsing);
      expect(send).not.toHaveBeenCalled();
      first.resolve(done);
      await run;

      // The mark made the primary ask the replica once more.
      expect(requests).toHaveLength(2);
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
    it('is served at the path the primary asks', () => {
      expect(runs.JOB_RUNNER_PATH).toBe(JOB_RUNNER_PATH);
    });

    it('runs the slots it is asked for and answers with the result', async () => {
      const { env, localRuns } = setup();

      const response = runs.handleQueueRunRequest(
        request({ queue: QueueName.ActivityParsing, slots: 5, whole: true }),
        env,
      );
      await settle();
      localRuns[0].end({ processed: 7, more: false });

      const answered = await response;
      await expect(answered.json()).resolves.toEqual({ processed: 7, more: false });
      expect(localRuns[0]).toMatchObject({ queue: QueueName.ActivityParsing, options: { slots: 5 } });
      expect(local.compositions).toEqual([expect.objectContaining({ connections: 7 })]);
    });

    it('marks its own run for a wake-up when it has the whole queue, and sends a message when it has a share', async () => {
      const { env, localRuns, send } = setup();

      const whole = runs.handleQueueRunRequest(
        request({ queue: QueueName.ActivityParsing, slots: 5, whole: true }),
        env,
      );
      const share = runs.handleQueueRunRequest(
        request({ queue: QueueName.ActivityEnrichment, slots: 2, whole: false }),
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
      ['an unknown queue', () => request({ queue: 'nope', slots: 1 }), 400],
      ['no slots', () => request({ queue: QueueName.ActivityParsing }), 400],
      ['a fraction of a slot', () => request({ queue: QueueName.ActivityParsing, slots: 1.5 }), 400],
      ['too many slots', () => request({ queue: QueueName.ActivityParsing, slots: 65 }), 400],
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
