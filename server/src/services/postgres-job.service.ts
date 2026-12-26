import { Deferred, Effect, Exit, Fiber, Option, Schema } from 'effect';
import {
  JOB_DELIVERY_MESSAGE_VERSION,
  type JobDeliveryEnvelope,
  type QueueRepository,
} from 'src/contracts/queue.repository';
import type { RealtimeRepository } from 'src/contracts/realtime.repository';
import { effectRepository, fromPromise, squashCause, type EffectRepository } from 'src/effect';
import { JobName, QueueName } from 'src/enum';
import type { AppError } from 'src/errors';
import type { JobExecutor } from 'src/jobs/job-handler';
import {
  CRON_JOBS,
  JOB_CONCURRENCY,
  JOB_EXPIRE_SECONDS,
  getJobFailureTransition,
  type CloudJobConsumer,
} from 'src/jobs/job-semantics';
import type { QueueWaker } from 'src/jobs/queue-waker';
import type {
  ClaimedJob,
  DispatchClaim,
  PostgresJobRepository,
  ReclaimedJob,
} from 'src/repositories/postgres-job.repository';
import type { TakeoutRepository } from 'src/repositories/takeout.repository';
import type { UploadRepository } from 'src/repositories/upload.repository';
import type { JobItem } from 'src/types/jobs';
import { asErrorMessage } from 'src/utils/misc';

const MAX_DISPATCH_BATCH_SIZE = 100;
const MAX_DISPATCH_BATCHES_PER_INVOCATION = 10;
const PUBLISHED_MESSAGE_TIMEOUT_SECONDS = 5 * 60;
const UUID_PATTERN = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const storedError = (error: unknown): string => asErrorMessage(error).slice(0, 4096);

// A queue run takes jobs for this long, then lets the ones it has finish and hands over to a new run. The queue
// that delivers the wake-up gives a delivery ten minutes, and a run must be over before that: its last job may be
// a pass of a data export, which takes up to five.
export const QUEUE_RUN_BUDGET_MS = 3 * 60 * 1000;
// A run with nothing to do stays for this long, so a queue fed one job at a time keeps its connections.
const QUEUE_RUN_LINGER_MS = 400;
// How soon an idle run looks again; the wait doubles with every miss.
const QUEUE_RUN_POLL_MS = { first: 50, longest: 1000 } as const;
// A running job's lease, renewed every quarter of it. If the server dies the job is retried after this long. A server
// that is alive but busy, such as with parsing a very large file on a slow computer, must still renew it in time.
const QUEUE_RUN_LEASE_SECONDS = 120;
// Clients reload their job lists on this event, so a busy server sends it at most this often.
const JOB_UPDATE_INTERVAL_MS = 1000;
const LOST_PARSE_ERROR =
  "Kondis could not finish reading this file after several tries. It may be too large for the server's memory.";
const LOST_UPLOAD_ERROR = 'Kondis could not finish adding this file after several tries. Try to add it again.';
const jobUpdates = { lastSentAt: 0 };

export type JobDeliveryOutcome = { action: 'acknowledge' | 'retry'; changed: boolean };
export type QueueRunOptions = {
  /**
  How many jobs run at once. Defaults to the queue's concurrency.
  */
  slots?: number;
  budgetMs?: number;
  lingerMs?: number;
  /**
  Asked when the run has nothing left to do; true means work was announced and it should look again.
  */
  shouldContinue?: () => boolean;
  /**
  Resolves the next time work is announced, which ends the wait of a run with a slot to spare. Without it, or when
  an announcement is lost, the run finds the work when it looks again.
  */
  nextAnnouncement?: () => Promise<void>;
  /**
  Called once if the run's time is spent while it still has jobs running. It takes no more jobs from then on, so
  whoever started it can start its successor without waiting for those jobs to end.
  */
  onBudgetSpent?: () => void;
};
export type QueueRunResult = {
  processed: number;
  /**
  The run stopped while the queue may still hold ready jobs, so another run has to follow.
  */
  more: boolean;
};
export type PostgresJobServiceOptions = {
  publisher?: QueueRepository;
  realtime?: RealtimeRepository;
  takeout?: Pick<TakeoutRepository, 'failJobItem'>;
  uploads?: Pick<UploadRepository, 'failPending' | 'failRequest'>;
  hasHandler: (name: JobName) => boolean;
  consumers?: readonly CloudJobConsumer[];
  concurrency?: Partial<Record<QueueName, number>>;
  leaseHeartbeatMs?: number;
  pollIntervalMs?: number;
  /**
  Wakes the consumers of the queues that jobs were added to. Only the self-hosted server has one.
  */
  waker?: QueueWaker;
  logger?: Pick<Console, 'log' | 'error' | 'warn'>;
};

