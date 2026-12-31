import { setTimeout as delay } from 'node:timers/promises';
import type { Job, JobInsert, JobResult } from 'pg-boss';
import { PgBoss, fromKysely } from 'pg-boss';

import { JOB_SCHEMA } from 'src/constants';
import { JobRepository, type QueueJobOptions, type TakeQueuedOptions } from 'src/contracts/job.repository';
import { JobName, JobStatus, QueueName } from 'src/enum';
import {
  CRON_JOBS,
  JOB_BATCH_SIZE,
  JOB_CONCURRENCY,
  JOB_CRON,
  JOB_EXPIRE_SECONDS,
  JOB_QUEUE,
  JOB_RETENTION_SECONDS,
  JOB_RETRY_DELAY_SECONDS,
  JOB_RETRY_LIMIT,
  QUEUE_POLICY,
  getJobOptions as getSharedJobOptions,
} from 'src/jobs/job-semantics';
import { Logger } from 'src/logger';
import type { EnvConfigRepository } from 'src/repositories/env-config.repository';
import { JobCounts, JobHistoryEntry, JobHistoryStatus, JobItem, type JobOf } from 'src/types/jobs';
import { asErrorMessage } from 'src/utils/misc';

type StoredJob = { name: JobName; data?: object };

type StoredJobRow = {
  id: string;
  queue_name: string;
  source_name: string | null;
  job_name: string;
  activity_id: string | null;
  state: string;
  retry_count: number;
  created_on: Date;
  started_on: Date | null;
  completed_on: Date | null;
  output: unknown;
};

type RawJobCounts = Omit<JobCounts, 'ready'>;
type StoredJobCounts = RawJobCounts & { name: string };

const COMPLETION_POLL_MS = 100;
// How long after a delayed job falls due this process wakes its worker, so the job is ready when the worker looks.
const DUE_WAKE_MARGIN_MS = 100;
// How often the worker process looks for queues that another process paused or resumed.
const PAUSE_POLL_MS = 1000;

const deadLetterName = (queue: QueueName): string => `${queue}.deadLetter`;

// Leaves out the dead-letter copy of a job while the failed job itself is still there, so that it counts once.
const NOT_A_COPY = `NOT EXISTS (
  SELECT 1 FROM "${JOB_SCHEMA}".job AS source WHERE source.name = job.source_name AND source.id = job.source_id
)`;

export class PgBossJobRepository extends JobRepository {
  // The queues this process works.
  private readonly working = new Set<QueueName>();
  // This process's worker for each queue it works, by pg-boss's id for it.
  private readonly workers = new Map<QueueName, string>();

  private bossPromise: Promise<PgBoss> | null = null;
  private onJobRun: ((item: JobItem) => Promise<JobStatus>) | null = null;
  private stopped = false;
  private pausePoll: NodeJS.Timeout | undefined;
  // Counts the pauses and resumes made through this process, which the poll must not undo with an older answer.
  private pauseChanges = 0;

  constructor(
    private readonly config: Pick<EnvConfigRepository, 'database'>,
    private readonly consumeJobs: boolean,
    private readonly logger: Pick<Logger, 'error' | 'log' | 'verbose' | 'warn'> = new Logger(PgBossJobRepository.name),
  ) {
    super();
  }

  async startWorkers(onJobRun: (item: JobItem) => Promise<JobStatus>): Promise<void> {
    if (!this.consumeJobs) {
      throw new Error('Job consumption is disabled for this application role');
    }
    this.onJobRun = onJobRun;

    const boss = await this.getBoss();
    await this.applyPauses(boss);
    this.pausePoll = setInterval(() => {
      this.applyPauses(boss).catch((error: unknown) =>
        this.logger.warn(`Could not look for paused queues: ${asErrorMessage(error)}`),
      );
    }, PAUSE_POLL_MS);
    this.pausePoll.unref();

    await this.applySchedules(boss);
  }

  queue(item: JobItem, options: QueueJobOptions = {}): Promise<void> {
    return this.queueAll([item], options);
  }

