import {
  createWorkerInvocationComposition,
  workerQueueBindings,
  type WorkerBindings,
  type WorkerJobRunner,
} from 'src/composition.worker';
import { runEffect, scopedResource } from 'src/effect';
import { QueueName } from 'src/enum';
import { DERIVED_DATA_QUEUES, JOB_CONCURRENCY } from 'src/jobs/job-semantics';
import { CloudflareQueueRepository } from 'src/repositories/cloudflare/cloudflare-queue.repository';
import type { QueueRunResult } from 'src/services/postgres-job.service';

/*
How the self-hosted server runs its jobs.

A queue message names no job. It wakes the queue: the server then takes that queue's ready jobs from PostgreSQL
and runs them, a few at a time, until none is left. Each workerd process runs JavaScript on one thread, so a
queue's slots are shared out over the processes: the primary, which receives the wake-ups, runs its share and asks
each replica to run the rest over that replica's private socket.

A wake-up for a queue that is already running starts nothing. It marks the run, which then looks once more before
it ends, so a job queued just as a run finishes is never left behind.
*/

export const JOB_RUNNER_PATH = '/internal/queue-run';
const MAX_RUNNER_SLOTS = 64;
// Connections a run may open beyond one per slot, for a job that works on several things at once, as unpacking a
// takeout does. They are opened only when asked for and closed again when idle.
const SPARE_CONNECTIONS = 2;

type Runner = { key: string; slots: number; remote?: WorkerJobRunner };
// `whole` is whether the run has every slot of its queue, so that nothing else needs waking while it goes.
type Flight = { running: boolean; again: boolean; whole: boolean };
type QueueRunRequest = { queue: QueueName; slots: number; whole: boolean };

const LOCAL = 'local';

// One per queue and runner, for as long as the isolate lives. The primary keeps one for each process it asks to
// run a queue; a replica keeps one for the run it was asked for.
const flights = new Map<string, Flight>();

const flightOf = (queue: QueueName, runner: Runner): Flight => {
  const key = `${queue}:${runner.key}`;
  let flight = flights.get(key);
  if (!flight) {
    flight = { running: false, again: false, whole: false };
    flights.set(key, flight);
  }
  return flight;
};

const remoteRunners = (env: WorkerBindings): { key: string; remote: WorkerJobRunner }[] => {
  const runners: { key: string; remote: WorkerJobRunner }[] = [];
  for (let index = 1; ; index += 1) {
    const remote = env[`JOB_RUNNER_${index}`];
    if (!remote) {
      return runners;
    }
    runners.push({ key: `runner-${index}`, remote });
  }
};

// Parse slots when replicas run the parsing. A parse job waits on the primary for its file and on the database for
// longer than it computes, so three slots leave a replica's thread idle half the time. Measured with one replica.
const REPLICA_PARSE_SLOTS = 5;

/**
Shares a queue's slots over the processes.

The primary serves stored files, queues and realtime connections to every process, all on its one thread. A job that
computes there holds up the replicas' jobs as well as its own, so when there are replicas they run the queues that
compute. A job that mostly moves files is better off in the primary, where storage is a local call, so the primary
runs every other queue.
*/
export const planQueueRunners = (
  concurrency: number,
  remotes: readonly { key: string; remote: WorkerJobRunner }[],
  computes = true,
): Runner[] => {
  const replicas: Runner[] = remotes.map((remote) => ({ ...remote, slots: 0 }));
  const local: Runner = { key: LOCAL, slots: 0 };
  const order = computes && replicas.length > 0 ? replicas : [local];
  for (let slot = 0; slot < concurrency; slot += 1) {
    order[slot % order.length].slots += 1;
  }
  return [...replicas, local].filter(({ slots }) => slots > 0);
};

const runnersOf = (env: WorkerBindings, queue: QueueName): Runner[] => {
  const remotes = remoteRunners(env);
  const slots =
    queue === QueueName.ActivityParsing && remotes.length > 0
      ? Math.max(JOB_CONCURRENCY[queue], REPLICA_PARSE_SLOTS)
      : JOB_CONCURRENCY[queue];
  return planQueueRunners(slots, remotes, DERIVED_DATA_QUEUES.has(queue));
};

/**
Runs a queue's jobs in this process until the queue is empty.
*/
export const runQueueLocally = (
  env: WorkerBindings,
  queue: QueueName,
  slots: number,
  shouldContinue?: () => boolean,
): Promise<QueueRunResult> =>
  runEffect(
    scopedResource(
      () =>
        createWorkerInvocationComposition(env, {
          connections: slots + SPARE_CONNECTIONS,
          asyncCommit: DERIVED_DATA_QUEUES.has(queue),
          wake: (woken, delaySeconds) => wakeQueue(env, woken, delaySeconds),
        }),
      (composition) => composition.postgresJobService.runQueue(queue, { slots, shouldContinue }),
    ),
  );