const parseMessage = Schema.decodeUnknownOption(
  Schema.Struct({
    version: Schema.Literal(JOB_DELIVERY_MESSAGE_VERSION),
    jobId: Schema.String.pipe(Schema.pattern(UUID_PATTERN)),
    queue: Schema.Enums(QueueName),
  }),
);
/**
 * Coordinates the custom job backend for Queue delivery and Node polling.
 */
export class PostgresJobService {
  private running = false;
  private notifyPolling = false;
  private consumers: Fiber.RuntimeFiber<void, never>[] = [];

  private readonly jobs: EffectRepository<PostgresJobRepository>;

  constructor(
    jobs: PostgresJobRepository,
    private readonly execute: JobExecutor,
    private readonly options: PostgresJobServiceOptions,
  ) {
    this.jobs = effectRepository(jobs);
  }

  dispatchUnpublishedJobs(limit = MAX_DISPATCH_BATCH_SIZE): Effect.Effect<number, AppError> {
    return Effect.gen(this, function* () {
      const publisher = this.options.publisher;
      if (!publisher) {
        return yield* Effect.die(new Error('A queue repository is required to dispatch jobs'));
      }
      const requestedLimit = Number.isFinite(limit) ? Math.trunc(limit) : MAX_DISPATCH_BATCH_SIZE;
      const claims = yield* this.jobs.claimForDispatch(Math.max(1, Math.min(requestedLimit, MAX_DISPATCH_BATCH_SIZE)));
      const byQueue = new Map<QueueName, DispatchClaim[]>();
      for (const job of claims) {
        const jobs = byQueue.get(job.queue) ?? [];
        jobs.push(job);
        byQueue.set(job.queue, jobs);
      }
      let dispatched = 0;
      let failure: AppError | undefined;
      for (const [queue, jobs] of byQueue) {
        const messages = jobs.map(({ id }): JobDeliveryEnvelope => ({
          jobId: id,
          queue,
          version: JOB_DELIVERY_MESSAGE_VERSION,
        }));
        const published = yield* fromPromise(() => publisher.publishBatch(queue, messages)).pipe(
          Effect.tapError(() => this.jobs.releaseDispatchClaims(jobs)),
          Effect.either,
        );
        if (published._tag === 'Left') {
          // The jobs of the other queues are claimed too, and would wait for the recovery of lost messages.
          failure ??= published.left;
        } else {
          dispatched += jobs.length;
        }
      }
      return failure ? yield* Effect.fail(failure) : dispatched;
    });
  }

  drainUnpublishedJobs(): Effect.Effect<number, AppError> {
    return Effect.gen(this, function* () {
      let total = 0;
      for (let batch = 0; batch < MAX_DISPATCH_BATCHES_PER_INVOCATION; batch += 1) {
        const dispatched = yield* this.dispatchUnpublishedJobs();
        total += dispatched;
        if (dispatched < MAX_DISPATCH_BATCH_SIZE) {
          break;
        }
      }
      return total;
    });
  }

  reclaimStaleJobs(): Effect.Effect<number, AppError> {
    return Effect.gen(this, function* () {
      const rows = yield* this.jobs.reclaimStaleJobs();
      for (const row of rows) {
        if (row.exhausted) {
          yield* this.failLost(row.payload);
        } else {
          this.options.waker?.note(row.queue, row.retry_delay_seconds);
        }
      }
      return rows.length;
    });
  }

