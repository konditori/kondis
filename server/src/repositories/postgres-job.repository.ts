import { sql } from 'kysely';

import { JobRepository, type QueueJobOptions, type TakeQueuedOptions } from 'src/contracts/job.repository';
import { JobName, JobStatus, QueueName } from 'src/enum';
import { UnsupportedOperationError } from 'src/errors';
import {
  CLOUD_JOB_CONSUMER,
  JOB_EXPIRE_SECONDS,
  JOB_LOST_PARSE_LIMIT,
  JOB_LOST_PARSE_SPACING_SECONDS,
  JOB_QUEUE,
  JOB_RETENTION_SECONDS,
  JOB_RETRY_DELAY_SECONDS,
  JOB_RETRY_LIMIT,
  getJobOptions,
  type CloudJobConsumer,
  type JobFailureTransition,
} from 'src/jobs/job-semantics';
import type { KondisDatabase, KondisExecutor } from 'src/types';
import type { JobCounts, JobHistoryEntry, JobHistoryStatus, JobItem, JobOf } from 'src/types/jobs';

type CloudJobRow = {
  id: string;
  queue: string;
  name: string;
  payload: { name: JobName; data?: object };
  state: string;
  retry_count: number;
  created_on: Date;
  started_on: Date | null;
  completed_on: Date | null;
  output: unknown;
};

type CloudJobCountsRow = Omit<JobCounts, 'ready'> & { queue: QueueName };

export type ClaimedJob = {
  id: string;
  queue: QueueName;
  name: string;
  payload: { name: JobItem['name']; data?: object };
  state: string;
  retry_count: number;
  retry_limit: number;
  consumer: CloudJobConsumer;
  lease_id: string;
};
export type DispatchClaim = { id: string; queue: QueueName; dispatch_token: string };
export type ReclaimedJob = {
  id: string;
  queue: QueueName;
  payload: { name?: JobName; data?: object };
  exhausted: boolean;
  retry_delay_seconds: number;
};

/**
 * Owns the custom job table used by both cloud Workers and Node processors.
 */
export class PostgresJobRepository extends JobRepository {
  /**
  Called for each job put on a queue, with the delay before it may start. The self-hosted server wakes that queue's
  consumer from this.
  */
  onQueued?: (queue: QueueName, delaySeconds: number) => void;

  constructor(
    private readonly db: KondisDatabase,
    private readonly selfHosted = false,
  ) {
    super();
  }

  async queue(item: JobItem, options: QueueJobOptions = {}): Promise<void> {
    await this.queueAll([item], options);
  }

  async queueAll(items: JobItem[], options: QueueJobOptions = {}): Promise<void> {
    await this.insert(items, options.transaction ?? this.db, options.delaySeconds);
  }

  async insert(items: readonly JobItem[], executor: KondisExecutor = this.db, delaySeconds = 0): Promise<void> {
    if (items.length === 0) {
      return;
    }
    const startAfter = delaySeconds > 0 ? sql`now() + (${delaySeconds} * interval '1 second')` : sql`now()`;
    const values = items.map((item) => {
      const options = getJobOptions(item);
      const singletonKey =
        item.name === JobName.ActivityUpload ? `${item.name}:${item.data.storagePath}` : options.singletonKey;
      return sql`(
        ${JOB_QUEUE[item.name]}, ${item.name}, ${JSON.stringify({ name: item.name, data: item.data })}::jsonb,
        ${CLOUD_JOB_CONSUMER[item.name]}, 'created', ${options.priority ?? 0}, ${singletonKey ?? null},
        0, ${JOB_RETRY_LIMIT}, ${startAfter}, now()
      )`;
    });
    await sql`
      INSERT INTO background_job
        (queue, name, payload, consumer, state, priority, singleton_key, retry_count, retry_limit, start_after, created_on)
      VALUES ${sql.join(values)}
      ON CONFLICT DO NOTHING
    `.execute(executor);
    for (const item of items) {
      this.onQueued?.(JOB_QUEUE[item.name], delaySeconds);
    }
  }

