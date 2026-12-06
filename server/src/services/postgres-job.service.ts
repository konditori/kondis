import { Effect, Exit, Fiber, Option, Schema } from 'effect';
import {
  JOB_DELIVERY_MESSAGE_VERSION,
  type JobDeliveryEnvelope,
  type QueueRepository,
} from 'src/contracts/queue.repository';
import type { RealtimeRepository } from 'src/contracts/realtime.repository';
import { fromPromise, squashCause } from 'src/effect';
import { JobName, QueueName } from 'src/enum';
import type { JobExecutor } from 'src/jobs/job-handler';
import {
  CRON_JOBS,
  JOB_CONCURRENCY,
  JOB_EXPIRE_SECONDS,
  getJobFailureTransition,
  type CloudJobConsumer,
} from 'src/jobs/job-semantics';
import type { ClaimedJob, DispatchClaim, PostgresJobRepository } from 'src/repositories/postgres-job.repository';
import type { TakeoutRepository } from 'src/repositories/takeout.repository';
import type { JobItem } from 'src/types/jobs';
import { asErrorMessage } from 'src/utils/misc';

const MAX_DISPATCH_BATCH_SIZE = 100;
const MAX_DISPATCH_BATCHES_PER_INVOCATION = 10;
const PUBLISHED_MESSAGE_TIMEOUT_SECONDS = 5 * 60;
const UUID_PATTERN = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const storedError = (error: unknown): string => asErrorMessage(error).slice(0, 4096);