  runScheduledCron(cron: string): Effect.Effect<boolean, AppError> {
    return Effect.gen(this, function* () {
      const waker = this.options.waker;
      if (cron === '* * * * *') {
        const reclaimed = yield* this.reclaimStaleJobs();
        yield* this.jobs.purgeExpiredJobs();
        if (waker) {
          // Wakes are hints that can be lost, so every minute each queue with work to do is woken again.
          for (const queue of yield* this.jobs.readyQueues()) {
            waker.note(queue);
          }
          yield* this.flushWakes();
        } else {
          yield* this.jobs.recoverOrphanedPublishedJobs(PUBLISHED_MESSAGE_TIMEOUT_SECONDS);
          yield* this.drainUnpublishedJobs();
        }
        if (reclaimed > 0) {
          yield* this.notifyJobUpdates();
        }
        return true;
      }
      const schedule = CRON_JOBS.find((candidate) => candidate.cron === cron);
      if (!schedule) {
        return false;
      }
      yield* this.jobs.queue(schedule.item);
      yield* this.flushWakes();
      return true;
    });
  }

  /**
  Wakes the queues that were given jobs since the last flush. `settled` is false while a job that may have queued
  them is still running.
  */
  flushWakes(settled = true): Effect.Effect<void> {
    const waker = this.options.waker;
    return waker ? Effect.promise(() => waker.flush({ settled })) : Effect.void;
  }