  async claimForDispatch(limit: number): Promise<DispatchClaim[]> {
    const result = await sql<DispatchClaim>`
      WITH candidates AS (
        SELECT id FROM background_job AS candidate
        WHERE ${
          this.selfHosted
            ? sql`NOT EXISTS (SELECT 1 FROM background_queue_pause WHERE queue = candidate.queue)`
            : sql`candidate.consumer = 'worker'`
        }
          AND published_on IS NULL AND start_after <= now() AND state IN ('created', 'retry')
        ORDER BY priority DESC, created_on
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE background_job AS job
      SET published_on = now(), dispatch_token = gen_random_uuid()
      FROM candidates WHERE job.id = candidates.id
      RETURNING job.id::text, job.queue, job.dispatch_token::text
    `.execute(this.db);
    return result.rows;
  }

  async releaseDispatchClaims(jobs: readonly DispatchClaim[]): Promise<void> {
    await sql`
      UPDATE background_job SET published_on = NULL, dispatch_token = NULL
      WHERE id = ANY(${sql.val(jobs.map(({ id }) => id))}::uuid[])
        AND dispatch_token = ANY(${sql.val(jobs.map(({ dispatch_token }) => dispatch_token))}::uuid[])
        AND state IN ('created', 'retry')
    `.execute(this.db);
  }

  async claimDeliveredJob(jobId: string, queue: QueueName): Promise<ClaimedJob | undefined> {
    const result = await sql<ClaimedJob>`
      UPDATE background_job AS job
      SET state = 'active', started_on = now(), completed_on = NULL, delete_after = NULL,
          lease_id = gen_random_uuid(), lease_expires_at = now() + (${JOB_EXPIRE_SECONDS} * interval '1 second')
      WHERE job.id = ${jobId}::uuid AND job.queue = ${queue} AND ${
        this.selfHosted
          ? sql`NOT EXISTS (SELECT 1 FROM background_queue_pause WHERE queue = job.queue)`
          : sql`job.consumer = 'worker'`
      }
        AND job.state IN ('created', 'retry') AND job.start_after <= now()
      RETURNING id::text, queue, name, payload, state, retry_count, retry_limit, consumer, lease_id::text
    `.execute(this.db);
    return result.rows[0];
  }

  /**
  Takes the next ready job of a queue. The self-hosted server runs every job itself and leaves a paused queue
  alone; elsewhere a processor takes only the jobs of its own kind.
  */
  async claimNextJob(
    queue: QueueName,
    consumers: readonly CloudJobConsumer[] = ['node'],
    leaseSeconds = JOB_EXPIRE_SECONDS,
  ): Promise<ClaimedJob | undefined> {
    const [job] = await this.claimNextJobs(queue, 1, consumers, leaseSeconds);
    return job;
  }

  /**
  Takes up to `limit` ready jobs of a queue, the most urgent and then the oldest first.
  */
  async claimNextJobs(
    queue: QueueName,
    limit: number,
    consumers: readonly CloudJobConsumer[] = ['node'],
    leaseSeconds = JOB_EXPIRE_SECONDS,
  ): Promise<ClaimedJob[]> {
    const eligible = this.selfHosted
      ? sql`NOT EXISTS (SELECT 1 FROM background_queue_pause WHERE queue = ${queue})`
      : sql`job.consumer = ANY(${sql.val(consumers)}::text[])`;
    // One statement in its own implicit transaction. The order matches background_job_ready_idx, so this reads
    // the first ready rows instead of sorting the queue.
    const result = await sql<ClaimedJob & { priority: number; created_on: Date }>`
      WITH candidate AS (
        SELECT job.id FROM background_job AS job
        WHERE job.queue = ${queue} AND job.state IN ('created', 'retry') AND job.start_after <= now()
          AND ${eligible}
        ORDER BY job.priority DESC, job.created_on
        LIMIT ${limit} FOR UPDATE SKIP LOCKED
      )
      UPDATE background_job AS job
      SET state = 'active', started_on = now(), completed_on = NULL, delete_after = NULL,
          lease_id = gen_random_uuid(), lease_expires_at = now() + (${leaseSeconds} * interval '1 second')
      FROM candidate WHERE job.id = candidate.id
      RETURNING job.id::text, job.lease_id::text, job.name, job.queue, job.payload,
        job.retry_count, job.retry_limit, job.consumer, job.state, job.priority, job.created_on
    `.execute(this.db);
    // An UPDATE returns its rows in no particular order.
    return result.rows
      .toSorted((a, b) => b.priority - a.priority || a.created_on.getTime() - b.created_on.getTime())
      .map(({ priority: _priority, created_on: _createdOn, ...job }) => job);
  }