  async queueAll(items: JobItem[], options: QueueJobOptions = {}): Promise<void> {
    if (items.length === 0) {
      return;
    }

    const boss = await this.getBoss();
    const db = options.transaction ? fromKysely(options.transaction) : undefined;
    const byQueue = new Map<QueueName, JobInsert<StoredJob>[]>();

    // pg-boss reads a number as seconds from now.
    const startAfter = options.delaySeconds && options.delaySeconds > 0 ? options.delaySeconds : undefined;
    for (const item of items) {
      const queueName = this.getQueueName(item.name);
      const entries = byQueue.get(queueName) ?? [];
      entries.push({
        data: { name: item.name, data: item.data },
        ...this.getJobOptions(item),
        ...(startAfter && { startAfter }),
      });
      byQueue.set(queueName, entries);
    }

    for (const [queueName, jobs] of byQueue) {
      await boss.insert(queueName, jobs, { db, returnId: false });
    }
    if (startAfter) {
      this.wakeWhenDue(boss, new Set(byQueue.keys()), startAfter);
    }
  }

  /**
  pg-boss tells a queue's worker about a job as it is inserted, and otherwise the worker looks every 30 seconds. A
  job put off for a few seconds would wait for that look, so this process wakes its own worker when the job falls
  due. A job that another process put off, or one whose transaction is still open then, waits for the next look.
  */
  private wakeWhenDue(boss: PgBoss, queues: ReadonlySet<QueueName>, delaySeconds: number): void {
    const timer = setTimeout(
      () => {
        for (const queue of queues) {
          const worker = this.workers.get(queue);
          if (worker && !this.stopped) {
            boss.notifyWorker(worker);
          }
        }
      },
      delaySeconds * 1000 + DUE_WAKE_MARGIN_MS,
    );
    timer.unref();
  }

  async getJobCounts(queue: QueueName): Promise<JobCounts> {
    const boss = await this.getBoss();
    const [counts, deadLetter] = await Promise.all([
      this.countJobs(boss, queue),
      this.countJobs(boss, deadLetterName(queue)),
    ]);

    return {
      ...counts,
      // Retained failures plus everything that exhausted its retries and was dead-lettered.
      failed: counts.failed + deadLetter.queued,
    };
  }

  async getAllJobCounts(): Promise<Record<QueueName, JobCounts>> {
    const boss = await this.getBoss();
    const queues = Object.values(QueueName);
    const names = [...queues, ...queues.map((queue) => deadLetterName(queue))];
    const definitions = await boss.getQueues(names);
    const namesByTable = new Map<string, string[]>();

    for (const { name, table } of definitions) {
      const tableNames = namesByTable.get(table) ?? [];
      tableNames.push(name);
      namesByTable.set(table, tableNames);
    }

    const rowGroups = await Promise.all(
      [...namesByTable].map(async ([table, tableNames]) => {
        const result = await boss.getDb().executeSql(
          `SELECT
               name,
               count(*)::int AS total,
               count(*) FILTER (WHERE state = 'active')::int AS active,
               count(*) FILTER (WHERE state IN ('created', 'retry'))::int AS queued,
               count(*) FILTER (WHERE state IN ('created', 'retry') AND start_after > now())::int AS deferred,
               count(*) FILTER (WHERE state = 'failed')::int AS failed
             FROM ${this.quoteIdentifier(JOB_SCHEMA)}.${this.quoteIdentifier(table)} AS job
             WHERE name = ANY($1::text[]) AND ${NOT_A_COPY}
             GROUP BY name`,
          [tableNames],
        );
        return result.rows as StoredJobCounts[];
      }),
    );
    const rows = rowGroups.flat();
    const countsByName = new Map(rows.map(({ name, ...counts }) => [name, this.withReadyCount(counts)]));
    const empty = (): JobCounts => ({
      active: 0,
      queued: 0,
      deferred: 0,
      ready: 0,
      failed: 0,
      total: 0,
    });

    return Object.fromEntries(
      queues.map((queue) => {
        const counts = countsByName.get(queue) ?? empty();
        const deadLetter = countsByName.get(deadLetterName(queue)) ?? empty();
        return [queue, { ...counts, failed: counts.failed + deadLetter.queued }];
      }),
    ) as Record<QueueName, JobCounts>;
  }