const isQueueRunResult = (value: unknown): value is QueueRunResult =>
  Boolean(value) &&
  typeof value === 'object' &&
  typeof (value as QueueRunResult).processed === 'number' &&
  typeof (value as QueueRunResult).more === 'boolean';

const runQueueRemotely = async (remote: WorkerJobRunner, request: QueueRunRequest): Promise<QueueRunResult> => {
  const response = await remote.fetch(
    new Request(`https://job-runner.internal${JOB_RUNNER_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    }),
  );
  if (!response.ok) {
    throw new Error(`Job runner answered with HTTP ${response.status}`);
  }
  const result: unknown = await response.json();
  if (!isQueueRunResult(result)) {
    throw new Error('Job runner returned an invalid result');
  }
  return result;
};

const fly = async (
  env: WorkerBindings,
  queue: QueueName,
  runner: Runner,
  whole: boolean,
): Promise<QueueRunResult | undefined> => {
  const flight = flightOf(queue, runner);
  if (flight.running) {
    flight.again = true;
    return undefined;
  }
  flight.running = true;
  flight.whole = whole;
  const announced = () => {
    const again = flight.again;
    flight.again = false;
    return again;
  };
  try {
    for (;;) {
      flight.again = false;
      const remote = runner.remote;
      const result = remote
        ? await runQueueRemotely(remote, { queue, slots: runner.slots, whole }).catch((error: unknown) => {
            // The jobs still have to run. This process takes the replica's share until the next wake-up.
            console.warn(`Job runner ${runner.key} failed for ${queue}; running its jobs here`, {
              error: error instanceof Error ? error.message : String(error),
            });
            return runQueueLocally(env, queue, runner.slots, announced);
          })
        : await runQueueLocally(env, queue, runner.slots, announced);
      // Nothing may be awaited between this check and the `finally` below: a wake-up that arrives in between
      // would mark a run that no longer looks.
      if (result.more || !flight.again) {
        return result;
      }
    }
  } finally {
    flight.running = false;
  }
};

/**
Serves a queue run to the primary process. Reachable only through the replica's private socket.
*/
export const handleQueueRunRequest = async (request: Request, env: WorkerBindings): Promise<Response> => {
  if (request.method !== 'POST' || new URL(request.url).pathname !== JOB_RUNNER_PATH) {
    return Response.json({ statusCode: 404, message: 'Not Found' }, { status: 404 });
  }
  const body = (await request.json().catch(() => {})) as Partial<Record<keyof QueueRunRequest, unknown>> | undefined;
  const queue = Object.values(QueueName).find((name) => name === body?.queue);
  const slots = body?.slots;
  if (!queue || typeof slots !== 'number' || !Number.isSafeInteger(slots) || slots < 1 || slots > MAX_RUNNER_SLOTS) {
    return Response.json({ statusCode: 400, message: 'Bad Request' }, { status: 400 });
  }
  // The primary asks for one run of a queue at a time. Were it to ask again, the run that is going looks again.
  const result = await fly(env, queue, { key: LOCAL, slots }, body?.whole === true);
  return Response.json(result ?? ({ processed: 0, more: false } satisfies QueueRunResult));
};

/**
Handles a wake-up: starts the queue's runs that are not going and resolves when the ones it started have ended.
*/
export const runWokenQueue = async (env: WorkerBindings, queue: QueueName): Promise<void> => {
  const runners = runnersOf(env, queue);
  const outcomes = await Promise.allSettled(runners.map((runner) => fly(env, queue, runner, runners.length === 1)));
  const failure = outcomes.find((outcome) => outcome.status === 'rejected');
  if (outcomes.some((outcome) => outcome.status === 'fulfilled' && outcome.value?.more)) {
    // A run gave up its place after its time budget; the next one carries on.
    await new CloudflareQueueRepository(workerQueueBindings(env)).wake(queue);
  }
  if (failure) {
    throw failure.reason;
  }
};

/**
Tells a queue that it has work. A queue whose runs this process knows to be going is only marked, which costs
nothing: the primary knows all of a queue's runs, and a replica knows its own run when that has all of the queue's
slots. Otherwise the wake-up travels as a queue message, which also carries a delay.
*/
export const wakeQueue = async (env: WorkerBindings, queue: QueueName, delaySeconds = 0): Promise<void> => {
  if (delaySeconds === 0) {
    const runners = runnersOf(env, queue);
    const mine = runners.map((runner) => flightOf(queue, runner));
    // A replica plans as if it were alone, so the one flight it finds is that of the run it was asked for.
    const covered = mine.every((flight) => flight.running) && (runners.some(({ remote }) => remote) || mine[0].whole);
    if (covered) {
      for (const flight of mine) {
        flight.again = true;
      }
      return;
    }
  }
  await new CloudflareQueueRepository(workerQueueBindings(env)).wake(queue, delaySeconds);
};