  /**
  The queues that have a job ready to start and are not paused.
  */
  async readyQueues(): Promise<QueueName[]> {
    const result = await sql<{ queue: QueueName }>`
      SELECT queue.name AS queue
      FROM unnest(${sql.val(Object.values(QueueName))}::text[]) AS queue(name)
      WHERE NOT EXISTS (SELECT 1 FROM background_queue_pause WHERE background_queue_pause.queue = queue.name)
        AND EXISTS (
          SELECT 1 FROM background_job AS job
          WHERE job.queue = queue.name AND job.state IN ('created', 'retry') AND job.start_after <= now()
        )
    `.execute(this.db);
    return result.rows.map(({ queue }) => queue);
  }

  async releaseUnclaimedDelivery(jobId: string, queue: QueueName): Promise<void> {
    await sql`
      UPDATE background_job SET published_on = NULL, dispatch_token = NULL
      WHERE id = ${jobId}::uuid AND queue = ${queue} AND (consumer = 'worker' OR ${this.selfHosted}) AND state IN ('created', 'retry')
    `.execute(this.db);
  }

  async complete(job: ClaimedJob, status: JobStatus): Promise<boolean> {
    const result = await sql<{ id: string }>`
      UPDATE background_job
      SET state = 'completed', completed_on = now(), output = ${JSON.stringify({ status })}::jsonb,
          delete_after = now() + (${JOB_RETENTION_SECONDS} * interval '1 second'),
          lease_id = NULL, lease_expires_at = NULL, dispatch_token = NULL
      WHERE id = ${job.id}::uuid AND state = 'active' AND lease_id = ${job.lease_id}::uuid
      RETURNING id::text
    `.execute(this.db);
    return result.rows.length === 1;
  }

  async recordFailure(
    job: ClaimedJob,
    transition: JobFailureTransition,
    message: string,
    releasePublication: boolean,
  ): Promise<boolean> {
    const result = await sql<{ id: string }>`
      UPDATE background_job
      SET state = ${transition.exhausted ? 'failed' : 'retry'}, retry_count = ${transition.retryCount},
          start_after = now() + (${transition.delaySeconds} * interval '1 second'),
          completed_on = ${transition.exhausted ? sql`now()` : sql`NULL`},
          published_on = ${releasePublication && !transition.exhausted ? sql`NULL` : sql`published_on`},
          delete_after = ${transition.exhausted ? sql`now() + (${JOB_RETENTION_SECONDS} * interval '1 second')` : sql`NULL`},
          lease_id = NULL, lease_expires_at = NULL, dispatch_token = NULL,
          output = ${JSON.stringify({ status: JobStatus.Failed, message })}::jsonb
      WHERE id = ${job.id}::uuid AND state = 'active' AND lease_id = ${job.lease_id}::uuid
      RETURNING id::text
    `.execute(this.db);
    return result.rows.length === 1;
  }

  async failPermanently(job: ClaimedJob, message: string): Promise<void> {
    await sql`
      UPDATE background_job
      SET state = 'failed', completed_on = now(),
          delete_after = now() + (${JOB_RETENTION_SECONDS} * interval '1 second'),
          lease_id = NULL, lease_expires_at = NULL, dispatch_token = NULL,
          output = ${JSON.stringify({ status: JobStatus.Failed, message })}::jsonb
      WHERE id = ${job.id}::uuid AND state = 'active' AND lease_id = ${job.lease_id}::uuid
    `.execute(this.db);
  }

