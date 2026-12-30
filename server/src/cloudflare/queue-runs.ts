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
import { QUEUE_RUN_BUDGET_MS, type QueueRunResult } from 'src/services/postgres-job.service';

/*
How the self-hosted server runs its jobs.

A queue message names no job. It wakes the queue: the server then takes that queue's ready jobs from PostgreSQL
and runs them, a few at a time, until none is left. Each workerd process runs JavaScript on one thread, so a
queue's slots are shared out over the processes: the primary, which receives the wake-ups, runs its share and asks
each replica to run the rest over that replica's private socket.

A wake-up for a queue that is already running starts nothing. It marks the run, which then looks once more before
it ends, so a job queued just as a run finishes is never left behind. It also rings for the run, so that one that
waits for work looks at once: the primary rings for a replica's run by asking the replica to.

A run and the wake-up that carries it are given a few minutes and then hand over to a new wake-up, because the
queue that delivers wake-ups ends a delivery that takes too long. A run that is ended that way, or lost with its
connection, stops marking itself as alive, and the next wake-up starts a new one in its place.
*/

export const JOB_RUNNER_PATH = '/internal/queue-run';
const MAX_RUNNER_SLOTS = 64;

// How often a run says that it is alive, and how long without a word before it is taken for lost. The second is
// long enough for one job to keep the thread to itself for a while.
const FLIGHT_BEAT_MS = 1000;
const FLIGHT_LOST_MS = 30_000;
// How soon the primary asks a replica again when the replica has a run of the queue that the primary does not know.
const BUSY_RUNNER_RETRY_MS = 1000;

type Runner = { key: string; slots: number; connections: number; remote?: WorkerJobRunner };
/*
`owner` is the run that is going, if any, and `beatAt` when it last said so. `whole` is whether the run has every
slot of its queue, so that nothing else needs waking while it goes. `ring` ends the wait of a run in this process.
*/
type Flight = { owner?: number; beatAt: number; again: boolean; whole: boolean; ring?: () => void };
type QueueRunRequest = { queue: QueueName; slots: number; connections: number; whole: boolean; budgetMs?: number };
// Asks a replica to ring for its run of the queue, if it has one.
type QueueRingRequest = { queue: QueueName; ring: true };
// `busy` is a replica's answer when it already has a run of the queue going: it has told that run to look again.
type RunnerResult = QueueRunResult & { busy?: boolean };

const LOCAL = 'local';
const owners = { last: 0 };

// One per queue and runner, for as long as the isolate lives. The primary keeps one for each process it asks to
// run a queue; a replica keeps one for the run it was asked for.
const flights = new Map<string, Flight>();

const flightOf = (queue: QueueName, runner: Pick<Runner, 'key'>): Flight => {
  const key = `${queue}:${runner.key}`;
  let flight = flights.get(key);
  if (!flight) {
    flight = { beatAt: 0, again: false, whole: false };
    flights.set(key, flight);
  }
  return flight;
};

// A run that the runtime ended never reaches the code that clears it, so a run counts only while it keeps saying so.
const isFlying = (flight: Flight): boolean => flight.owner !== undefined && Date.now() - flight.beatAt < FLIGHT_LOST_MS;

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

// Parse slots of each replica, which run the parsing when there are any. A parse job waits on the database for about
// as long as it computes.
const REPLICA_PARSE_SLOTS = 4;

