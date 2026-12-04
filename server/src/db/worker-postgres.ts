import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';

import { configureTypeParsers } from 'src/db/database';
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
  const pool = new pg.Pool({ connectionString, max: 1 });
  const db = new Kysely<DB>({
    dialect: new PostgresDialect({ pool }),
  });

  return { db, close: () => db.destroy() };
};