  async markDead(jobId: string, queue: QueueName): Promise<{ payload: { data?: object } }[]> {
    const result = await sql<{ payload: { data?: object } }>`
      UPDATE background_job
      SET state = 'dead', completed_on = COALESCE(completed_on, now()),
          delete_after = now() + (${JOB_RETENTION_SECONDS} * interval '1 second'),
          lease_id = NULL, lease_expires_at = NULL, dispatch_token = NULL,
          output = COALESCE(output, ${JSON.stringify({ message: 'Queue delivery exhausted' })}::jsonb)
      WHERE id = ${jobId}::uuid AND queue = ${queue} AND (consumer = 'worker' OR ${this.selfHosted})
        AND state IN ('created', 'active', 'retry')
      RETURNING payload
    `.execute(this.db);
    return result.rows;
  }

  async renewLease(job: ClaimedJob, leaseSeconds = JOB_EXPIRE_SECONDS): Promise<void> {
    await sql`
      UPDATE background_job SET lease_expires_at = now() + (${leaseSeconds} * interval '1 second')
      WHERE id = ${job.id}::uuid AND state = 'active' AND lease_id = ${job.lease_id}::uuid
    `.execute(this.db);
  }

  /**
  Queues the jobs again whose server died. After the first time they all start at once, so an ordinary restart delays
  nothing. A parse lost twice in a row may be what killed the server, so those start apart, where the next crash is
  less likely to take the others with it, and one lost once more is given up. `output` counts the losses in a row: a
  claim keeps it, and a job that ends or fails by itself replaces it.
  */
  async reclaimStaleJobs(): Promise<ReclaimedJob[]> {
    const result = await sql<ReclaimedJob>`
      WITH stale AS (
        SELECT id, name, retry_count, started_on, retry_count + 1 > retry_limit AS out_of_retries,
          coalesce((output ->> 'lost')::int, 0) + 1 AS losses
        FROM background_job
        WHERE state = 'active' AND lease_expires_at <= now()
      ), judged AS (
        SELECT *,
          out_of_retries OR (name = ${JobName.ActivityParse} AND losses >= ${JOB_LOST_PARSE_LIMIT}) AS exhausted,
          NOT out_of_retries AND name = ${JobName.ActivityParse} AND losses = ${JOB_LOST_PARSE_LIMIT - 1} AS suspect
        FROM stale
      ), lost AS (
        SELECT id, losses, exhausted,
          CASE WHEN suspect
            -- The jobs of one crash can be found in different minutes, so these follow any that still wait.
            THEN greatest(now(), (
              SELECT max(start_after) FROM background_job
              WHERE queue = ${JOB_QUEUE[JobName.ActivityParse]} AND name = ${JobName.ActivityParse} AND state = 'retry'
                AND (output ->> 'lost')::int >= ${JOB_LOST_PARSE_LIMIT - 1}
            )) + (${JOB_LOST_PARSE_SPACING_SECONDS} * interval '1 second')
              * row_number() OVER (PARTITION BY suspect ORDER BY started_on DESC, id)
            ELSE now() + (${JOB_RETRY_DELAY_SECONDS} * power(2, retry_count) * interval '1 second')
          END AS start_after
        FROM judged
      )
      UPDATE background_job AS job
      SET state = CASE WHEN lost.exhausted THEN 'failed' ELSE 'retry' END,
          retry_count = job.retry_count + 1,
          start_after = lost.start_after,
          completed_on = CASE WHEN lost.exhausted THEN now() ELSE NULL END,
          published_on = NULL, dispatch_token = NULL,
          delete_after = CASE WHEN lost.exhausted
            THEN now() + (${JOB_RETENTION_SECONDS} * interval '1 second') ELSE NULL END,
          lease_id = NULL, lease_expires_at = NULL,
          output = jsonb_build_object('status', 'failed', 'lost', lost.losses, 'message', CASE
            WHEN lost.exhausted THEN 'Job lease expired; retry limit exhausted'
            ELSE 'Recovered after an expired job lease' END)
      FROM lost
      WHERE job.id = lost.id AND job.state = 'active' AND job.lease_expires_at <= now()
      RETURNING job.id::text, job.queue, job.payload, lost.exhausted,
        ceil(extract(epoch FROM job.start_after - now()))::int AS retry_delay_seconds
    `.execute(this.db);
    return result.rows;
  }

