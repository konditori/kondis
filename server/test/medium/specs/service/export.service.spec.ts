import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthenticatedUser } from 'src/auth';
import type { JobRepository } from 'src/contracts/job.repository';
import { createDatabase } from 'src/db/database';
import { promiseService } from 'src/effect';
import { DataExportScope, DataExportStatus, JobName, JobStatus, StreamType, TakeoutSource, UserRole } from 'src/enum';
import { exportChunkPath } from 'src/export/chunked-object';
import { restoreServerExport } from 'src/export/restore';
import { SERVER_EXPORT_TABLES } from 'src/export/table-policy';
import { DatabaseRepository } from 'src/repositories/database.repository';
import type { EnvConfigRepository } from 'src/repositories/env-config.repository';
import { ExportRepository } from 'src/repositories/export.repository';
import { FileSystemStorageRepository } from 'src/repositories/node/filesystem-storage.repository';
import { NodeCryptoRepository } from 'src/repositories/node/node-crypto.repository';
import { ExportService } from 'src/services/export.service';
import { scanArchive } from 'src/takeout/scan';
import { openArchive } from 'src/takeout/strava-archive';
import type { JobItem } from 'src/types/jobs';
import { createMediumFactory } from 'test/medium.factory';
import { createMediumTestDatabase, getTestDatabaseConfig, resetMediumTestDatabase } from 'test/medium/test-db';
import { newServiceDeps } from 'test/utils';

// The newest migration, which an export of the migrated test database names as its version.
const latestMigration = async (): Promise<string> => {
  const files = await readdir(join(import.meta.dirname, '../../../../src/schema/migrations'));
  return files
    .filter((file) => file.endsWith('.ts'))
    .toSorted()
    .at(-1)!
    .replace(/\.ts$/, '');
};

const GIBIBYTE = 1024 ** 3;

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const text = (bytes: Uint8Array | undefined): string => new TextDecoder().decode(bytes);

const readZip = async (bytes: Uint8Array): Promise<Map<string, Uint8Array>> => {
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false, checkCrc32: true });
  const files = new Map<string, Uint8Array>();
  for (const entry of await reader.getEntries()) {
    if (!entry.directory) {
      files.set(entry.filename, await entry.getData(new Uint8ArrayWriter()));
    }
  }
  await reader.close();
  return files;
};

// The names in a zip, in order.
const names = (files: Map<string, Uint8Array>): string[] =>
  // eslint-disable-next-line unicorn/prefer-iterator-to-array
  [...files.keys()];

// Every file listed in checksums.sha256 is present with that checksum, and nothing else is missing from it.
const verifyChecksums = (files: Map<string, Uint8Array>) => {
  const lines = text(files.get('checksums.sha256')).trim().split('\n');
  const listed = new Set<string>();
  for (const line of lines) {
    const [digest, path] = line.split('  ', 2);
    listed.add(path);
    expect(files.get(path), path).toBeDefined();
    expect(sha256(files.get(path)!), path).toBe(digest);
  }
  expect(
    names(files)
      .filter((path) => !listed.has(path))
      .toSorted(),
  ).toEqual(['checksums.sha256', 'manifest.json']);
};

const sortedRows = (rows: { row: unknown }[]) => rows.map((row) => JSON.stringify(row.row)).toSorted();

// Every call of `method` takes six minutes, longer than a pass may run.
const slowDown = <K extends string>(target: Record<K, (...args: never[]) => unknown>, method: K) => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
  const call = target[method].bind(target) as (...args: unknown[]) => unknown;
  Object.assign(target, {
    [method]: (...args: unknown[]) => {
      vi.setSystemTime(Date.now() + 6 * 60 * 1000);
      return call(...args);
    },
  });
};

