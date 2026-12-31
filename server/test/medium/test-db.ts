import { type Kysely, sql } from 'kysely';
import { JOB_SCHEMA } from 'src/constants';
import { createDatabase } from 'src/db/database';
import { QueueName } from 'src/enum';
import type { PgBossJobRepository } from 'src/repositories/node/pgboss-job.repository';
import type { DatabaseConfig, KondisDatabase, KondisTransaction } from 'src/types';

export const TEST_DB_URL_ENV = 'KONDIS_TEST_POSTGRES_URL';

export const TEST_DB_IMAGE = 'kondis-medium-postgres:latest';

export const TEST_JOB_SCHEMA = JOB_SCHEMA;

const getRequired = (name: string): string => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
};

export const toDatabaseConfig = (url: string): DatabaseConfig => {
  const parsed = new URL(url);
  const database = parsed.pathname.replace(/^\//, '');

  return {
    host: parsed.hostname,
    port: parsed.port.length > 0 ? Number(parsed.port) : 5432,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database,
  };
};

export const TEST_DB_WORKERS = 4;

/**
Every spec empties the tables, so each worker has a database of its own, copied from the migrated one.
*/
export const workerDatabaseName = (database: string, worker: number | string): string => `${database}_${worker}`;

export const getTestDatabaseUrl = (): string => {
  const url = new URL(getRequired(TEST_DB_URL_ENV));
  url.pathname = workerDatabaseName(url.pathname, getRequired('VITEST_POOL_ID'));
  return url.href;
};

export const getTestDatabaseConfig = (): DatabaseConfig => toDatabaseConfig(getTestDatabaseUrl());

export const createMediumTestDatabase = (): KondisDatabase => createDatabase(getTestDatabaseConfig());

// Runs steps of migrations that are already applied, in a transaction that is always rolled back.
export const tryMigration = async (
  db: KondisDatabase,
  run: (trx: KondisTransaction, migrationDb: Kysely<unknown>) => Promise<void>,
): Promise<void> => {
  const trx = await db.startTransaction().execute();
  try {
    await run(trx, trx as unknown as Kysely<unknown>);
  } finally {
    await trx.rollback().execute();
  }
};

export const truncateAllTables = async (db: KondisDatabase): Promise<void> => {
  await sql`
    TRUNCATE TABLE data_export, background_job, background_queue_pause, strava_export, strava_connection, auth_ticket, auth_session, auth_rate_limit, auth_bootstrap, takeout_import, strength_import, strength_record_state, strength_record, strength_op, strength_set, strength_block, strength_workout, strength_routine, strength_exercise_preference, strength_preference, live_activity_point, live_activity, activity_route_match, activity_stream, activity_best_effort, activity_metric, lap, activity, upload_request, upload
    RESTART IDENTITY CASCADE
  `.execute(db);
  // Built-in exercises come from the migration and stay.
  await sql`DELETE FROM exercise WHERE user_id IS NOT NULL`.execute(db);
};

export const truncateJobs = async (db: KondisDatabase): Promise<void> => {
  const { rows } = await sql<{ exists: boolean }>`
    SELECT EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = ${TEST_JOB_SCHEMA} AND table_name = 'job'
    ) AS exists
  `.execute(db);

  if (rows[0]?.exists) {
    await sql`DELETE FROM ${sql.ref(`${TEST_JOB_SCHEMA}.job`)}`.execute(db);
  }
};

export const resetMediumTestDatabase = async (db: KondisDatabase, jobs?: PgBossJobRepository): Promise<void> => {
  if (!jobs) {
    await truncateJobs(db);
    await truncateAllTables(db);
    return;
  }

  const queues = Object.values(QueueName);
  await Promise.all(queues.map((queue) => jobs.pause(queue)));
  try {
    await truncateJobs(db);
    await truncateAllTables(db);
  } finally {
    await Promise.all(queues.map((queue) => jobs.resume(queue)));
  }
};