  async getJobHistory(limit: number, offset = 0): Promise<{ jobs: JobHistoryEntry[]; total: number }> {
    const boss = await this.getBoss();
    const schema = this.quoteIdentifier(JOB_SCHEMA);
    const queueNames = Object.values(QueueName);
    const historyQueueNames = [...queueNames, ...queueNames.map((queue) => deadLetterName(queue))];
    const [countResult, historyResult] = await Promise.all([
      boss.getDb().executeSql(
        `SELECT COUNT(*)::int AS total
         FROM ${schema}.job
         WHERE name = ANY($1::text[])
           AND data ->> 'name' IS NOT NULL
           AND ${NOT_A_COPY}`,
        [historyQueueNames],
      ),
      boss.getDb().executeSql(
        `SELECT
         id::text,
         name AS queue_name,
         source_name,
         data ->> 'name' AS job_name,
         CASE WHEN data ->> 'name' LIKE 'Activity%' THEN data -> 'data' ->> 'id' END AS activity_id,
         state::text,
         retry_count,
         created_on,
         started_on,
         completed_on,
         output
       FROM ${schema}.job
       WHERE name = ANY($1::text[])
         AND data ->> 'name' IS NOT NULL
         AND ${NOT_A_COPY}
       ORDER BY COALESCE(started_on, created_on) DESC, created_on DESC
       LIMIT $2 OFFSET $3`,
        [historyQueueNames, limit, offset],
      ),
    ]);

    return {
      jobs: (historyResult.rows as StoredJobRow[]).map((row) => this.toJobHistoryEntry(row)),
      total: Number((countResult.rows[0] as { total: number }).total),
    };
  }

  async getReferencedTemporaryPaths(): Promise<Set<string>> {
    const boss = await this.getBoss();
    const paths = new Set<string>();

    for (const queueName of Object.values(QueueName)) {
      const queue = await boss.getQueue(queueName);
      if (!queue) {
        continue;
      }

      const table = `"${JOB_SCHEMA}"."${queue.table}"`;
      const { rows } = await boss.getDb().executeSql(
        `SELECT jsonb_path_query(data, '$.**.storagePath') #>> '{}' AS storage_path
         FROM ${table}
         WHERE state IN ('created', 'retry', 'active')
           AND jsonb_path_exists(data, '$.**.storagePath')
         UNION ALL
         -- The files a video is put together from, such as one a takeout staged.
         SELECT jsonb_path_query(data, '$.data.parts[*]') #>> '{}' AS storage_path
         FROM ${table}
         WHERE state IN ('created', 'retry', 'active') AND data ->> 'name' = $1`,
        [JobName.ActivityVideoIngest],
      );

      for (const row of rows as { storage_path: unknown }[]) {
        if (typeof row.storage_path === 'string' && row.storage_path.startsWith('temporary/')) {
          paths.add(row.storage_path);
        }
      }
    }

    return paths;
  }

  async pause(queue: QueueName): Promise<void> {
    const boss = await this.getBoss();
    await boss
      .getDb()
      .executeSql('INSERT INTO background_queue_pause (queue) VALUES ($1) ON CONFLICT DO NOTHING', [queue]);
    this.pauseChanges += 1;
    await this.stopWorker(boss, queue);
    await this.waitForQueueIdle(queue);
    this.logger.log(`Paused queue: ${queue}`);
  }

  async resume(queue: QueueName): Promise<void> {
    const boss = await this.getBoss();
    await boss.getDb().executeSql('DELETE FROM background_queue_pause WHERE queue = $1', [queue]);
    this.pauseChanges += 1;
    if (this.onJobRun) {
      await this.startWorker(boss, queue);
    }
    this.logger.log(`Resumed queue: ${queue}`);
  }

  async isPaused(queue: QueueName): Promise<boolean> {
    const paused = await this.getPausedQueues(await this.getBoss());
    return paused.has(queue);
  }

  private async getPausedQueues(boss: PgBoss): Promise<Set<string>> {
    const { rows } = await boss.getDb().executeSql('SELECT queue FROM background_queue_pause', []);
    return new Set((rows as { queue: string }[]).map(({ queue }) => queue));
  }

  /**
  Works every queue that is not paused. The API is a process of its own, so it only stores a pause, and the process
  with the workers finds it here.
  */
  private async applyPauses(boss: PgBoss): Promise<void> {
    const seen = this.pauseChanges;
    const paused = await this.getPausedQueues(boss);
    for (const queue of Object.values(QueueName)) {
      if (this.stopped || this.pauseChanges !== seen) {
        return;
      }
      await (paused.has(queue) ? this.stopWorker(boss, queue, false) : this.startWorker(boss, queue));
    }
  }

  async empty(queue: QueueName): Promise<void> {
    const boss = await this.getBoss();
    await boss.deleteQueuedJobs(queue);
  }

  async clearFailed(queue: QueueName): Promise<void> {
    const boss = await this.getBoss();
    await boss.deleteStoredJobs(queue);
    await boss.deleteQueuedJobs(deadLetterName(queue));
    await boss.deleteStoredJobs(deadLetterName(queue));
  }

