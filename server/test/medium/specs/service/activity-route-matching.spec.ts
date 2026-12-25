import { type ControlledTransaction, sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { DB } from 'src/db/schema';
import { promiseService, type PromiseService } from 'src/effect';
import { ActivityType, JobName, JobStatus, QueueName, StreamType } from 'src/enum';
import { ActivityRepository } from 'src/repositories/activity.repository';
import { DatabaseRepository } from 'src/repositories/database.repository';
import { NoopRealtimeRepository } from 'src/repositories/noop-realtime.repository';
import { PostgresJobRepository } from 'src/repositories/postgres-job.repository';
import { ActivityService } from 'src/services/activity.service';
import type { ActivityStreamInput, KondisDatabase } from 'src/types';

import { createMediumFactory } from 'test/medium.factory';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';
import { newServiceDeps } from 'test/utils';

const TRACK: ActivityStreamInput[] = [
  { type: StreamType.Latitude, data: Array.from({ length: 40 }, (_, index) => 57.7 + index * 0.001) },
  { type: StreamType.Longitude, data: Array.from({ length: 40 }, () => 12.47) },
];

const EDITS = [
  { change: 'sport', input: { sport: ActivityType.Ride } },
  { change: 'ranking exclusion', input: { excludeFromRankings: true } },
];

// Matching locks its activities in id order once it has compared their routes. Each test holds the first of them, so
// that matching stops there, and edits the last.
describe('editing an activity while routes are matched', () => {
  let db: KondisDatabase;
  let jobs: PostgresJobRepository;
  let sut: PromiseService<ActivityService>;
  let userId: string;
  let held: string;
  let other: string;
  let edited: string;
  let hold: ControlledTransaction<DB>;

  beforeAll(() => {
    db = createMediumTestDatabase();
    jobs = new PostgresJobRepository(db, true);
    sut = promiseService(
      new ActivityService(
        newServiceDeps({
          activityRepository: new ActivityRepository(db),
          databaseRepository: new DatabaseRepository(db),
          eventRepository: new NoopRealtimeRepository(),
          jobRepository: jobs,
        }),
      ),
    );
  });

  beforeEach(async () => {
    await resetMediumTestDatabase(db);
    const factory = createMediumFactory(db);
    ({ id: userId } = await factory.newUser());
    const ids: string[] = [];
    for (const day of [1, 2, 3]) {
      ids.push(await factory.newActivity(userId, new Date(Date.UTC(2026, 11, day, 6)), `Run ${day}`, TRACK));
    }
    [held, other, edited] = ids.toSorted();
    await expect(matchesOf(edited)).resolves.toEqual([held, other, edited]);

    hold = await db.startTransaction().execute();
    await hold.selectFrom('activity').select('id').where('id', '=', held).forUpdate().execute();
  });

  afterEach(async () => {
    // Left open only by a test that failed.
    if (!hold.isCommitted) {
      await hold.rollback().execute();
    }
  });

  afterAll(async () => {
    await db?.destroy();
  });

  const matchesOf = async (id: string) => {
    const rows = await db
      .selectFrom('activity_route_match')
      .select('matched_activity_id')
      .where('activity_id', '=', id)
      .orderBy('matched_activity_id')
      .execute();
    return rows.map((row) => row.matched_activity_id);
  };

  const countBlocked = async () => {
    const { rows } = await sql<{ blocked: number }>`
      SELECT count(*)::int AS blocked FROM pg_stat_activity
      WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0
    `.execute(db);
    return rows[0].blocked;
  };

  /**
  Runs what waits to be matched, which has to be the edited activity and nothing else, and checks that it now matches
  no other.
  */
  const expectMatchedAgain = async () => {
    await expect(jobs.takeQueued(JobName.ActivityRouteMatchCompute)).resolves.toEqual([{ id: edited }]);
    await sut.handleActivityRouteMatchCompute({ id: edited });
    const matches = await matchesOf(edited);
    expect(matches.filter((id) => id !== edited)).toEqual([]);
    await expect(matchesOf(other)).resolves.toEqual([held, other]);
  };

  it.each(EDITS)('keeps a change of $change when the job of another activity took over its own', async ({ input }) => {
    await jobs.queue({ name: JobName.ActivityRouteMatchCompute, data: { id: edited } });
    const matching = sut.handleActivityRouteMatchCompute({ id: other });
    await expect.poll(countBlocked).toBe(1);

    let answered = false;
    const edit = sut.updateById(edited, userId, input).finally(() => (answered = true));
    // The edit should be done before the matching is. One that waits for it is let go on, to see how both end.
    await expect.poll(async () => answered || (await countBlocked()) === 2).toBe(true);
    await hold.commit().execute();

    await expect(Promise.allSettled([matching, edit])).resolves.toMatchObject([
      { status: 'fulfilled', value: JobStatus.Success },
      { status: 'fulfilled', value: { id: edited } },
    ]);
    await expectMatchedAgain();
  });

  it.each(EDITS)('matches again after a change of $change while its own job runs', async ({ input }) => {
    await jobs.queue({ name: JobName.ActivityRouteMatchCompute, data: { id: edited } });
    const [job] = await jobs.claimNextJobs(QueueName.ActivityEnrichment, 1);
    const matching = sut.handleActivityRouteMatchCompute({ id: edited });
    await expect.poll(countBlocked).toBe(1);

    await sut.updateById(edited, userId, input);
    await hold.commit().execute();
    await expect(matching).resolves.toBe(JobStatus.Success);
    await jobs.complete(job, JobStatus.Success);

    await expectMatchedAgain();
  });
});