export type JobDeliveryOutcome = { action: 'acknowledge' | 'retry'; changed: boolean };
export type PostgresJobServiceOptions = {
  publisher?: QueueRepository;
  realtime?: RealtimeRepository;
  takeout?: Pick<TakeoutRepository, 'failJobItem'>;
  hasHandler: (name: JobName) => boolean;
  consumers?: readonly CloudJobConsumer[];
  concurrency?: Partial<Record<QueueName, number>>;
  leaseHeartbeatMs?: number;
  pollIntervalMs?: number;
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

  constructor(
    private readonly jobs: PostgresJobRepository,
    private readonly execute: JobExecutor,
    private readonly options: PostgresJobServiceOptions,
  ) {}

  dispatchUnpublishedJobs(limit = MAX_DISPATCH_BATCH_SIZE): Effect.Effect<number, Error> {
    return Effect.gen(this, function* () {
      const publisher = this.options.publisher;
      if (!publisher) {
        return yield* Effect.fail(new Error('A queue repository is required to dispatch jobs'));
      }
      const requestedLimit = Number.isFinite(limit) ? Math.trunc(limit) : MAX_DISPATCH_BATCH_SIZE;
      const claims = yield* fromPromise(() =>
        this.jobs.claimForDispatch(Math.max(1, Math.min(requestedLimit, MAX_DISPATCH_BATCH_SIZE))),
      );
      const byQueue = new Map<QueueName, DispatchClaim[]>();
      for (const job of claims) {
        const jobs = byQueue.get(job.queue) ?? [];
        jobs.push(job);
        byQueue.set(job.queue, jobs);
      }
      let dispatched = 0;
      for (const [queue, jobs] of byQueue) {
        const messages = jobs.map(({ id }): JobDeliveryEnvelope => ({
          jobId: id,
          queue,
          version: JOB_DELIVERY_MESSAGE_VERSION,
        }));
        yield* fromPromise(() => publisher.publishBatch(queue, messages)).pipe(
          Effect.catchAll((error) =>
            fromPromise(() => this.jobs.releaseDispatchClaims(jobs)).pipe(Effect.zipRight(Effect.fail(error))),
          ),
        );
        dispatched += jobs.length;
      }
      return dispatched;
    });
  }

  drainUnpublishedJobs(): Effect.Effect<number, Error> {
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

  reclaimStaleJobs(): Effect.Effect<number, Error> {
    return Effect.gen(this, function* () {
      const rows = yield* fromPromise(() => this.jobs.reclaimStaleJobs());
      for (const row of rows) {
        if (row.exhausted) {
          yield* this.failImportItem(row.payload, 'Job lease expired; retry limit exhausted');
        }
      }
      return rows.length;
    });
  }

  runScheduledCron(cron: string): Effect.Effect<boolean, Error> {
    return Effect.gen(this, function* () {
      if (cron === '* * * * *') {
        const reclaimed = yield* this.reclaimStaleJobs();
        yield* fromPromise(() => this.jobs.recoverOrphanedPublishedJobs(PUBLISHED_MESSAGE_TIMEOUT_SECONDS));
        yield* fromPromise(() => this.jobs.purgeExpiredJobs());
        yield* this.drainUnpublishedJobs();
        if (reclaimed > 0) {
          yield* this.notifyJobUpdates();
        }
        return true;
      }
      const schedule = CRON_JOBS.find((candidate) => candidate.cron === cron);
      if (!schedule) {
        return false;
      }
      yield* fromPromise(() => this.jobs.queue(schedule.item));
      return true;
    });
  }

  handleDelivery(payload: unknown, expectedQueue: QueueName): Effect.Effect<JobDeliveryOutcome, Error> {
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
      const job = yield* fromPromise(() => this.jobs.claimDeliveredJob(body.jobId, expectedQueue));
      if (!job) {
        // Duplicate/early deliveries may be acknowledged after releasing a pending publication.
        yield* fromPromise(() => this.jobs.releaseUnclaimedDelivery(body.jobId, expectedQueue));
        return { action: 'acknowledge', changed: false };
      }
      if (!this.options.hasHandler(job.name as JobName)) {
        const message = `No Worker handler registered for job ${job.name}`;
        yield* fromPromise(() => this.jobs.failPermanently(job, message));
        yield* this.failImportItem(job.payload, message);
        return { action: 'acknowledge', changed: true };
      }
      yield* this.process(job, 'delivery');
      // Retry state is persisted before ack; Queue transport retries must not race job retries.
      return { action: 'acknowledge', changed: true };
    });
  }

  handleDeadLetter(payload: unknown, expectedQueue: QueueName): Effect.Effect<JobDeliveryOutcome, Error> {
    return Effect.gen(this, function* () {
      const body = Option.getOrUndefined(parseMessage(payload));
      if (!body || body.queue !== expectedQueue) {
        console.error('Discarding a malformed or misrouted dead-letter message');
        return { action: 'acknowledge', changed: false };
      }
      const rows = yield* fromPromise(() => this.jobs.markDead(body.jobId, expectedQueue));
      for (const row of rows) {
        yield* this.failImportItem(row.payload, 'Queue delivery exhausted');
      }
      return { action: 'acknowledge', changed: true };
    });
  }

  notifyJobUpdates(): Effect.Effect<void, Error> {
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

  drain(...queues: QueueName[]): Effect.Effect<number, Error> {
    return Effect.gen(this, function* () {
      if (this.running || this.consumers.length > 0) {
        return yield* Effect.fail(new Error('Cannot synchronously drain polling jobs while workers are running'));
      }
      const names = queues.length > 0 ? queues : Object.values(QueueName);
      let processed = 0;
      for (;;) {
        let found = false;
        for (const queue of names) {
          const job = yield* fromPromise(() => this.jobs.claimNextJob(queue, this.options.consumers));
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
      const job = yield* fromPromise(() => this.jobs.claimNextJob(queue, this.options.consumers));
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

  private process(job: ClaimedJob, source: 'delivery' | 'polling'): Effect.Effect<void, Error> {
    const work = Effect.gen(this, function* () {
      const delivery = source === 'delivery';
      const result = yield* Effect.exit(
        Effect.suspend(() => this.execute(job.payload as JobItem, { notify: !delivery && this.notifyPolling })),
      );
      if (Exit.isFailure(result)) {
        const transition = getJobFailureTransition(job.retry_count, job.retry_limit);
        const error = storedError(squashCause(result.cause));
        const updated = yield* fromPromise(() => this.jobs.recordFailure(job, transition, error, delivery));
        if (updated && delivery && transition.exhausted) {
          yield* this.failImportItem(job.payload, error);
        }
        if (!updated) {
          this.options.logger?.warn(`Job ${job.id} failed after losing its lease; failure was ignored`);
        }
        return;
      }
      const status = result.value;
      const updated = yield* fromPromise(() => this.jobs.complete(job, status));
      if (updated) {
        this.options.logger?.log(`Completed ${job.name} (${job.id}) with status ${status}`);
      } else {
        this.options.logger?.warn(`Job ${job.id} completed after losing its lease; result was ignored`);
      }
    });
    if (source === 'delivery') {
      return work;
    }
    return Effect.scoped(
      Effect.acquireRelease(
        Effect.sync(() => this.startLeaseHeartbeat(job)),
        (stop) => Effect.sync(stop),
      ).pipe(Effect.zipRight(work)),
    );
  }

  private startLeaseHeartbeat(job: ClaimedJob): () => void {
    const interval = this.options.leaseHeartbeatMs ?? Math.max(1000, (JOB_EXPIRE_SECONDS * 1000) / 3);
    let updating = false;
    const timer = setInterval(() => {
      if (updating) {
        return;
      }
      updating = true;
      void this.jobs
        .renewLease(job)
        .catch((error: unknown) =>
          this.options.logger?.warn(`Could not renew lease for polling job ${job.id}: ${asErrorMessage(error)}`),
        )
        .finally(() => {
          updating = false;
        });
    }, interval);
    // Node timers expose unref; Worker timers are numbers.
    (timer as unknown as { unref?: () => void }).unref?.();
    return () => clearInterval(timer);
  }

  private failImportItem(payload: { data?: object }, message: string): Effect.Effect<void, Error> {
    return Effect.gen(this, function* () {
      const data = payload.data as { takeoutImportId?: unknown; takeoutItemKey?: unknown } | undefined;
      const { takeoutImportId, takeoutItemKey } = data ?? {};
      if (typeof takeoutImportId === 'string' && typeof takeoutItemKey === 'string') {
        yield* fromPromise(async () => this.options.takeout?.failJobItem(takeoutImportId, takeoutItemKey, message));
      }
    });
  }
}