  async takeQueued<T extends JobName>(name: T, options: TakeQueuedOptions = {}): Promise<JobOf<T>[]> {
    const boss = await this.getBoss();
    const queueName = this.getQueueName(name);
    const queue = await boss.getQueue(queueName);
    if (!queue) {
      return [];
    }

    const table = `"${JOB_SCHEMA}"."${queue.table}"`;
    const db = options.transaction ? fromKysely(options.transaction) : boss.getDb();
    const { rows } = await db.executeSql(
      `WITH taken AS MATERIALIZED (
         SELECT id FROM ${table}
         WHERE name = $1
           AND state IN ('created', 'retry')
           AND data ->> 'name' = $2
         ORDER BY priority DESC, created_on
         LIMIT $3
         FOR UPDATE SKIP LOCKED
       )
       DELETE FROM ${table} AS job USING taken
       WHERE job.name = $1 AND job.id = taken.id
       RETURNING job.data -> 'data' AS data`,
      [queueName, name, options.limit ?? null],
    );
    return (rows as { data: JobOf<T> | null }[]).map(({ data }) => data ?? ({} as JobOf<T>));
  }

  async countUnfinished(names: readonly JobName[], limit: number): Promise<number> {
    if (names.length === 0) {
      return 0;
    }
    const boss = await this.getBoss();
    const queues = [...new Set(names.map((name) => this.getQueueName(name)))];
    const { rows } = await boss.getDb().executeSql(
      `SELECT count(*)::int AS count
       FROM (
         SELECT 1 FROM ${this.quoteIdentifier(JOB_SCHEMA)}.job
         WHERE name = ANY($1::text[])
           -- A paused queue's waiting jobs do not start, so only its running ones count.
           AND (state = 'active' OR (
             state IN ('created', 'retry') AND start_after <= now()
             AND NOT EXISTS (SELECT 1 FROM background_queue_pause AS pause WHERE pause.queue = job.name)
           ))
           AND data ->> 'name' = ANY($2::text[])
         LIMIT $3
       ) AS unfinished`,
      [queues, names, limit],
    );
    return (rows[0] as { count: number }).count;
  }

  async holdsUpOthers(name: JobName, seconds: number): Promise<boolean> {
    const boss = await this.getBoss();
    const { rows } = await boss.getDb().executeSql(
      `SELECT EXISTS (
         SELECT 1 FROM ${this.quoteIdentifier(JOB_SCHEMA)}.job
         WHERE name = $1 AND state IN ('created', 'retry') AND data ->> 'name' <> $2
           AND start_after <= now() - $3 * interval '1 second'
           AND data -> 'data' ->> 'takeoutImportId' IS NULL
           AND NOT EXISTS (SELECT 1 FROM background_queue_pause AS pause WHERE pause.queue = job.name)
       ) AS waiting`,
      [this.getQueueName(name), name, seconds],
    );
    return (rows[0] as { waiting: boolean }).waiting;
  }

  // This process wakes its worker when a job it delayed falls due.
  startsDelayedJobsOnTime(): boolean {
    return true;
  }

  async waitForQueueCompletion(...queues: QueueName[]): Promise<void> {
    const names = queues.length > 0 ? queues : Object.values(QueueName);

    for (;;) {
      const [counts, scheduled] = await Promise.all([
        Promise.all(names.map((queue) => this.getJobCounts(queue))),
        this.countScheduled(names),
      ]);
      if (scheduled === 0 && counts.every(({ active, ready }) => active === 0 && ready === 0)) {
        return;
      }

      await delay(COMPLETION_POLL_MS);
    }
  }

  /**
  Jobs put off on purpose, as a ranking is while an import still runs. They are work a queue has yet to complete.
  A job waiting to be tried again is not counted: it has run, and its next attempt may be a long way off.
  */
  private async countScheduled(queues: readonly QueueName[]): Promise<number> {
    const boss = await this.getBoss();
    const { rows } = await boss.getDb().executeSql(
      `SELECT count(*)::int AS count
       FROM ${this.quoteIdentifier(JOB_SCHEMA)}.job
       WHERE name = ANY($1::text[]) AND state = 'created' AND start_after > now()`,
      [queues],
    );
    return (rows[0] as { count: number }).count;
  }

  async waitForQueueIdle(...queues: QueueName[]): Promise<void> {
    const names = queues.length > 0 ? queues : Object.values(QueueName);

    for (;;) {
      const counts = await Promise.all(names.map((queue) => this.getJobCounts(queue)));
      if (counts.every(({ active }) => active === 0)) {
        return;
      }

      await delay(COMPLETION_POLL_MS);
    }
  }

