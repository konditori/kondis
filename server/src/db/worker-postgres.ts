import type { Duplex } from 'node:stream';

import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { getStream } from 'pg/lib/stream';

import { configureTypeParsers } from 'src/db/database';
import {
  coalesceSocketWrites,
  installSaltedPasswordCache,
  readInLargeChunks,
  type ReadableSocket,
  type WritableSocket,
} from 'src/db/pg-connection-tuning';
import type { DB } from 'src/db/schema';

export type WorkerDatabaseBindings = {
  KONDIS_DATABASE_URL?: string;
  HYPERDRIVE?: { connectionString: string };
};

export const workerDatabaseUrl = (env: WorkerDatabaseBindings): string | undefined =>
  env.KONDIS_DATABASE_URL || env.HYPERDRIVE?.connectionString;

type WorkerDatabase = {
  db: Kysely<DB>;
  close: () => Promise<void>;
};

export type WorkerDatabaseOptions = {
  /**
  How many connections the invocation may hold. A request runs its queries one at a time and needs one.
  */
  connections?: number;
  /**
  Commit without waiting for the disk. Only for work that can be repeated from stored data: a crash can lose the
  last moments of these commits, never corrupt what was committed before.
  */
  asyncCommit?: boolean;
};

export const createWorkerDatabase = (connectionString: string, options: WorkerDatabaseOptions = {}): WorkerDatabase => {
  configureTypeParsers();
  installSaltedPasswordCache();
  const pool = new pg.Pool({
    connectionString,
    max: Math.max(1, Math.trunc(options.connections ?? 1)),
    // An idle connection still holds one of the pooler's PostgreSQL connections.
    idleTimeoutMillis: 2000,
    // pg calls a stream factory with its connection config, including the resolved `ssl` setting.
    stream: ((config: { ssl?: unknown }) =>
      coalesceSocketWrites(
        readInLargeChunks(getStream(config.ssl) as Duplex & ReadableSocket & WritableSocket),
      )) as unknown as () => Duplex,
  });
  if (options.asyncCommit) {
    // Queued on the new connection ahead of the query it was opened for. The bundled pooler gives each connection
    // a session of its own and resets it on release; one that pools transactions would carry the setting to others.
    pool.on('connect', (client) => {
      client.query('SET synchronous_commit TO off').catch(() => {});
    });
  }
  const db = new Kysely<DB>({
    dialect: new PostgresDialect({ pool }),
  });

  return { db, close: () => db.destroy() };
};
