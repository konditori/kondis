import { resolve } from 'node:path';

import { createDatabase } from 'src/db/database';
import { restoreServerExport } from 'src/export/restore';
import { DatabaseRepository } from 'src/repositories/database.repository';
import { EnvConfigRepository } from 'src/repositories/env-config.repository';

const usage = `Usage: restore <directory>

Loads a Kondis server export into an empty database. Extract every part of the export into one directory first and
pass that directory. Run it with the migration credentials, as the kondis-migrate container has them. Stored files
are restored separately, with import-media.mjs in the kondis-server container.`;

const main = async (): Promise<void> => {
  const [directory] = process.argv.slice(2);
  if (!directory || directory === '--help' || directory === '-h') {
    console.log(usage);
    process.exitCode = directory ? 0 : 1;
    return;
  }
  const db = createDatabase(new EnvConfigRepository().getEnv().database);
  try {
    const result = await restoreServerExport(db, new DatabaseRepository(db), resolve(directory), (message) =>
      console.log(`[restore] ${message}`),
    );
    console.log(
      `[restore] Restored ${result.rows} row(s) in ${result.tables} table(s) from an export at ${result.lastMigration}.`,
    );
    console.log('[restore] Now copy the files/ folder into storage with import-media.mjs, then start Kondis.');
  } finally {
    await db.destroy();
  }
};

void main().catch((error: unknown) => {
  console.error('[restore] failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