/*
The most database connections each queue's runs may hold, all processes together. People's requests take theirs from
the same pool, which has 20 for the whole server (deployment/workerd/pgbouncer.mjs). So these do not grow with the
number of processes, and all of them together leave the pool something for people. Only a run that hands over while a
long job still goes may add to them, with that job's connection, until the job ends.

Jobs take turns with a connection, and one that computes or waits for a file has none. That is why a few serve more
parse slots than there are connections. With a single replica the parse slots have one each and two beside them, for
taking jobs and for looking up who hears of a new activity. Enrichment and storage have one more than their slots:
their jobs can keep a transaction open for minutes, and meanwhile something has to renew their leases.

A job must never ask for a second connection while it has a transaction open. With every connection taken by jobs that
do, they would wait for each other for ever.
*/
export const QUEUE_CONNECTIONS = {
  [QueueName.ActivityParsing]: 6,
  [QueueName.ActivityEnrichment]: 4,
  [QueueName.ActivityRanking]: 1,
  [QueueName.BackgroundTask]: 3,
  [QueueName.ImageProcessing]: 1,
  [QueueName.Storage]: 3,
  [QueueName.VideoProcessing]: 1,
} satisfies Record<QueueName, number>;

const share = (total: number, parts: number, index: number): number =>
  Math.floor(total / parts) + (index < total % parts ? 1 : 0);

/**
Shares a queue's slots and its database connections over the processes.

The primary serves queues and realtime connections to every process and unpacks takeouts, all on its one thread. A
job that computes there holds up more than itself, so when there are replicas they run the queues that compute, and
the primary runs every other queue. Parsing goes to as many replicas as there are connections for it. The other queues
that compute go to one, since most of their jobs wait for one another anyway.
*/
export const planQueueRunners = (
  queue: QueueName,
  remotes: readonly { key: string; remote: WorkerJobRunner }[],
): Runner[] => {
  const connections = QUEUE_CONNECTIONS[queue];
  if (remotes.length === 0 || !DERIVED_DATA_QUEUES.has(queue)) {
    return [{ key: LOCAL, slots: JOB_CONCURRENCY[queue], connections }];
  }
  if (queue !== QueueName.ActivityParsing) {
    return [{ ...remotes[0], slots: JOB_CONCURRENCY[queue], connections }];
  }
  const parsers = remotes.slice(0, connections);
  return parsers.map((remote, index) => ({
    ...remote,
    slots: REPLICA_PARSE_SLOTS,
    connections: share(connections, parsers.length, index),
  }));
};

const runnersOf = (env: WorkerBindings, queue: QueueName): Runner[] => planQueueRunners(queue, remoteRunners(env));

/**
Runs a queue's jobs in this process until the queue is empty.
*/
export const runQueueLocally = (
  env: WorkerBindings,
  queue: QueueName,
  { slots, connections }: Pick<Runner, 'slots' | 'connections'>,
  shouldContinue?: () => boolean,
  budgetMs?: number,
  onBudgetSpent?: () => void,
  nextAnnouncement?: () => Promise<void>,
): Promise<QueueRunResult> =>
  runEffect(
    scopedResource(
      () =>
        createWorkerInvocationComposition(env, {
          connections,
          asyncCommit: DERIVED_DATA_QUEUES.has(queue),
          deferEvents: true,
          wake: (woken, delaySeconds) => wakeQueue(env, woken, delaySeconds),
        }),
      (composition) =>
        composition.postgresJobService.runQueue(queue, {
          slots,
          shouldContinue,
          budgetMs,
          onBudgetSpent,
          nextAnnouncement,
        }),
    ),
  );

const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 1 && Number(value) <= MAX_RUNNER_SLOTS;

const isRunnerResult = (value: unknown): value is RunnerResult =>
  Boolean(value) &&
  typeof value === 'object' &&
  typeof (value as RunnerResult).processed === 'number' &&
  typeof (value as RunnerResult).more === 'boolean';