  async recoverOrphanedPublishedJobs(timeoutSeconds: number): Promise<number> {
    const result = await sql<{ id: string }>`
      UPDATE background_job SET published_on = NULL, dispatch_token = NULL
      WHERE (consumer = 'worker' OR ${this.selfHosted}) AND state IN ('created', 'retry')
        AND published_on <= now() - (${timeoutSeconds} * interval '1 second')
      RETURNING id::text
    `.execute(this.db);
    return result.rows.length;
  }

  async purgeExpiredJobs(): Promise<number> {
    const result = await sql`
      DELETE FROM background_job WHERE delete_after <= now() AND state IN ('completed', 'failed', 'dead')
    `.execute(this.db);
    return Number(result.numAffectedRows ?? 0);
  }

  async getJobCounts(queue: QueueName): Promise<JobCounts> {
    const result = await sql<CloudJobCountsRow>`
      SELECT
        count(*)::int AS total,
        count(*) FILTER (WHERE state = 'active')::int AS active,
        count(*) FILTER (WHERE state IN ('created', 'retry'))::int AS queued,
        count(*) FILTER (WHERE state IN ('created', 'retry') AND start_after > now())::int AS deferred,
        count(*) FILTER (WHERE state IN ('failed', 'dead'))::int AS failed
      FROM background_job
      WHERE queue = ${queue}
    `.execute(this.db);
    return this.withReadyCount(result.rows[0] ?? this.emptyCounts());
  }

  getProcessingResults() {
    return this.db.selectFrom('background_job').select(['name', 'state', 'output']).orderBy('created_on').execute();
  }

  async getAllJobCounts(): Promise<Record<QueueName, JobCounts>> {
    const result = await sql<CloudJobCountsRow>`
      SELECT
        queue,
        count(*)::int AS total,
        count(*) FILTER (WHERE state = 'active')::int AS active,
        count(*) FILTER (WHERE state IN ('created', 'retry'))::int AS queued,
        count(*) FILTER (WHERE state IN ('created', 'retry') AND start_after > now())::int AS deferred,
        count(*) FILTER (WHERE state IN ('failed', 'dead'))::int AS failed
      FROM background_job
      WHERE queue = ANY(${sql.val(Object.values(QueueName))}::text[])
      GROUP BY queue
    `.execute(this.db);
    const byQueue = new Map(result.rows.map((row) => [row.queue, this.withReadyCount(row)]));
    return Object.fromEntries(
      Object.values(QueueName).map((queue) => [queue, byQueue.get(queue) ?? this.emptyCounts()]),
    ) as Record<QueueName, JobCounts>;
  }

  async getJobHistory(limit: number, offset = 0): Promise<{ jobs: JobHistoryEntry[]; total: number }> {
    const [count, history] = await Promise.all([
      sql<{ total: number }>`
        SELECT count(*)::int AS total
        FROM background_job
        WHERE name = ANY(${sql.val(Object.values(JobName))}::text[])
      `.execute(this.db),
      sql<CloudJobRow>`
        SELECT id::text, queue, name, payload, state, retry_count, created_on, started_on, completed_on, output
        FROM background_job
        WHERE name = ANY(${sql.val(Object.values(JobName))}::text[])
        ORDER BY COALESCE(started_on, created_on) DESC, created_on DESC
        LIMIT ${limit} OFFSET ${offset}
      `.execute(this.db),
    ]);

    return {
      jobs: history.rows.map((row) => this.toHistory(row)),
      total: Number(count.rows[0]?.total ?? 0),
    };
  }