  async stop(): Promise<void> {
    if (this.stopped) {
      return;
    }

    this.stopped = true;
    clearInterval(this.pausePoll);
    if (!this.bossPromise) {
      return;
    }
    this.logger.log('Stopping job workers');

    try {
      const boss = await this.bossPromise;
      await boss.stop({ graceful: true, close: true, timeout: 30_000 });
    } catch (error) {
      this.logger.error(`Failed to stop job workers cleanly: ${asErrorMessage(error)}`);
    }
  }

  private async countJobs(boss: PgBoss, name: string): Promise<JobCounts> {
    const empty: JobCounts = {
      active: 0,
      queued: 0,
      deferred: 0,
      ready: 0,
      failed: 0,
      total: 0,
    };

    const queue = await boss.getQueue(name);
    if (!queue) {
      return empty;
    }

    const table = `"${JOB_SCHEMA}"."${queue.table}"`;
    const { rows } = await boss.getDb().executeSql(
      `SELECT
         count(*)::int AS total,
         count(*) FILTER (WHERE state = 'active')::int AS active,
         count(*) FILTER (WHERE state IN ('created', 'retry'))::int AS queued,
         count(*) FILTER (WHERE state IN ('created', 'retry') AND start_after > now())::int AS deferred,
         count(*) FILTER (WHERE state = 'failed')::int AS failed
       FROM ${table} AS job
       WHERE name = $1 AND ${NOT_A_COPY}`,
      [name],
    );

    const row = rows.at(0) as RawJobCounts | undefined;
    if (!row) {
      return empty;
    }

    return this.withReadyCount(row);
  }

  private withReadyCount(counts: RawJobCounts): JobCounts {
    return { ...counts, ready: Math.max(counts.queued - counts.deferred, 0) };
  }

  private getQueueName(name: JobName): QueueName {
    return JOB_QUEUE[name];
  }

  // Kept as a small compatibility seam for callers that previously inspected
  // the repository's singleton policy; the implementation is shared by both
  // job repositories.
  private getJobOptions(item: JobItem): ReturnType<typeof getSharedJobOptions> {
    return getSharedJobOptions(item);
  }

  private getBoss(): Promise<PgBoss> {
    if (this.stopped) {
      return Promise.reject(new Error('Job repository is stopped'));
    }
    this.bossPromise ??= this.createBoss().catch((error: unknown) => {
      this.bossPromise = null;
      throw error;
    });

    return this.bossPromise;
  }

  private async createBoss(): Promise<PgBoss> {
    const { database } = this.config;
    const totalConcurrency = Object.values(JOB_CONCURRENCY).reduce((sum, value) => sum + value, 0);

    const boss = new PgBoss({
      host: database.host,
      port: database.port,
      user: database.user,
      password: database.password,
      database: database.database,
      application_name: 'kondis-jobs',
      max: this.consumeJobs ? totalConcurrency + 4 : 2,
      schema: JOB_SCHEMA,
      createSchema: true,
      migrate: true,
      supervise: this.consumeJobs,
      schedule: this.consumeJobs && JOB_CRON,
      useListenNotify: this.consumeJobs,
    });

    boss.on('error', (error) => this.logger.error(`Queue error: ${asErrorMessage(error)}`));
    boss.on('warning', ({ message, data }) => this.logger.warn(`Queue warning: ${message} ${JSON.stringify(data)}`));

    await boss.start();
    await this.createQueues(boss);

    this.logger.log(`Connected to job schema "${JOB_SCHEMA}" (consuming=${this.consumeJobs})`);

    return boss;
  }

  private async createQueues(boss: PgBoss): Promise<void> {
    for (const queue of Object.values(QueueName)) {
      const deadLetter = deadLetterName(queue);

      await boss.createQueue(deadLetter, { policy: 'standard', retryLimit: 0 });

      const options = {
        deadLetter,
        retryLimit: JOB_RETRY_LIMIT,
        retryDelay: JOB_RETRY_DELAY_SECONDS,
        retryBackoff: true,
        expireInSeconds: JOB_EXPIRE_SECONDS,
        deleteAfterSeconds: JOB_RETENTION_SECONDS,
        notify: true,
      };

      await boss.createQueue(queue, {
        ...options,
        policy: QUEUE_POLICY[queue],
      });
      await boss.updateQueue(queue, options);
    }
  }