describe(ExportService.name, () => {
  let db: ReturnType<typeof createMediumTestDatabase>;
  let storageDir: string;

  beforeAll(async () => {
    db = createMediumTestDatabase();
    storageDir = await mkdtemp(join(tmpdir(), 'kondis-medium-export-'));
  });

  beforeEach(() => resetMediumTestDatabase(db));
  afterEach(() => {
    vi.useRealTimers();
  });
  afterAll(async () => {
    await db?.destroy();
    await rm(storageDir, { recursive: true, force: true });
  });

  const setup = () => {
    const storage = new FileSystemStorageRepository({ storageDir } as EnvConfigRepository, new NodeCryptoRepository());
    const queued: JobItem[] = [];
    const jobs = {
      queue: (item: JobItem) => {
        queued.push(item);
        return Promise.resolve();
      },
    } as unknown as JobRepository;
    const repository = new ExportRepository(db);
    const sut = promiseService(
      new ExportService(
        newServiceDeps({
          storageRepository: storage,
          jobRepository: jobs,
          cryptoRepository: new NodeCryptoRepository(),
        }),
        repository,
      ),
    );

    // Runs every queued pass of an export, as the job queue would.
    const build = async (): Promise<number> => {
      let passes = 0;
      while (queued.length > 0) {
        const item = queued.shift()!;
        if (item.name !== JobName.DataExportBuild) {
          throw new Error(`Unexpected job ${item.name}`);
        }
        await expect(sut.handleBuild(item.data)).resolves.toBe(JobStatus.Success);
        passes += 1;
      }
      return passes;
    };

    const stored = async (prefix: string) => {
      const { objects } = await storage.list(prefix);
      return objects;
    };

    // Downloads every part through the service and reads it as a zip, keyed by path inside the root folder.
    const download = async (user: AuthenticatedUser, id: string) => {
      const exported = await sut.get(user, id);
      expect(exported.status).toBe(DataExportStatus.Ready);
      const merged = new Map<string, Uint8Array>();
      const parts: Map<string, Uint8Array>[] = [];
      const archives: Uint8Array[] = [];
      for (const part of exported.parts) {
        const { file, name, sha256: digest } = await sut.openPart(user, id, part.index);
        expect(name).toBe(part.name);
        const bytes = new Uint8Array(await new Response(file.stream() as ReadableStream).arrayBuffer());
        expect(bytes.length).toBe(part.size);
        expect(sha256(bytes)).toBe(digest);
        archives.push(bytes);
        const files = await readZip(bytes);
        parts.push(files);
        for (const [path, contents] of files) {
          const root = path.slice(0, path.indexOf('/'));
          expect(root).toMatch(/^kondis-(takeout|server-export)$/);
          expect(merged.has(path)).toBe(false);
          merged.set(path.slice(root.length + 1), contents);
        }
      }
      return { exported, files: merged, parts, archives };
    };

    // Extracts every part into one directory, as the restore instructions say, and returns that directory.
    const extract = async (parts: Map<string, Uint8Array>[]): Promise<string> => {
      const directory = await mkdtemp(join(storageDir, 'extract-'));
      for (const part of parts) {
        for (const [path, contents] of part) {
          await mkdir(dirname(join(directory, path)), { recursive: true });
          await writeFile(join(directory, path), contents);
        }
      }
      return directory;
    };

    return { sut, storage, stored, repository, queued, build, download, extract };
  };

  const seedUser = async () => {
    const factory = createMediumFactory(db);
    const user = await factory.newUser({ first_name: 'Ada', last_name: 'Runner' });
    const friend = await factory.newUser({ first_name: 'Bo', last_name: 'Friend' });
    return { factory, user, friend };
  };

  it('writes a takeout of one person with everything they stored', async () => {
    const { sut, storage, build, download } = setup();
    const { factory, user, friend } = await seedUser();
    const startedAt = new Date('2026-12-14T06:15:00Z');
    const activityId = await factory.newActivity(user.id, startedAt, 'Morning run', [
      { type: StreamType.Time, data: [0, 1, 2] },
      { type: StreamType.Latitude, data: [59.3, 59.30001, 59.30002] },
      { type: StreamType.Longitude, data: [18, 18.00001, 18.00002] },
      { type: StreamType.Heartrate, data: [120, 121, 122] },
    ]);
    const fit = crypto.getRandomValues(new Uint8Array(2048));
    await storage.write('seed/Morning run.fit', Buffer.from(fit));
    await factory.newActivity(friend.id, startedAt, 'Not mine');

    const photo = crypto.getRandomValues(new Uint8Array(512));
    const image = await db
      .insertInto('activity_image')
      .values({ activity_id: activityId, checksum: sha256(photo), original_name: 'Summit View.JPG', caption: 'Top!' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const photoPath = storage.buildImagePath(image.id, 'original', '.jpg');
    await storage.write(photoPath, Buffer.from(photo));
    await db
      .insertInto('activity_image_file')
      .values({
        image_id: image.id,
        variant: 'original',
        storage_path: photoPath,
        mime_type: 'image/jpeg',
        byte_size: 512,
      })
      .execute();
    await db
      .insertInto('activity_comment')
      .values({ activity_id: activityId, user_id: friend.id, body: 'Nice pace' })
      .execute();

    const exercise = await db
      .insertInto('exercise')
      .values({
        user_id: user.id,
        name: 'Garage press',
        equipment: 'barbell',
        measure: 'weight_reps',
        category: 'chest',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const workoutId = crypto.randomUUID();
    const blockId = crypto.randomUUID();
    await db
      .insertInto('strength_workout')
      .values({
        id: workoutId,
        user_id: user.id,
        name: 'Push',
        status: 'active',
        started_at: startedAt,
      })
      .execute();
    await db
      .insertInto('strength_block')
      .values({
        id: blockId,
        workout_id: workoutId,
        exercise_id: exercise.id,
        position: 1,
        client_updated_at: startedAt,
      })
      .execute();
    await db
      .insertInto('strength_set')
      .values({
        id: crypto.randomUUID(),
        block_id: blockId,
        position: 1,
        kind: 'working',
        weight_kg: 60,
        reps: 5,
        client_updated_at: startedAt,
      })
      .execute();

    const created = await sut.create(user, { scope: DataExportScope.User });
    expect(created.status).toBe(DataExportStatus.Queued);
    await expect(sut.create(user, { scope: DataExportScope.User })).rejects.toThrow('already being prepared');
    await build();

    const { exported, files, archives } = await download(user, created.id);
    expect(exported.parts).toHaveLength(1);
    expect(exported.progress).toMatchObject({ activities: 1, photos: 1 });
    verifyChecksums(files);

    const manifest = JSON.parse(text(files.get('manifest.json')));
    expect(manifest).toMatchObject({
      format: 'kondis-takeout',
      format_version: 1,
      scope: 'user',
      user: { id: user.id, name: 'Ada Runner' },
      missing_files: [],
      counts: { activities: 1, photos: 1 },
    });
    expect(JSON.parse(text(files.get('profile.json')))).toMatchObject({ id: user.id, email: user.email });
    expect(text(files.get('README.md'))).toContain('# Your Kondis takeout');

    const folder = 'activities/2026/2026-12-14_0615_morning-run_' + activityId.replaceAll('-', '').slice(0, 8);
    expect(files.get(`${folder}/original.fit`)).toEqual(fit);
    expect(files.get(`${folder}/photos/01-summit-view.jpg`)).toEqual(photo);
    expect(text(files.get(`${folder}/track.gpx`))).toContain('<gpxtpx:hr>122</gpxtpx:hr>');
    expect(text(files.get(`${folder}/streams.csv`)).split('\r\n', 1)[0]).toBe(
      'timestamp,time_s,latitude,longitude,heartrate_bpm',
    );
    expect(
      text(files.get(`${folder}/streams.csv`))
        .split('\r\n')
        .slice(1),
    ).toEqual([
      '2026-12-14T06:15:00.000Z,0,59.3,18,120',
      '2026-12-14T06:15:01.000Z,1,59.30001,18.00001,121',
      '2026-12-14T06:15:02.000Z,2,59.30002,18.00002,122',
      '',
    ]);
    const activity = JSON.parse(text(files.get(`${folder}/activity.json`)));
    expect(activity).toMatchObject({
      id: activityId,
      name: 'Morning run',
      local_start: '2026-12-14T06:15:00+00:00',
      files: { original: 'original.fit', track: 'track.gpx', streams: 'streams.csv' },
      photos: [{ path: 'photos/01-summit-view.jpg', caption: 'Top!', original_name: 'Summit View.JPG' }],
      comments: [{ author: { user_id: friend.id, name: 'Bo Friend' }, body: 'Nice pace' }],
    });
    expect(text(files.get('activities.csv'))).toContain(activityId);
    expect(text(files.get('activities.csv'))).not.toContain('Not mine');

    const [workout] = text(files.get('strength/workouts.jsonl'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(workout).toMatchObject({
      id: workoutId,
      exercises: [{ exercise_name: 'Garage press', sets: [{ weight_kg: 60, reps: 5, kind: 'working' }] }],
    });
    expect(text(files.get('strength/sets.csv'))).toContain('Garage press');
    expect(JSON.parse(text(files.get('strength/exercises.json')))).toEqual([
      expect.objectContaining({ id: exercise.id, custom: true }),
    ]);

    // Someone else cannot see or download it.
    await expect(sut.get(friend, created.id)).rejects.toThrow('Export not found');

    // The takeout reads back as one Kondis can import: the activity with its file and photo, and the profile. The
    // workout in progress is in the strength files, which the strength import skips.
    const zip = openArchive(new Uint8ArrayReader(archives[0]!));
    const scanned = await scanArchive(zip, TakeoutSource.Kondis);
    await zip.close();
    expect(scanned.items).toEqual([
      {
        kind: 'activity',
        itemKey: `activity:kondis-takeout/${folder}/original.fit`,
        entryName: `kondis-takeout/${folder}/original.fit`,
        gzip: false,
        originalName: 'Morning run.fit',
        name: 'Morning run',
        description: null,
        sport: 'run',
        tags: [],
        photos: [{ entryName: `kondis-takeout/${folder}/photos/01-summit-view.jpg`, caption: 'Top!', sortOrder: 0 }],
      },
    ]);
    expect(scanned.extractionErrors).toBe(0);
    expect(scanned.profile).toMatchObject({ firstName: 'Ada', lastName: 'Runner' });
    expect(Object.keys(scanned.strength ?? {}).toSorted()).toEqual([
      'exercises',
      'preferences',
      'routines',
      'workouts',
    ]);
  });

  it('splits a takeout into parts without splitting an activity folder, one part per pass', async () => {
    const { sut, storage, repository, queued, build, download } = setup();
    const { factory, user } = await seedUser();
    const ids: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const name = `Run ${index}`;
      ids.push(await factory.newActivity(user.id, new Date(Date.UTC(2026, 0, index + 1)), name));
      await storage.write(`seed/${name}.fit`, Buffer.from(crypto.getRandomValues(new Uint8Array(4000))));
    }
    await db.updateTable('upload').set({ byte_size: 4000 }).where('user_id', '=', user.id).execute();

    const created = await sut.create(user, { scope: DataExportScope.User });
    // Parts far smaller than an activity, so each folder needs a part of its own.
    await db.updateTable('data_export').set({ part_size_limit: 3000 }).where('id', '=', created.id).execute();
    const passes = await build();

    const { exported, files, parts } = await download(user, created.id);
    expect(passes).toBe(exported.parts.length);
    expect(exported.parts.length).toBeGreaterThanOrEqual(4);
    verifyChecksums(files);
    for (const id of ids) {
      const short = id.replaceAll('-', '').slice(0, 8);
      const holding = parts.filter((part) => names(part).some((path) => path.includes(short)));
      expect(holding, `activity ${id} spans parts`).toHaveLength(1);
    }
    const manifest = JSON.parse(text(files.get('manifest.json')));
    expect(manifest.parts.map((part: { index: number }) => part.index)).toEqual(
      exported.parts.map((part) => part.index),
    );
    expect(queued).toHaveLength(0);
    // The staging indexes are gone once the manifest is written.
    const left = await storage.list(`exports/${created.id}/`);
    expect(left.objects.filter((object) => object.path.endsWith('.index.jsonl'))).toEqual([]);
    const finished = await repository.get(created.id);
    expect(finished?.cursor).toEqual({ section: 'done' });
  });

  it('ends a pass that has run too long and goes on where it stopped', async () => {
    const { sut, repository, build, download } = setup();
    const { factory, user } = await seedUser();
    const ids: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      ids.push(await factory.newActivity(user.id, new Date(Date.UTC(2026, 0, index + 1)), `Run ${index}`));
    }
    const created = await sut.create(user, { scope: DataExportScope.User });
    slowDown(repository as never, 'listActivityPage');
    const passes = await build();

    const { exported, files, parts } = await download(user, created.id);
    // The first part holds the profile and the rest one activity each, though they would all fit in one.
    expect(passes).toBe(4);
    expect(parts).toHaveLength(4);
    expect(exported.progress).toMatchObject({ activities: 3 });
    verifyChecksums(files);
    for (const [index, id] of ids.entries()) {
      const short = id.replaceAll('-', '').slice(0, 8);
      expect(parts.map((part) => names(part).some((path) => path.includes(short)))).toEqual(
        parts.map((_, part) => part === index + 1),
      );
    }
  });

  it('writes the database in one pass however long it takes, and then the files over several', async () => {
    const { sut, storage, repository, build, download } = setup();
    const admin = await createMediumFactory(db).newUser({ role: UserRole.Admin });
    const stored = ['aa', 'bb', 'cc'].map((name) => storage.buildPath(admin.id, name.repeat(32), '.fit'));
    for (const path of stored) {
      await storage.write(path, Buffer.from(path));
    }
    const created = await sut.create(admin, { scope: DataExportScope.Server });
    slowDown(repository as never, 'getLastMigration');
    slowDown(storage as never, 'list');
    await build();

    const { files, parts } = await download(admin, created.id);
    expect(parts.length).toBeGreaterThanOrEqual(4);
    expect(names(parts[0]!)).toContain('kondis-server-export/database/_schema.json');
    expect(names(parts[0]!).filter((path) => path.includes('/files/'))).toEqual([]);
    verifyChecksums(files);
    for (const path of stored) {
      expect(text(files.get(`files/${path}`))).toBe(path);
    }
  });

  it.each([0, 49, 50, 51, 100])('reads every row of a table once with %i rows', async (count) => {
    const { repository } = setup();
    const { factory, user } = await seedUser();
    const activityId = await factory.newActivity(user.id, new Date('2026-06-01T10:00:00Z'), 'Ride', [], null);
    await sql`
      INSERT INTO activity_stream (activity_id, type, data)
      SELECT ${activityId}, 'stream ' || n, ARRAY[n, 0.1] FROM generate_series(1, ${sql.lit(count)}) AS n
    `.execute(db);
    const tables = await repository.listTables();
    const table = tables.find(({ name }) => name === 'activity_stream')!;
    const rows = await repository.inSnapshot(async (executor) => {
      const read: string[] = [];
      for await (const page of repository.readTable(table, executor)) {
        expect(page.length).toBeLessThanOrEqual(50);
        read.push(...page);
      }
      // The cursor is closed, so the same transaction can read another table.
      for await (const page of repository.readTable(table, executor)) {
        expect(read).toEqual(expect.arrayContaining(page));
      }
      return read;
    });
    expect(rows.map((row) => JSON.parse(row).data[0]).toSorted((a, b) => a - b)).toEqual(
      Array.from({ length: count }, (_, index) => index + 1),
    );
  });

  it('exports the whole server for an admin, from one database snapshot', async () => {
    const { sut, storage, build, download } = setup();
    const factory = createMediumFactory(db);
    const admin = await factory.newUser({ role: UserRole.Admin, password_hash: 'admin-hash' });
    const { user } = await seedUser();
    const activityId = await factory.newActivity(user.id, new Date('2026-06-01T10:00:00Z'), 'Ride', [
      { type: StreamType.Time, data: [0, 1] },
    ]);
    const stored = storage.buildPath(user.id, 'ab'.repeat(32), '.fit');
    await storage.write(stored, Buffer.from('fit bytes'));
    await storage.write('temporary/leftover.fit', Buffer.from('not exported'));

    await expect(sut.create(user, { scope: DataExportScope.Server })).rejects.toThrow('Only admins');
    const created = await sut.create(admin, { scope: DataExportScope.Server, partSize: GIBIBYTE });
    await build();

    const { files } = await download(admin, created.id);
    verifyChecksums(files);
    const schema = JSON.parse(text(files.get('database/_schema.json')));
    expect(schema.last_migration).toBe(await latestMigration());
    const tables = new Map<string, { rows: number; files: string[] }>(
      schema.tables.map((table: { name: string; rows: number; files: string[] }) => [table.name, table]),
    );
    const userCount = await db
      .selectFrom('user')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .executeTakeFirstOrThrow();
    expect(tables.get('user')?.rows).toBe(Number(userCount.count));
    expect(schema.excluded.map((table: { name: string }) => table.name)).toContain('auth_session');

    const users = text(files.get('database/user/00001.jsonl'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(users.find((row) => row.id === admin.id)).toMatchObject({ password_hash: 'admin-hash' });
    const [activity] = text(files.get('database/activity/00001.jsonl'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(activity).toMatchObject({ id: activityId, name: 'Ride' });
    // What PostgreSQL works out from the track is left for it to work out again on restore.
    for (const derived of ['route_embedding', 'route_start', 'route_end', 'route_length', 'route_shape']) {
      expect(activity).not.toHaveProperty(derived);
    }

    expect(text(files.get(`files/${stored}`))).toBe('fit bytes');
    expect(files.has('files/temporary/leftover.fit')).toBe(false);
    expect(JSON.parse(text(files.get('manifest.json')))).toMatchObject({ format: 'kondis-server-export' });

    // Only admins see server exports.
    await expect(sut.list(user)).resolves.toEqual([]);
    await expect(sut.list(admin)).resolves.toHaveLength(1);
  });

  it('restores a server export into an empty database', async () => {
    const { sut, build, download, extract } = setup();
    const factory = createMediumFactory(db);
    const admin = await factory.newUser({ role: UserRole.Admin });
    const { user, friend } = await seedUser();
    const activityId = await factory.newActivity(user.id, new Date('2026-06-01T10:00:00Z'), 'Ride', [
      { type: StreamType.Time, data: [0, 1, 2] },
      { type: StreamType.Latitude, data: [59.3, 59.31, 59.32] },
      { type: StreamType.Longitude, data: [18, 18.01, 18.02] },
    ]);
    await db
      .insertInto('activity_comment')
      // U+2028 and U+2029 are line ends to some readers, but not in JSON Lines.
      .values({
        activity_id: activityId,
        user_id: friend.id,
        body: 'Wow\n"quoted" \\ \u{2028} \u{2029} \u{1} \u{E5} \u{1F3C3}',
      })
      .execute();
    await sql`
      INSERT INTO activity_stream (activity_id, type, data)
      VALUES (${activityId}, 'edge', ARRAY[0.1, 1e-300, 1.7976931348623157e308, 5e-324, NULL, 'NaN', '-Infinity'])
    `.execute(db);
    const created = await sut.create(admin, { scope: DataExportScope.Server });
    await build();
    const { parts } = await download(admin, created.id);
    const directory = await extract(parts);

    const name = `kondis_restore_${crypto.randomUUID().replaceAll('-', '')}`;
    await sql`CREATE DATABASE ${sql.id(name)}`.execute(db);
    const restored = createDatabase({ ...getTestDatabaseConfig(), database: name });
    try {
      const messages: string[] = [];
      const result = await restoreServerExport(restored, new DatabaseRepository(restored), directory, (message) => {
        messages.push(message);
      });
      expect(result.lastMigration).toBe(await latestMigration());

      const compare = async (table: string) => {
        const query = (executor: typeof db) =>
          sql<{ row: unknown }>`SELECT to_jsonb(t) AS row FROM ${sql.table(table)} AS t ORDER BY 1::text`.execute(
            executor,
          );
        const [copy, source] = await Promise.all([query(restored), query(db)]);
        expect(sortedRows(copy.rows), table).toEqual(sortedRows(source.rows));
      };
      for (const [table, policy] of Object.entries(SERVER_EXPORT_TABLES)) {
        if (policy === 'include') {
          await compare(table);
        }
      }
      // The generated route embedding is computed again from the restored track.
      const embedding = await restored
        .selectFrom('activity')
        .select('route_embedding')
        .where('id', '=', activityId)
        .executeTakeFirstOrThrow();
      const original = await db
        .selectFrom('activity')
        .select('route_embedding')
        .where('id', '=', activityId)
        .executeTakeFirstOrThrow();
      expect(embedding.route_embedding).toEqual(original.route_embedding);

      // A second restore is refused: the database is no longer empty.
      await expect(
        restoreServerExport(restored, new DatabaseRepository(restored), directory, () => {}),
      ).rejects.toThrow('already has accounts');
    } finally {
      await restored.destroy();
      // Not WITH (FORCE): the pool's connections may still be closing, and one that is cut off throws outside the test.
      // PostgreSQL waits up to five seconds for them.
      await sql`DROP DATABASE IF EXISTS ${sql.id(name)}`.execute(db);
    }
  });

  it('refuses to restore a damaged export', async () => {
    const { sut, build, download, extract } = setup();
    const admin = await createMediumFactory(db).newUser({ role: UserRole.Admin });
    const created = await sut.create(admin, { scope: DataExportScope.Server });
    await build();
    const { parts } = await download(admin, created.id);
    const directory = await extract(parts);
    await writeFile(join(directory, 'kondis-server-export/database/user/00001.jsonl'), '{}\n');

    await expect(restoreServerExport(db, new DatabaseRepository(db), directory, () => {})).rejects.toThrow(
      'does not match its checksum',
    );
  });

  it('has an export policy for exactly the tables the migrations create', async () => {
    const tables = await new ExportRepository(db).listTables();
    expect(tables.map((table) => table.name).toSorted()).toEqual(Object.keys(SERVER_EXPORT_TABLES).toSorted());
    // A json value keeps the line ends it was written with, which would split its row in a JSON Lines file.
    expect(tables.flatMap((table) => table.columns).filter((column) => column.type === 'json')).toEqual([]);
  });

  it('deletes expired exports with their parts', async () => {
    const { sut, storage, build } = setup();
    const { user } = await seedUser();
    const created = await sut.create(user, { scope: DataExportScope.User });
    await build();
    const before = await storage.list(`exports/${created.id}/`);
    expect(before.objects.length).toBeGreaterThan(0);

    await db
      .updateTable('data_export')
      .set({ expires_at: new Date(Date.now() - 1000) })
      .execute();
    await expect(sut.handleCleanup()).resolves.toBe(JobStatus.Success);

    await expect(sut.get(user, created.id)).rejects.toThrow('Export not found');
    const after = await storage.list(`exports/${created.id}/`);
    expect(after.objects).toEqual([]);
  });

  it('looks for files of exports that no longer exist once a day', async () => {
    const { sut, storage, stored } = setup();
    const { user } = await seedUser();
    const kept = await sut.create(user, { scope: DataExportScope.User });
    const orphan = `exports/${crypto.randomUUID()}/part-001/000000.chunk`;
    const own = `exports/${kept.id}/part-001/000000.chunk`;
    await storage.write(orphan, Buffer.from('x'));
    await storage.write(own, Buffer.from('x'));
    const list = vi.spyOn(storage, 'list');
    vi.useFakeTimers({ toFake: ['Date'] });

    vi.setSystemTime(new Date('2026-12-25T05:30:00Z'));
    await sut.handleCleanup();
    expect(list).not.toHaveBeenCalled();
    expect(await stored(orphan)).toHaveLength(1);

    vi.setSystemTime(new Date('2026-12-25T04:30:00Z'));
    await sut.handleCleanup();
    expect(await stored(orphan)).toEqual([]);
    expect(await stored(own)).toHaveLength(1);
  });

  it.each([
    { when: 'its only pass', slow: false },
    { when: 'a pass that others would follow', slow: true },
  ])('leaves nothing behind when an export is deleted during $when', async ({ slow }) => {
    const { sut, storage, stored, repository, build } = setup();
    const { factory, user } = await seedUser();
    await factory.newActivity(user.id, new Date(Date.UTC(2026, 0, 1)), 'Run');
    const created = await sut.create(user, { scope: DataExportScope.User });
    if (slow) {
      slowDown(repository as never, 'listActivityPage');
    }
    const write = storage.write.bind(storage);
    let deleted = false;
    vi.spyOn(storage, 'write').mockImplementation(async (path, contents) => {
      if (!deleted) {
        deleted = true;
        await sut.delete(user, created.id);
      }
      await write(path, contents);
    });

    await expect(build()).resolves.toBe(1);
    expect(deleted).toBe(true);
    expect(await stored(`exports/${created.id}/`)).toEqual([]);
  });

  it('removes what a cut-off pass of a deleted export wrote, and keeps every other export', async () => {
    const { sut, storage, stored, build } = setup();
    const { user, friend } = await seedUser();
    const finished = await sut.create(user, { scope: DataExportScope.User });
    await build();
    const failed = await sut.create(friend, { scope: DataExportScope.User });
    await storage.write(`exports/${failed.id}/part-001/000000.chunk`, Buffer.from('x'));
    await db.updateTable('data_export').set({ status: DataExportStatus.Failed }).where('id', '=', failed.id).execute();
    const gone = crypto.randomUUID();
    const kept = await stored('exports/');
    // More than one page of files.
    const paths = Array.from({ length: 1001 }, (_, chunk) => exportChunkPath(gone, 1, chunk));
    await Promise.all(paths.map((path) => storage.write(path, Buffer.from('x'))));

    for (const exportId of [finished.id, failed.id, gone]) {
      await expect(sut.handleBuild({ exportId, pass: 1 })).resolves.toBe(JobStatus.Skipped);
    }
    expect(await stored('exports/')).toEqual(kept);
  });

  it('deletes nothing when it cannot find out whether the export is gone', async () => {
    const { sut, storage, stored, repository, build } = setup();
    const { user } = await seedUser();
    const created = await sut.create(user, { scope: DataExportScope.User });
    await build();
    const before = await stored(`exports/${created.id}/`);
    const remove = vi.spyOn(storage, 'delete');

    // An id that could name another folder is refused by the database.
    await expect(sut.handleBuild({ exportId: '../activities', pass: 0 })).rejects.toThrow('uuid');
    vi.spyOn(repository, 'get').mockRejectedValue(new Error('Connection terminated'));
    await expect(sut.handleBuild({ exportId: created.id, pass: 0 })).rejects.toThrow('Connection terminated');
    vi.spyOn(repository, 'markRunning').mockRejectedValue(new Error('Connection terminated'));
    await expect(sut.handleBuild({ exportId: created.id, pass: 0 })).rejects.toThrow('Connection terminated');

    expect(remove).not.toHaveBeenCalled();
    expect(await stored(`exports/${created.id}/`)).toEqual(before);
  });
});