  async getReferencedTemporaryPaths(): Promise<Set<string>> {
    const result = await sql<{ storage_path: string | null }>`
      SELECT jsonb_path_query(payload, '$.**.storagePath') #>> '{}' AS storage_path
      FROM background_job
      WHERE state IN ('created', 'retry', 'active')
        AND jsonb_path_exists(payload, '$.**.storagePath')
      UNION ALL
      -- The files a video is put together from, such as one a takeout staged.
      SELECT jsonb_path_query(payload, '$.data.parts[*]') #>> '{}' AS storage_path
      FROM background_job
      WHERE state IN ('created', 'retry', 'active') AND name = 'ActivityVideoIngest'
    `.execute(this.db);
    return new Set(
      result.rows.flatMap(({ storage_path }) => (storage_path?.startsWith('temporary/') ? [storage_path] : [])),
    );
  }

  async takeQueued<T extends JobName>(name: T, options: TakeQueuedOptions = {}): Promise<JobOf<T>[]> {
    // The rows are locked first, past any that a queue run is claiming at this moment, so this waits for nothing.
    const result = await sql<{ data: JobOf<T> | null }>`
      WITH taken AS MATERIALIZED (
        SELECT id FROM background_job
        WHERE queue = ${JOB_QUEUE[name]} AND name = ${name} AND state IN ('created', 'retry')
        ORDER BY priority DESC, created_on
        LIMIT ${options.limit ?? null}
        FOR UPDATE SKIP LOCKED
      )
      DELETE FROM background_job AS job USING taken
      WHERE job.id = taken.id
      RETURNING job.payload -> 'data' AS data
    `.execute(options.transaction ?? this.db);
    return result.rows.map(({ data }) => data ?? ({} as JobOf<T>));
  }

  async countUnfinished(names: readonly JobName[], limit: number): Promise<number> {
    if (names.length === 0) {
      return 0;
    }
    const queues = [...new Set(names.map((name) => JOB_QUEUE[name]))];
    // Waiting jobs are read through background_job_ready_idx and running ones through background_job_lease_idx,
    // so this never reads the finished jobs the table keeps for a week.
    const result = await sql<{ count: number }>`
      SELECT count(*)::int AS count
      FROM (
        (
          SELECT 1 FROM background_job AS job
          WHERE job.queue = ANY(${sql.val(queues)}::text[]) AND job.state IN ('created', 'retry')
            AND job.name = ANY(${sql.val(names)}::text[]) AND job.start_after <= now()
            AND NOT EXISTS (SELECT 1 FROM background_queue_pause AS pause WHERE pause.queue = job.queue)
          LIMIT ${limit}
        )
        UNION ALL
        (
          SELECT 1 FROM background_job
          WHERE state = 'active' AND name = ANY(${sql.val(names)}::text[]) AND lease_expires_at > now()
          LIMIT ${limit}
        )
        LIMIT ${limit}
      ) AS unfinished
    `.execute(this.db);
    return result.rows[0].count;
  }

  // In the cloud, Queues start most jobs one by one and unpacking runs elsewhere, so it holds nobody up.
  async holdsUpOthers(name: JobName, seconds: number): Promise<boolean> {
    if (!this.selfHosted) {
      return false;
    }
    const result = await sql<{ waiting: boolean }>`
      SELECT EXISTS (
        SELECT 1 FROM background_job AS job
        WHERE job.queue = ${JOB_QUEUE[name]} AND job.state IN ('created', 'retry') AND job.name <> ${name}
          AND job.start_after <= now() - ${seconds} * interval '1 second'
          AND job.payload -> 'data' ->> 'takeoutImportId' IS NULL
          AND NOT EXISTS (SELECT 1 FROM background_queue_pause AS pause WHERE pause.queue = job.queue)
      ) AS waiting
    `.execute(this.db);
    return result.rows[0].waiting;
  }