  /**
  Runs a queue's ready jobs, `slots` at a time, until none is left or the time budget is spent. This is how the
  self-hosted server works through its queues: a wake-up starts a run, and the run takes its jobs from the database.
  */
  runQueue(queue: QueueName, options: QueueRunOptions = {}): Effect.Effect<QueueRunResult, AppError> {
    return Effect.gen(this, function* () {
      const slots = Math.max(1, Math.trunc(options.slots ?? this.queueConcurrency(queue)));
      const lingerMs = options.lingerMs ?? QUEUE_RUN_LINGER_MS;
      const deadline = Date.now() + (options.budgetMs ?? QUEUE_RUN_BUDGET_MS);
      let finished = yield* Deferred.make<void>();
      let active = 0;
      let processed = 0;
      let lastBusyAt = Date.now();
      let wait: number = QUEUE_RUN_POLL_MS.first;
      let updatePending = false;
      let budgetSpent = false;

      const notify = (force: boolean) =>
        Effect.suspend(() => {
          const now = Date.now();
          if (!updatePending || (!force && now - jobUpdates.lastSentAt < JOB_UPDATE_INTERVAL_MS)) {
            return Effect.void;
          }
          updatePending = false;
          jobUpdates.lastSentAt = now;
          // A missed update only leaves a job list stale until the next one.
          return Effect.ignore(this.notifyJobUpdates());
        });

      const run = (job: ClaimedJob) =>
        // A failure here is one of the bookkeeping statements: the job keeps its lease and is retried when it expires.
        Effect.catchAllCause(this.runClaimed(job), (cause) =>
          Effect.sync(() =>
            this.options.logger?.error(`Could not finish job ${job.id}: ${asErrorMessage(squashCause(cause))}`),
          ),
        ).pipe(
          Effect.ensuring(
            Effect.suspend(() => {
              active -= 1;
              processed += 1;
              updatePending = true;
              // The jobs this one queued are committed now; those of the jobs still running may not be.
              return Effect.zipRight(this.flushWakes(active === 0), Deferred.succeed(finished, undefined));
            }),
          ),
        );

      const claim = (limit: number) =>
        this.jobs.claimNextJobs(queue, limit, this.options.consumers, QUEUE_RUN_LEASE_SECONDS).pipe(
          Effect.catchAll((error) => {
            if (active === 0) {
              return Effect.fail(error);
            }
            // Failing the run would interrupt the jobs it has running, so they finish while it keeps trying.
            this.options.logger?.warn(`Could not take jobs from ${queue}: ${asErrorMessage(error.cause)}`);
            return Effect.succeed<ClaimedJob[]>([]);
          }),
        );

      const loop = Effect.gen(this, function* () {
        for (;;) {
          // Asked for before looking, so that work announced while the run looks is not waited for.
          const announced = options.nextAnnouncement?.();
          const expired = Date.now() >= deadline;
          const free = expired ? 0 : slots - active;
          const claimed = free > 0 ? yield* claim(free) : [];
          for (const job of claimed) {
            active += 1;
            yield* Effect.forkScoped(run(job));
          }
          if (claimed.length > 0) {
            updatePending = true;
            wait = QUEUE_RUN_POLL_MS.first;
          }
          if (active > 0) {
            lastBusyAt = Date.now();
            if (expired && !budgetSpent) {
              budgetSpent = true;
              options.onBudgetSpent?.();
            }
          } else if (expired) {
            return { processed, more: true };
          } else if (options.shouldContinue?.()) {
            // Work was announced while this run looked, possibly after its last look began.
            lastBusyAt = Date.now();
            wait = QUEUE_RUN_POLL_MS.first;
            continue;
          } else if (Date.now() - lastBusyAt >= lingerMs) {
            return { processed, more: false };
          }
          yield* notify(false);
          // Wakes the queues that running jobs have fed so far, so a long job's work starts before the job ends.
          yield* this.flushWakes(active === 0);
          // With every slot taken there is nothing to look for until a job ends.
          const full = active >= slots || expired;
          let rung = false;
          const pause = Effect.sleep(full ? QUEUE_RUN_POLL_MS.longest : wait);
          const events = [
            ...(active > 0 ? [Deferred.await(finished)] : []),
            ...(announced && !full
              ? [
                  Effect.map(
                    Effect.promise(() => announced),
                    () => {
                      rung = true;
                    },
                  ),
                ]
              : []),
          ];
          yield* Effect.raceAll([pause, ...events]);
          if (yield* Deferred.isDone(finished)) {
            finished = yield* Deferred.make<void>();
            lastBusyAt = Date.now();
            wait = QUEUE_RUN_POLL_MS.first;
          } else if (rung) {
            wait = QUEUE_RUN_POLL_MS.first;
          } else if (!full) {
            wait = Math.min(wait * 2, QUEUE_RUN_POLL_MS.longest);
          }
        }
      });
      const result = yield* Effect.scoped(loop);
      yield* this.flushWakes();
      yield* notify(true);
      return result;
    });
  }

  handleDelivery(payload: unknown, expectedQueue: QueueName): Effect.Effect<JobDeliveryOutcome, AppError> {
    return Effect.gen(this, function* () {
      const body = Option.getOrUndefined(parseMessage(payload));
      if (!body) {
        console.error('Discarding a malformed job delivery');
        return { action: 'acknowledge', changed: false };
      }
      if (body.queue !== expectedQueue) {
        console.error(`Queue message for ${body.queue} was delivered to ${expectedQueue}`);
        return { action: 'retry', changed: false };
      }
      const job = yield* this.jobs.claimDeliveredJob(body.jobId, expectedQueue);
      if (!job) {
        // Duplicate/early deliveries may be acknowledged after releasing a pending publication.
        yield* this.jobs.releaseUnclaimedDelivery(body.jobId, expectedQueue);
        return { action: 'acknowledge', changed: false };
      }
      if (!this.options.hasHandler(job.name as JobName)) {
        const message = `No Worker handler registered for job ${job.name}`;
        yield* this.jobs.failPermanently(job, message);
        yield* this.failImportItem(job.payload, message);
        return { action: 'acknowledge', changed: true };
      }
      yield* this.process(job, 'delivery');
      // Retry state is persisted before ack; Queue transport retries must not race job retries.
      return { action: 'acknowledge', changed: true };
    });
  }