  private async startWorker(boss: PgBoss, queue: QueueName): Promise<void> {
    if (this.working.has(queue)) {
      return;
    }
    this.working.add(queue);

    const worker = await boss.work<StoredJob>(
      queue,
      {
        batchSize: JOB_BATCH_SIZE[queue],
        burstWhenBatchFull: true,
        localConcurrency: JOB_CONCURRENCY[queue],
        perJobResults: true,
        pollingIntervalSeconds: 2,
        notifyPollingIntervalSeconds: 30,
      },
      (jobs) => this.dispatchBatch(jobs),
    );
    this.workers.set(queue, worker);
  }

  private async stopWorker(boss: PgBoss, queue: QueueName, wait = true): Promise<void> {
    this.working.delete(queue);
    this.workers.delete(queue);
    // Its running jobs go on to their end, and only a caller that needs to know waits for them.
    await boss.offWork(queue, { wait });
  }

  private async dispatchBatch(jobs: Job<StoredJob>[]): Promise<JobResult[]> {
    return Promise.all(jobs.map((job) => this.dispatchResult(job)));
  }

  private dispatch(job: Job<StoredJob>): Promise<JobStatus> {
    if (!this.onJobRun) {
      throw new Error('Received a job before workers were started');
    }

    return this.onJobRun({
      name: job.data.name,
      data: job.data.data,
    } as JobItem);
  }

  private async dispatchResult(job: Job<StoredJob>): Promise<JobResult> {
    try {
      const status = await this.dispatch(job);
      return { id: job.id, status: 'completed', output: { status } };
    } catch (error) {
      return {
        id: job.id,
        status: 'failed',
        output: { message: asErrorMessage(error) },
      };
    }
  }

  private quoteIdentifier(value: string): string {
    if (value.startsWith('"') && value.endsWith('"')) {
      return value;
    }
    return `"${value.replaceAll('"', '""')}"`;
  }

  private toJobHistoryEntry(row: StoredJobRow): JobHistoryEntry {
    const queueValue = row.source_name ?? row.queue_name.replace(/\.deadLetter$/, '');
    const queue = Object.values(QueueName).find((value) => value === queueValue);
    if (!queue) {
      throw new Error(`Unexpected queue in job history: ${queueValue}`);
    }

    const output = row.output && typeof row.output === 'object' ? (row.output as Record<string, unknown>) : {};
    const logicalStatus = output.status ?? output.value;
    let status: JobHistoryStatus;
    if (row.queue_name.endsWith('.deadLetter') || row.state === 'failed') {
      status = 'failed';
    } else if (row.state === 'active') {
      status = 'running';
    } else if (row.state === 'created' || row.state === 'retry') {
      status = 'queued';
    } else if (logicalStatus === JobStatus.Skipped) {
      status = 'skipped';
    } else if (logicalStatus === JobStatus.Failed) {
      status = 'failed';
    } else {
      status = 'succeeded';
    }

    const startedAt = row.started_on?.toISOString() ?? null;
    const finishedAt = row.completed_on?.toISOString() ?? null;
    const nestedValue = output.value && typeof output.value === 'object' ? output.value : undefined;
    const nestedMessage =
      nestedValue && 'message' in nestedValue && typeof nestedValue.message === 'string' ? nestedValue.message : null;
    const error = typeof output.message === 'string' ? output.message : nestedMessage;
    const durationMs =
      row.started_on && row.completed_on ? Math.max(0, row.completed_on.getTime() - row.started_on.getTime()) : null;

    return {
      id: row.id,
      name: row.job_name,
      activityId: row.activity_id,
      queue,
      status,
      createdAt: row.created_on.toISOString(),
      startedAt,
      finishedAt,
      durationMs,
      attempt: row.retry_count + 1,
      error,
    };
  }

  private async applySchedules(boss: PgBoss): Promise<void> {
    if (!JOB_CRON) {
      return;
    }

    const expected = new Set<string>();

    for (const { item, cron } of CRON_JOBS) {
      const queueName = this.getQueueName(item.name);
      expected.add(`${queueName}:${item.name}`);

      await boss.schedule(queueName, cron, { name: item.name, data: item.data } satisfies StoredJob, {
        key: item.name,
        tz: 'UTC',
        ...this.getJobOptions(item),
      });
    }

    for (const schedule of await boss.getSchedules()) {
      if (expected.has(`${schedule.name}:${schedule.key}`)) {
        continue;
      }

      this.logger.log(`Removing stale schedule: ${schedule.name}/${schedule.key}`);
      await boss.unschedule(schedule.name, schedule.key);
    }
  }
}