const askReplica = (remote: WorkerJobRunner, request: QueueRunRequest | QueueRingRequest): Promise<Response> =>
  remote.fetch(
    new Request(`https://job-runner.internal${JOB_RUNNER_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    }),
  );

const runQueueRemotely = async (remote: WorkerJobRunner, request: QueueRunRequest): Promise<RunnerResult> => {
  const response = await askReplica(remote, request);
  if (!response.ok) {
    throw new Error(`Job runner answered with HTTP ${response.status}`);
  }
  const result: unknown = await response.json();
  if (!isRunnerResult(result)) {
    throw new Error('Job runner returned an invalid result');
  }
  return result;
};

const pause = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

const wake = (env: WorkerBindings, queue: QueueName) =>
  new CloudflareQueueRepository(workerQueueBindings(env)).wake(queue);

/*
Tells a run that is going that its queue has work. A replica that cannot be asked to ring is left to find the work
when its run looks again, and the mark makes sure that some run does.
*/
const announce = async (
  queue: QueueName,
  runner: Pick<Runner, 'key' | 'remote'>,
  flight = flightOf(queue, runner),
): Promise<void> => {
  flight.again = true;
  flight.ring?.();
  if (runner.remote) {
    await askReplica(runner.remote, { queue, ring: true })
      .then((response) => response.arrayBuffer())
      .catch(() => {});
  }
};

/*
Runs a queue on one runner unless a run is going there, and resolves with what it did. `handsOver` is for a run in
the process that receives the wake-ups: when its time is spent while a long job still runs, it gives up its place
and wakes the queue, so that the queue's other jobs get a new run beside it instead of waiting for that job.
*/
const fly = async (
  env: WorkerBindings,
  queue: QueueName,
  runner: Runner,
  whole: boolean,
  budgetMs = QUEUE_RUN_BUDGET_MS,
  handsOver = false,
): Promise<QueueRunResult | undefined> => {
  const flight = flightOf(queue, runner);
  if (isFlying(flight)) {
    await announce(queue, runner, flight);
    return undefined;
  }
  if (flight.owner !== undefined) {
    console.warn(`The run of ${queue} on ${runner.key} was lost; starting another`);
  }
  owners.last += 1;
  const owner = owners.last;
  flight.owner = owner;
  flight.beatAt = Date.now();
  flight.whole = whole;
  // The timer dies with the invocation, which is what lets a run that was ended be told from one that is going.
  const beat = setInterval(() => {
    if (flight.owner === owner) {
      flight.beatAt = Date.now();
    }
  }, FLIGHT_BEAT_MS);
  const deadline = Date.now() + budgetMs;
  const announced = () => {
    const again = flight.again;
    flight.again = false;
    return again;
  };
  // A run that gave up its place must not take the bell of its successor.
  const nextAnnouncement = () =>
    new Promise<void>((resolve) => {
      if (flight.owner === owner) {
        flight.ring = resolve;
      }
    });
  let processed = 0;
  let handedOver = false;
  const handOver = handsOver
    ? () => {
        if (flight.owner !== owner) {
          return;
        }
        flight.owner = undefined;
        handedOver = true;
        wake(env, queue).catch((error: unknown) => {
          // The sweep wakes the queue within a minute.
          console.warn(`Could not hand the ${queue} queue over`, {
            error: error instanceof Error ? error.message : String(error),
          });
        });
      }
    : undefined;
  try {
    for (;;) {
      flight.again = false;
      const left = Math.max(0, deadline - Date.now());
      const remote = runner.remote;
      const result: RunnerResult = remote
        ? await runQueueRemotely(remote, {
            queue,
            slots: runner.slots,
            connections: runner.connections,
            whole,
            budgetMs: left,
          }).catch((error: unknown) => {
            // The jobs still have to run. This process takes the replica's share until the next wake-up.
            console.warn(`Job runner ${runner.key} failed for ${queue}; running its jobs here`, {
              error: error instanceof Error ? error.message : String(error),
            });
            return runQueueLocally(env, queue, runner, announced, left, undefined, nextAnnouncement);
          })
        : await runQueueLocally(env, queue, runner, announced, left, handOver, nextAnnouncement);
      processed += result.processed;
      if (handedOver) {
        // Its successor has the queue now, and was woken when this run gave up its place.
        return { processed, more: false };
      }
      if (result.busy) {
        // The replica has a run that this process lost track of. Its jobs are being run, so wait for it to end.
        await pause(BUSY_RUNNER_RETRY_MS);
        flight.again = true;
      }
      // Nothing may be awaited between this check and the `finally` below: a wake-up that arrives in between
      // would mark a run that no longer looks.
      if (result.more || !flight.again) {
        return { processed, more: result.more };
      }
      if (Date.now() >= deadline) {
        // Work was announced, and this delivery has had its time: a new wake-up carries on.
        return { processed, more: true };
      }
    }
  } finally {
    clearInterval(beat);
    if (flight.owner === owner) {
      flight.owner = undefined;
      flight.ring = undefined;
    }
  }
};

/**
Serves a queue run to the primary process. Reachable only through the replica's private socket.
*/
export const handleQueueRunRequest = async (request: Request, env: WorkerBindings): Promise<Response> => {
  if (request.method !== 'POST' || new URL(request.url).pathname !== JOB_RUNNER_PATH) {
    return Response.json({ statusCode: 404, message: 'Not Found' }, { status: 404 });
  }
  const body = (await request.json().catch(() => {})) as
    Partial<Record<keyof QueueRunRequest | keyof QueueRingRequest, unknown>> | undefined;
  const queue = Object.values(QueueName).find((name) => name === body?.queue);
  if (queue && body?.ring === true) {
    const flight = flightOf(queue, { key: LOCAL });
    if (isFlying(flight)) {
      await announce(queue, { key: LOCAL }, flight);
    }
    return Response.json({ rung: true });
  }
  const { slots, connections } = body ?? {};
  if (!queue || !isCount(slots) || !isCount(connections)) {
    return Response.json({ statusCode: 400, message: 'Bad Request' }, { status: 400 });
  }
  const asked = body?.budgetMs;
  const budgetMs =
    typeof asked === 'number' && Number.isFinite(asked)
      ? Math.max(0, Math.min(asked, QUEUE_RUN_BUDGET_MS))
      : QUEUE_RUN_BUDGET_MS;
  // The primary asks for one run of a queue at a time. Were it to ask again, the run that is going looks again,
  // and the primary is told that there is one.
  const result = await fly(env, queue, { key: LOCAL, slots, connections }, body?.whole === true, budgetMs);
  return Response.json(result ?? ({ processed: 0, more: false, busy: true } satisfies RunnerResult));
};

/**
Handles a wake-up: starts the queue's runs that are not going and resolves when the ones it started have ended.
*/
export const runWokenQueue = async (env: WorkerBindings, queue: QueueName): Promise<void> => {
  const runners = runnersOf(env, queue);
  const outcomes = await Promise.allSettled(
    runners.map(async (runner) => {
      const result = await fly(env, queue, runner, runners.length === 1, QUEUE_RUN_BUDGET_MS, !runner.remote);
      if (result?.more) {
        // The run gave up its place after its time budget; the next one carries on. It is woken as soon as this
        // run ends, whatever the queue's other runs are doing.
        await wake(env, queue);
      }
    }),
  );
  const failure = outcomes.find((outcome) => outcome.status === 'rejected');
  if (failure) {
    throw failure.reason;
  }
};

/**
Tells a queue that it has work. A queue whose runs this process knows to be going only has them told, which costs
next to nothing: the primary knows all of a queue's runs, and a replica knows its own run when that has all of the queue's
slots. Otherwise the wake-up travels as a queue message, which also carries a delay.
*/
export const wakeQueue = async (env: WorkerBindings, queue: QueueName, delaySeconds = 0): Promise<void> => {
  if (delaySeconds === 0) {
    const runners = runnersOf(env, queue);
    const mine = runners.map((runner) => flightOf(queue, runner));
    // A replica plans as if it were alone, so the one flight it finds is that of the run it was asked for.
    const covered = mine.every((flight) => isFlying(flight)) && (runners.some(({ remote }) => remote) || mine[0].whole);
    if (covered) {
      await Promise.all(runners.map((runner) => announce(queue, runner)));
      return;
    }
  }
  await new CloudflareQueueRepository(workerQueueBindings(env)).wake(queue, delaySeconds);
};
