import { Effect } from 'effect';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { runEffect } from 'src/effect';
import { JobName, JobStatus, QueueName, TakeoutImportItemKind } from 'src/enum';
import { JobError } from 'src/errors';
import type { JobHandlers } from 'src/jobs/job-handler';
import { NoopRealtimeRepository } from 'src/repositories/noop-realtime.repository';
import { PostgresJobRepository } from 'src/repositories/postgres-job.repository';
import { TakeoutRepository } from 'src/repositories/takeout.repository';
import { UploadRepository } from 'src/repositories/upload.repository';
import { JobService } from 'src/services/job.service';
import { PostgresJobService } from 'src/services/postgres-job.service';
import type { KondisDatabase } from 'src/types';
import type { JobItem } from 'src/types/jobs';

import { createMediumFactory } from 'test/medium.factory';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';
import { newServiceDeps } from 'test/utils';

const PARSE_ERROR =
  "Kondis could not finish reading this file after several tries. It may be too large for the server's memory.";

const parse = (id: string, item: { takeoutImportId?: string; takeoutItemKey?: string } = {}): JobItem => ({
  name: JobName.ActivityParse,
  data: { id, ...item },
});

const expectWaits = (actual: number[], expected: number[]) => {
  expect(actual).toHaveLength(expected.length);
  for (const [index, seconds] of expected.entries()) {
    expect(Math.abs(actual[index] - seconds)).toBeLessThanOrEqual(2);
  }
};