  // Only the self-hosted server is told of a delayed job, and wakes its queue when the job is due.
  startsDelayedJobsOnTime(): boolean {
    return this.onQueued !== undefined;
  }

  async isPaused(queue: QueueName): Promise<boolean> {
    if (!this.selfHosted) {
      return false;
    }
    const result = await sql<{ paused: boolean }>`
      SELECT EXISTS (SELECT 1 FROM background_queue_pause WHERE queue = ${queue}) AS paused
    `.execute(this.db);
    return result.rows[0].paused;
  }

  async pause(queue: QueueName): Promise<void> {
    this.requireQueueCommands();
    await sql`INSERT INTO background_queue_pause (queue) VALUES (${queue}) ON CONFLICT DO NOTHING`.execute(this.db);
  }

  async resume(queue: QueueName): Promise<void> {
    this.requireQueueCommands();
    await sql`DELETE FROM background_queue_pause WHERE queue = ${queue}`.execute(this.db);
    // The jobs that waited out the pause were announced while nothing could take them.
    this.onQueued?.(queue, 0);
  }

  async empty(queue: QueueName): Promise<void> {
    this.requireQueueCommands();
    await sql`DELETE FROM background_job WHERE queue = ${queue} AND state IN ('created', 'retry')`.execute(this.db);
  }

  async clearFailed(queue: QueueName): Promise<void> {
    this.requireQueueCommands();
    await sql`DELETE FROM background_job WHERE queue = ${queue} AND state IN ('failed', 'dead')`.execute(this.db);
  }

  private requireQueueCommands(): void {
    if (!this.selfHosted) {
      throw new UnsupportedOperationError('Cloud queue commands are not supported');
    }
  }

  private emptyCounts(): JobCounts {
    return { active: 0, queued: 0, deferred: 0, ready: 0, failed: 0, total: 0 };
  }

  private withReadyCount(counts: Omit<JobCounts, 'ready'>): JobCounts {
    return { ...counts, ready: Math.max(counts.queued - counts.deferred, 0) };
  }

  private toHistory(row: CloudJobRow): JobHistoryEntry {
    const output = row.output && typeof row.output === 'object' ? (row.output as Record<string, unknown>) : {};
    const logicalStatus = output.status ?? output.value;
    let status: JobHistoryStatus;
    switch (row.state) {
      case 'failed': {
        status = 'failed';
        break;
      }
      case 'dead': {
        status = 'failed';
        break;
      }
      case 'active': {
        status = 'running';
        break;
      }
      case 'created': {
        status = 'queued';
        break;
      }
      case 'retry': {
        status = 'queued';
        break;
      }
      default: {
        switch (logicalStatus) {
          case JobStatus.Skipped: {
            status = 'skipped';
            break;
          }
          case JobStatus.Failed: {
            status = 'failed';
            break;
          }
          default: {
            status = 'succeeded';
          }
        }
      }
    }

    const nestedValue = output.value && typeof output.value === 'object' ? output.value : undefined;
    const error =
      typeof output.message === 'string'
        ? output.message
        : nestedValue && 'message' in nestedValue && typeof nestedValue.message === 'string'
          ? nestedValue.message
          : null;

    return {
      id: row.id,
      name: row.payload.name,
      activityId: this.activityId(row.payload),
      queue: row.queue as QueueName,
      status,
      createdAt: row.created_on.toISOString(),
      startedAt: row.started_on?.toISOString() ?? null,
      finishedAt: row.completed_on?.toISOString() ?? null,
      durationMs:
        row.started_on && row.completed_on ? Math.max(0, row.completed_on.getTime() - row.started_on.getTime()) : null,
      attempt: row.retry_count + 1,
      error,
    };
  }

  private activityId(payload: CloudJobRow['payload']): string | null {
    const data = payload.data;
    if (!payload.name.startsWith('Activity') || !data || typeof data !== 'object' || !('id' in data)) {
      return null;
    }
    return typeof data.id === 'string' ? data.id : null;
  }
}