  handleDeadLetter(payload: unknown, expectedQueue: QueueName): Effect.Effect<JobDeliveryOutcome, AppError> {
    return Effect.gen(this, function* () {
      const body = Option.getOrUndefined(parseMessage(payload));
      if (!body || body.queue !== expectedQueue) {
        console.error('Discarding a malformed or misrouted dead-letter message');
        return { action: 'acknowledge', changed: false };
      }
      const rows = yield* this.jobs.markDead(body.jobId, expectedQueue);
      for (const row of rows) {
        yield* this.failImportItem(row.payload, 'Queue delivery exhausted');
      }
      return { action: 'acknowledge', changed: true };
    });
  }

  notifyJobUpdates(): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      yield* fromPromise(async () => this.options.realtime?.emit('JobUpdated'));
    });
  }

  start(): Effect.Effect<void> {
    return Effect.uninterruptible(
      Effect.gen(this, function* () {
        if (this.running || this.consumers.length > 0) {
          return;
        }
        this.running = true;
        this.notifyPolling = true;
        for (const queue of Object.values(QueueName)) {
          for (let i = 0; i < this.queueConcurrency(queue); i++) {
            this.consumers.push(yield* Effect.forkDaemon(this.consume(queue)));
          }
        }
      }),
    );
  }

  stop(): Effect.Effect<void> {
    return Effect.uninterruptible(
      Effect.gen(this, function* () {
        this.running = false;
        const consumers = this.consumers;
        // Let claimed jobs finish and persist their result before closing the database.
        yield* Effect.forEach(consumers, Fiber.join, { concurrency: 'unbounded', discard: true });
        if (this.consumers === consumers) {
          this.consumers = [];
        }
      }),
    );
  }

  drain(...queues: QueueName[]): Effect.Effect<number, AppError> {
    return Effect.gen(this, function* () {
      if (this.running || this.consumers.length > 0) {
        return yield* Effect.die(new Error('Cannot synchronously drain polling jobs while workers are running'));
      }
      const names = queues.length > 0 ? queues : Object.values(QueueName);
      let processed = 0;
      for (;;) {
        let found = false;
        for (const queue of names) {
          const job = yield* this.jobs.claimNextJob(queue, this.options.consumers);
          if (!job) {
            continue;
          }
          found = true;
          processed += 1;
          this.options.logger?.log(`Claimed ${job.name} (${job.id}) from ${queue}`);
          yield* this.process(job, 'polling');
        }
        if (!found) {
          return processed;
        }
      }
    });
  }

  private queueConcurrency(queue: QueueName): number {
    return Math.max(1, Math.trunc(this.options.concurrency?.[queue] ?? JOB_CONCURRENCY[queue]));
  }

  private consume(queue: QueueName): Effect.Effect<void> {
    const interval = this.options.pollIntervalMs ?? 1000;
    const poll = Effect.gen(this, function* () {
      const job = yield* this.jobs.claimNextJob(queue, this.options.consumers);
      if (!job) {
        yield* Effect.sleep(interval);
        return;
      }
      this.options.logger?.log(`Claimed ${job.name} (${job.id}) from ${queue}`);
      yield* this.process(job, 'polling');
    });
    return Effect.gen(this, function* () {
      while (this.running) {
        yield* Effect.catchAllCause(poll, (cause) =>
          Effect.gen(this, function* () {
            this.options.logger?.error(
              `Polling job consumer failed for ${queue}: ${asErrorMessage(squashCause(cause))}`,
            );
            yield* Effect.sleep(interval);
          }),
        );
      }
    });
  }

  /**
  Runs a job taken by a queue run, keeping its lease alive, and records how it ended.
  */
  private runClaimed(job: ClaimedJob): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      if (!this.options.hasHandler(job.name as JobName)) {
        const message = `No Worker handler registered for job ${job.name}`;
        yield* this.jobs.failPermanently(job, message);
        yield* this.failImportItem(job.payload, message);
        return;
      }
      yield* this.process(job, 'run');
    });
  }

  private process(job: ClaimedJob, source: 'delivery' | 'polling' | 'run'): Effect.Effect<void, AppError> {
    const work = Effect.gen(this, function* () {
      const delivery = source === 'delivery';
      const result = yield* Effect.exit(
        Effect.suspend(() =>
          this.execute(job.payload as JobItem, { notify: source === 'polling' && this.notifyPolling }),
        ),
      );
      if (Exit.isFailure(result)) {
        const transition = getJobFailureTransition(job.retry_count, job.retry_limit);
        const error = storedError(squashCause(result.cause));
        const updated = yield* this.jobs.recordFailure(job, transition, error, delivery);
        if (updated && source !== 'polling' && transition.exhausted) {
          yield* this.failImportItem(job.payload, error);
        }
        if (updated && !transition.exhausted) {
          // The retry is not picked up by anything unless its queue is woken when it falls due.
          this.options.waker?.note(job.queue, transition.delaySeconds);
        }
        if (!updated) {
          this.options.logger?.warn(`Job ${job.id} failed after losing its lease; failure was ignored`);
        }
        return;
      }
      const status = result.value;
      const updated = yield* this.jobs.complete(job, status);
      if (updated) {
        this.options.logger?.log(`Completed ${job.name} (${job.id}) with status ${status}`);
      } else {
        this.options.logger?.warn(`Job ${job.id} completed after losing its lease; result was ignored`);
      }
    });
    if (source === 'delivery') {
      return work;
    }
    const leaseSeconds = source === 'run' ? QUEUE_RUN_LEASE_SECONDS : JOB_EXPIRE_SECONDS;
    return Effect.scoped(
      Effect.zipRight(Effect.forkScoped(Effect.interruptible(this.leaseHeartbeat(job, leaseSeconds))), work),
    );
  }

  /**
  Keep a running job's lease alive; one renewal at a time, failures are logged and retried.
  */
  private leaseHeartbeat(job: ClaimedJob, leaseSeconds: number): Effect.Effect<never> {
    const interval =
      this.options.leaseHeartbeatMs ??
      Math.max(1000, (leaseSeconds * 1000) / (leaseSeconds === JOB_EXPIRE_SECONDS ? 3 : 4));
    return this.jobs.renewLease(job, leaseSeconds).pipe(
      Effect.catchAll((error) =>
        Effect.sync(() =>
          this.options.logger?.warn(`Could not renew lease for polling job ${job.id}: ${asErrorMessage(error.cause)}`),
        ),
      ),
      Effect.delay(interval),
      Effect.forever,
    );
  }

  /**
  Says that a job was given up whose server died. A job that fails by itself does this in its handler, which a
  killed server never gets to.
  */
  private failLost(payload: ReclaimedJob['payload']): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      const { id, uploadRequestId } = (payload.data ?? {}) as { id?: unknown; uploadRequestId?: unknown };
      let message = 'Job lease expired; retry limit exhausted';
      if (payload.name === JobName.ActivityParse && typeof id === 'string') {
        message = LOST_PARSE_ERROR;
        yield* fromPromise(async () => this.options.uploads?.failPending(id, message));
      } else if (payload.name === JobName.ActivityUpload && typeof uploadRequestId === 'string') {
        message = LOST_UPLOAD_ERROR;
        yield* fromPromise(async () => this.options.uploads?.failRequest(uploadRequestId, message));
      }
      yield* this.failImportItem(payload, message);
    });
  }

  private failImportItem(payload: { data?: object }, message: string): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      const data = payload.data as { takeoutImportId?: unknown; takeoutItemKey?: unknown } | undefined;
      const { takeoutImportId, takeoutItemKey } = data ?? {};
      if (typeof takeoutImportId === 'string' && typeof takeoutItemKey === 'string') {
        yield* fromPromise(async () => this.options.takeout?.failJobItem(takeoutImportId, takeoutItemKey, message));
      }
    });
  }
}
