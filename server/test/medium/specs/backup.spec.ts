import { execFile } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDatabase } from 'src/db/database';
import { StreamType } from 'src/enum';
import { migrateDatabase } from 'src/repositories/database.repository';

import { createMediumFactory } from 'test/medium.factory';
import { TEST_DB_IMAGE, toDatabaseConfig } from 'test/medium/test-db';

const exec = promisify(execFile);
const root = resolve(import.meta.dirname, '../../../..');

// The commands in the bash blocks under a heading of the backup guide.
const documentedCommands = async (heading: string): Promise<string[]> => {
  const guide = await readFile(join(root, 'sites/docs.kondis.org/docs/install/backups.md'), 'utf8');
  const section = guide.split(/^## /m).find((text) => text.startsWith(`${heading}\n`));
  return Array.from((section ?? '').matchAll(/```bash\n(.*?)```/gs), ([, commands]) => commands);
};

// Runs the commands of the backup guide as they are written there, on the production compose file.
describe('database backup', () => {
  const documentedFile = /[\dTZ-]+-nightly\.tar\.gz/;
  const oldFormatFile = '2026-12-07T02-04-31Z-nightly.tar.gz';
  let directory: string;
  let env: NodeJS.ProcessEnv;
  let original: Awaited<ReturnType<typeof readDatabase>>;
  let currentFile: string;

  const run = async (commands: string): Promise<string> => {
    const { stdout } = await exec('bash', ['-ec', commands], { env, maxBuffer: 256 * 1024 * 1024 });
    return stdout;
  };

  // Everything in the database as SQL: every row, and the schema with its permissions. Restoring any dump makes
  // PostgreSQL parse the CHECK constraints again, which drops redundant parentheses.
  const readDatabase = async () => {
    const dump = 'docker compose exec -T database pg_dump --username kondis --restrict-key=test';
    const [data, schema] = await Promise.all([run(`${dump} --data-only kondis`), run(`${dump} --schema-only kondis`)]);
    return { data, schema: schema.replaceAll(/[()]/g, '') };
  };

  const compressionOf = async (file: string): Promise<string | undefined> => {
    const list = await run(
      `docker compose exec -T kondis-backup sh -c 'tar -xzOf /data/backups/${file} kondis.dump | pg_restore --list'`,
    );
    return /Compression: (\w+)/.exec(list)?.[1];
  };

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'kondis-backup-'));
    // The backup container writes here as user 1000, which need not be the user that runs the tests.
    await chmod(directory, 0o777);
    const override = join(directory, 'override.json');
    await writeFile(
      override,
      JSON.stringify({
        services: {
          database: { image: TEST_DB_IMAGE, ports: ['127.0.0.1::5432'] },
          'kondis-backup': { image: TEST_DB_IMAGE },
        },
      }),
    );
    env = {
      ...process.env,
      COMPOSE_PROJECT_NAME: `kondis-backup-test-${process.pid}`,
      COMPOSE_FILE: `${join(root, 'docker/docker-compose.yml')}:${override}`,
      COMPOSE_DISABLE_ENV_FILE: '1',
      KONDIS_DATA_LOCATION: directory,
      KONDIS_DB_USERNAME: 'kondis',
      KONDIS_DB_PASSWORD: 'owner',
      KONDIS_DB_DATABASE_NAME: 'kondis',
      KONDIS_DB_RUNTIME_USERNAME: 'kondis_runtime',
      KONDIS_DB_RUNTIME_PASSWORD: 'runtime',
    };

    await run('docker compose up --detach --wait database');
    const address = await run('docker compose port database 5432');
    const config = toDatabaseConfig(`postgres://kondis:owner@${address.trim()}/kondis`);
    await migrateDatabase(config);

    const db = createDatabase(config);
    try {
      const factory = createMediumFactory(db);
      const user = await factory.newUser({ first_name: 'Åsa', last_name: "O'Brien\t\\ 🏃" });
      const points = Array.from({ length: 3600 }, (_, second) => second);
      for (const day of [1, 2, 3]) {
        await factory.newActivity(user.id, new Date(Date.UTC(2024, 0, day, 8)), `Run ${day}`, [
          { type: StreamType.Time, data: points },
          { type: StreamType.Latitude, data: points.map((point) => 59.3 + point / 40_000) },
          { type: StreamType.Longitude, data: points.map((point) => 18 + Math.sin(point / 200) / 100) },
          { type: StreamType.Heartrate, data: points.map((point) => 140 + ((point * day) % 37)) },
        ]);
      }
    } finally {
      await db.destroy();
    }
    original = await readDatabase();

    await run('docker compose up --detach --no-deps kondis-backup');
    const [backUpNow] = await documentedCommands('Back up now');
    await run(backUpNow);
    const files = await run('docker compose exec -T kondis-backup ls /data/backups');
    currentFile = files.trim();
    // How Kondis wrote backups before it compressed the dump itself. Servers still have these files.
    await run(`docker compose exec -T kondis-backup sh -ec '
      cd /tmp
      pg_dump --format=custom --compress=0 --file=kondis.dump
      tar -czf /data/backups/${oldFormatFile} kondis.dump'`);
  }, 180_000);

  afterAll(async () => {
    if (env) {
      // The files belong to user 1000, so the test cannot delete them itself.
      await run(`
        docker compose run --rm --no-deps --entrypoint rm kondis-backup -rf /data/backups || true
        docker compose down --volumes --timeout 1`);
    }
    await rm(directory, { recursive: true, force: true });
  }, 60_000);

  it('holds the data and has the documented name', () => {
    expect(original.data).toContain('Åsa');
    expect(original.data).toContain('Run 3');
    expect(currentFile).toMatch(/^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ-manual\.tar\.gz$/);
  });

  it.each([
    { format: 'current', compression: 'zstd', file: () => currentFile },
    { format: 'old', compression: 'none', file: () => oldFormatFile },
  ])(
    'restores a backup in the $format format with the documented commands',
    async ({ compression, file }) => {
      await expect(compressionOf(file())).resolves.toBe(compression);

      const [stop, emptyDatabase, restore] = await documentedCommands('Restore a backup');
      expect(restore).toMatch(documentedFile);
      await run(stop);
      await run(emptyDatabase);
      const emptied = await readDatabase();
      expect(emptied.schema).not.toContain('CREATE TABLE');
      await run(restore.replace(documentedFile, () => file()));

      const restored = await readDatabase();
      expect(restored.schema).toBe(original.schema);
      // Not toBe(original.data), which would print every row when they differ.
      expect(restored.data === original.data).toBe(true);
      await run('docker compose up --detach --no-deps kondis-backup');
    },
    120_000,
  );
});