describe('jobs whose server died', () => {
  let db: KondisDatabase;
  let jobs: PostgresJobRepository;
  let uploads: UploadRepository;
  let takeout: TakeoutRepository;
  let userId: string;

  const createService = (handlers: JobHandlers = {}) => {
    const realtime = new NoopRealtimeRepository();
    const service = new JobService(newServiceDeps({ jobRepository: jobs, eventRepository: realtime }), handlers);
    return new PostgresJobService(jobs, service.execute.bind(service), {
      hasHandler: service.hasHandler.bind(service),
      realtime,
      takeout,
      uploads,
    });
  };

  const newUpload = async (status: 'pending' | 'parsed' = 'pending') => {
    const id = crypto.randomUUID();
    await uploads.create({
      id,
      checksum: id,
      original_name: 'activity.gpx',
      byte_size: 10,
      storage_path: `activities/${id}.gpx`,
      user_id: userId,
      status,
    });
    return id;
  };

  const makeReady = () => sql`UPDATE background_job SET start_after = now() WHERE state = 'retry'`.execute(db);

  const claimAll = async (leaseSeconds = 300) => {
    for (const queue of Object.values(QueueName)) {
      await jobs.claimNextJobs(queue, 100, undefined, leaseSeconds);
    }
  };

  const findLost = async () => {
    await sql`UPDATE background_job SET lease_expires_at = now() WHERE state = 'active'`.execute(db);
    await runEffect(createService().reclaimStaleJobs());
  };

  // Every job that may start does, and the server dies before any of them ends.
  const crash = async () => {
    await claimAll();
    await findLost();
  };

  const crashes = async (times: number) => {
    for (let i = 0; i < times; i += 1) {
      await makeReady();
      await crash();
    }
  };

  // How long the lost jobs wait before they start again, the shortest wait first.
  const waits = async (...names: JobName[]) => {
    const { rows } = await sql<{ seconds: number }>`
      SELECT round(extract(epoch FROM start_after - now()))::int AS seconds
      FROM background_job WHERE state = 'retry' AND name = ANY(${sql.val(names)}::text[]) ORDER BY start_after
    `.execute(db);
    return rows.map(({ seconds }) => seconds);
  };

  const states = () => db.selectFrom('background_job').select(['name', 'state']).orderBy('name').execute();

  beforeAll(() => {
    db = createMediumTestDatabase();
    jobs = new PostgresJobRepository(db, true);
    uploads = new UploadRepository(db);
    takeout = new TakeoutRepository(db);
  });

  beforeEach(async () => {
    await resetMediumTestDatabase(db);
    const user = await createMediumFactory(db).newUser();
    userId = user.id;
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it('start again at once after one restart, however many were running', async () => {
    const running: JobItem[] = [
      { name: JobName.ActivityUpload, data: { originalName: 'a.gpx', storagePath: 'temporary/a' } },
      { name: JobName.ActivityUpload, data: { originalName: 'b.gpx', storagePath: 'temporary/b' } },
      { name: JobName.ActivityBestEffortCompute, data: { id: crypto.randomUUID() } },
      { name: JobName.ActivityDelete, data: { id: crypto.randomUUID() } },
    ];
    for (let i = 0; i < 6; i += 1) {
      running.push(parse(await newUpload()));
    }
    await jobs.queueAll(running);

    await crash();

    expectWaits(
      await waits(...running.map(({ name }) => name)),
      running.map(() => 5),
    );
  });

  it('start a minute apart if they are parses lost twice in a row, and no other job waits for them', async () => {
    const ids = [await newUpload(), await newUpload(), await newUpload()];
    await jobs.queueAll([
      ...ids.map((id) => parse(id)),
      { name: JobName.ActivityUpload, data: { originalName: 'a.gpx', storagePath: 'temporary/a' } },
    ]);

    await crashes(2);

    expectWaits(await waits(JobName.ActivityParse), [60, 120, 180]);
    expectWaits(await waits(JobName.ActivityUpload), [10]);
  });

  it.each([300, 120])(
    'keep that distance when they are found in different minutes, with a lease of %i s',
    async (s) => {
      const ids = [await newUpload(), await newUpload(), await newUpload()];
      await jobs.queueAll(ids.map((id) => parse(id)));
      await crashes(1);
      await makeReady();
      await claimAll(s);
      // A lease is renewed at its own time, so the leases of one crash do not end together.
      await sql`
      UPDATE background_job SET lease_expires_at = now() WHERE payload -> 'data' ->> 'id' <> ${ids[2]}
    `.execute(db);
      await runEffect(createService().reclaimStaleJobs());
      expectWaits(await waits(JobName.ActivityParse), [60, 120]);

      await findLost();

      expectWaits(await waits(JobName.ActivityParse), [60, 120, 180]);
    },
  );

  it('are given up at the third loss in a row if they are parses, and at the fourth otherwise', async () => {
    const id = await newUpload();
    await jobs.queueAll([
      parse(id),
      { name: JobName.ActivityUpload, data: { originalName: 'a.gpx', storagePath: 'temporary/a' } },
    ]);

    await crashes(2);
    await expect(uploads.getById(id)).resolves.toMatchObject({ status: 'pending', error: null });
    await crashes(1);

    await expect(states()).resolves.toEqual([
      { name: JobName.ActivityParse, state: 'failed' },
      { name: JobName.ActivityUpload, state: 'retry' },
    ]);
    await expect(uploads.getById(id)).resolves.toMatchObject({ status: 'failed', error: PARSE_ERROR });

    await crashes(1);
    await expect(states()).resolves.toMatchObject([{ state: 'failed' }, { state: 'failed' }]);
  });

  it('count from the start again after a failure of their own', async () => {
    const id = await newUpload();
    await jobs.queue(parse(id));
    await crashes(1);
    await makeReady();
    const failing = createService({
      [JobName.ActivityParse]: () => Effect.fail(new JobError({ message: 'connection terminated' })),
    });
    await runEffect(failing.runQueue(QueueName.ActivityParsing, { lingerMs: 0 }));

    await crashes(1);

    // The second loss, but the first since the failure: the ordinary delay, not the minute of a parse lost twice.
    expectWaits(await waits(JobName.ActivityParse), [20]);
    await expect(uploads.getById(id)).resolves.toMatchObject({ status: 'pending' });
  });

  it('show only their error in the job history, and nothing of the count once they succeed', async () => {
    await jobs.queue(parse(await newUpload()));
    await crashes(2);
    await expect(jobs.getJobHistory(1)).resolves.toMatchObject({
      jobs: [{ status: 'queued', attempt: 3, error: 'Recovered after an expired job lease' }],
    });

    await makeReady();
    const succeeding = createService({ [JobName.ActivityParse]: () => Effect.succeed(JobStatus.Success) });
    await runEffect(succeeding.runQueue(QueueName.ActivityParsing, { lingerMs: 0 }));

    await expect(jobs.getJobHistory(1)).resolves.toMatchObject({ jobs: [{ status: 'succeeded', error: null }] });
    await expect(jobs.getProcessingResults()).resolves.toMatchObject([{ output: { status: JobStatus.Success } }]);
  });

  it('leave an upload alone that was read before, when parsing it again is given up', async () => {
    const id = await newUpload('parsed');
    await jobs.queue(parse(id));

    await crashes(3);

    await expect(jobs.getJobCounts(QueueName.ActivityParsing)).resolves.toMatchObject({ failed: 1, queued: 0 });
    await expect(uploads.getById(id)).resolves.toMatchObject({ status: 'parsed', error: null });
  });

  it('fail the request of an upload that is given up', async () => {
    const uploadRequestId = crypto.randomUUID();
    await uploads.createRequest({
      id: uploadRequestId,
      user_id: userId,
      original_name: 'a.gpx',
      byte_size: 10,
      source: 'web',
    });
    await jobs.queue({
      name: JobName.ActivityUpload,
      data: { originalName: 'a.gpx', storagePath: 'temporary/a', uploadRequestId },
    });

    await crashes(3);
    await expect(uploads.getRequest(uploadRequestId, userId)).resolves.toMatchObject({ status: 'queued' });
    await crashes(1);

    await expect(uploads.getRequest(uploadRequestId, userId)).resolves.toMatchObject({
      status: 'failed',
      error: 'Kondis could not finish adding this file after several tries. Try to add it again.',
    });
  });

  it('end the import item of a parse that is given up, so the import finishes', async () => {
    const importId = crypto.randomUUID();
    await db.insertInto('takeout_import').values({ id: importId, user_id: userId }).execute();
    await takeout.registerItems(importId, userId, [
      { itemKey: 'a', kind: TakeoutImportItemKind.Activity, metadata: {} },
    ]);
    await takeout.beginItem(importId, userId, 'a', TakeoutImportItemKind.Activity);
    await takeout.finalize(importId, userId);
    const id = await newUpload();
    await jobs.queue(parse(id, { takeoutImportId: importId, takeoutItemKey: 'a' }));

    await crashes(3);

    await expect(takeout.get(importId, userId)).resolves.toMatchObject({ status: 'completed', failed: 1 });
    await expect(
      db.selectFrom('takeout_import_item').select(['status', 'error']).executeTakeFirstOrThrow(),
    ).resolves.toEqual({ status: 'failed', error: PARSE_ERROR });
  });
});
