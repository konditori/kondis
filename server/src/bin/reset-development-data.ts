import { rm } from 'node:fs/promises';

import { sql } from 'kysely';
import { JOB_SCHEMA } from 'src/constants';
import { createDatabase } from 'src/db/database';
import { EnvConfigRepository } from 'src/repositories/env-config.repository';

const CONFIRMATION_FLAG = '--confirm';

const quoteIdentifier = (identifier: string): string => `"${identifier.replaceAll('"', '""')}"`;

async function resetDevelopmentData(): Promise<void> {
  if (!process.argv.includes(CONFIRMATION_FLAG)) {
    throw new Error(`Refusing to reset data without ${CONFIRMATION_FLAG}.`);
  }

  const config = new EnvConfigRepository().getEnv();
  const db = createDatabase(config.database);

  try {
    const queueTables = await sql<{ tablename: string }>`
      SELECT tablename
      FROM pg_catalog.pg_tables
      WHERE schemaname = ${JOB_SCHEMA}
        AND tablename <> 'version'
    `.execute(db);

    await db.transaction().execute(async (trx) => {
      // Keep every user account (including its admin role, password, and avatar),
      // while removing data that is created while using the app.
      await sql`
        TRUNCATE TABLE
          auth_ticket,
          auth_session,
          auth_rate_limit,
          auth_bootstrap,
          notification,
          follow_request,
          user_follow,
          user_block,
          live_activity,
          takeout_import,
          strength_import,
          data_export,
          upload_request,
          upload
        RESTART IDENTITY CASCADE
      `.execute(trx);

      if (queueTables.rows.length > 0) {
        const tables = queueTables.rows
          .map(({ tablename }) => `${quoteIdentifier(JOB_SCHEMA)}.${quoteIdentifier(tablename)}`)
          .join(', ');
        await sql.raw(`TRUNCATE TABLE ${tables} RESTART IDENTITY CASCADE`).execute(trx);
      }
    });

    await Promise.all(
      ['activities', 'images', 'temporary', 'takeouts', 'exports'].map((directory) =>
        rm(config.storageDir + `/${directory}`, { force: true, recursive: true }),
      ),
    );

    console.log('Development data reset. User accounts and avatars were kept.');
  } finally {
    await db.destroy();
  }
}

void resetDevelopmentData().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
