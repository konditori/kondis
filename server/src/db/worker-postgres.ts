import type { Duplex } from 'node:stream';

import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { getStream } from 'pg/lib/stream';

import { configureTypeParsers } from 'src/db/database';
import { coalesceSocketWrites, installSaltedPasswordCache, type WritableSocket } from 'src/db/pg-connection-tuning';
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

export const createWorkerDatabase = (connectionString: string): WorkerDatabase => {
  configureTypeParsers();
  installSaltedPasswordCache();
  const pool = new pg.Pool({
    connectionString,
    max: 1,
    // pg calls a stream factory with its connection config, including the resolved `ssl` setting.
    stream: ((config: { ssl?: unknown }) =>
      coalesceSocketWrites(getStream(config.ssl) as Duplex & WritableSocket)) as unknown as () => Duplex,
  });
  const db = new Kysely<DB>({
    dialect: new PostgresDialect({ pool }),
  });

  return { db, close: () => db.destroy() };
};
