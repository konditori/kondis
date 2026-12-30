import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { type ControlledTransaction, sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthenticatedUser } from 'src/auth';
import { UNRANKED } from 'src/constants';
import type { DB } from 'src/db/schema';
import type { DirectActivityCreateDto } from 'src/dtos/activity.dto';
import type { PromiseService } from 'src/effect';
import { ActivityType, JobName, JobStatus, QueueName, StreamType } from 'src/enum';
import { ActivityRepository } from 'src/repositories/activity.repository';
import { PgBossJobRepository } from 'src/repositories/node/pgboss-job.repository';
import { UploadRepository } from 'src/repositories/upload.repository';
import { ActivityService } from 'src/services/activity.service';
import type { KondisDatabase } from 'src/types';

import { createMediumFactory } from 'test/medium.factory';
import { createTestApp, type TestApp } from 'test/medium/test-app';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';

const SEEDS = [1, 2, 3];
const ROUNDS = 12;
// Runs and rides share some types of effort, such as 10k, which are ranked apart. Yoga has none.
const SPORTS = [ActivityType.Run, ActivityType.Run, ActivityType.TrailRun, ActivityType.Ride, ActivityType.Yoga];
const GPX_TRACK = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1"><trk><type>running</type><trkseg>
${Array.from({ length: 30 }, (_, i) => `<trkpt lat="${57.7 + i * 0.001}" lon="12.47"><time>${new Date(Date.UTC(2024, 4, 1, 8, 0, i * 30)).toISOString()}</time></trkpt>`).join('\n')}
</trkseg></trk></gpx>`;

const seededRandom = (seed: number) => {
  let state = seed;
  // The generator of the C standard's example: weak, but the same on every machine.
  const next = () => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return ((state >>> 16) & 0x7f_ff) / 0x80_00;
  };
  return {
    chance: (probability: number) => next() < probability,
    int: (from: number, to: number) => from + Math.floor(next() * (to - from + 1)),
    pick: <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)],
  };
};
type Random = ReturnType<typeof seededRandom>;

// Few enough paces, distances and dates that equal efforts and shared years are common.
const randomStart = (random: Random) =>
  new Date(Date.UTC(random.int(2022, 2024), random.pick([0, 5, 11]), random.pick([1, 31]), random.pick([0, 12, 23])));

const randomActivity = (random: Random): DirectActivityCreateDto => {
  const distance = random.pick([300, 900, 3000, 6000, 11_000, 22_000, 45_000]);
  const elapsedTime = Math.round((distance * random.pick([120, 240, 240, 300])) / 1000);
  return {
    sport: random.pick(SPORTS),
    name: 'before',
    description: null,
    tags: [],
    startedAt: randomStart(random).toISOString(),
    timezoneOffsetMinutes: random.pick([null, 0, 120]),
    metrics: {
      elapsedTime,
      movingTime: elapsedTime,
      distance,
      elevationGain: random.pick([null, 50, 100]),
      elevationLoss: null,
      avgSpeed: null,
      maxSpeed: null,
      avgHr: null,
      maxHr: null,
      avgCadence: null,
      maxCadence: null,
      avgPower: null,
      maxPower: null,
      normalizedPower: null,
      calories: null,
    },
    streams: [
      { type: StreamType.Distance, data: [0, distance] },
      { type: StreamType.Time, data: [0, elapsedTime] },
    ],
    laps: [],
  };
};

const run = (elapsedTime: number): DirectActivityCreateDto => {
  const activity = randomActivity(seededRandom(1));
  return {
    ...activity,
    sport: ActivityType.Run,
    metrics: { ...activity.metrics, distance: 11_000, elapsedTime, movingTime: elapsedTime },
    streams: [
      { type: StreamType.Distance, data: [0, 11_000] },
      { type: StreamType.Time, data: [0, elapsedTime] },
    ],
  };
};

/**
Resolves when that many queries wait for a lock of another transaction.
*/
const waitForBlocked = (db: KondisDatabase, count: number) =>
  expect
    .poll(async () => {
      const { rows } = await sql<{ blocked: number }>`
        SELECT count(*)::int AS blocked FROM pg_stat_activity
        WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0
      `.execute(db);
      return rows[0].blocked;
    })
    .toBe(count);

/**
Runs the last step of a transaction and commits it, or rolls it back when that step fails.
*/
const finish = async (transaction: ControlledTransaction<DB>, lastStep: Promise<unknown>) => {
  try {
    await lastStep;
  } catch (error) {
    await transaction.rollback().execute();
    throw error;
  }
  await transaction.commit().execute();
};

describe('best-effort ranking', () => {
  let testApp: TestApp;
  let db: KondisDatabase;
  let activities: ActivityRepository;
  let uploads: UploadRepository;
  let jobs: PgBossJobRepository;
  let sut: PromiseService<ActivityService>;
  let users: AuthenticatedUser[];

  beforeAll(async () => {
    db = createMediumTestDatabase();
    testApp = await createTestApp();
    activities = testApp.get(ActivityRepository);
    uploads = testApp.get(UploadRepository);
    jobs = testApp.get(PgBossJobRepository);
    sut = testApp.get(ActivityService);
  });

  beforeEach(async () => {
    await resetMediumTestDatabase(db, jobs);
    const factory = createMediumFactory(db);
    users = [await factory.newUser(), await factory.newUser()];
  });

  afterAll(async () => {
    await testApp?.destroy();
    await db?.destroy();
  });

  const storedEfforts = () =>
    db.selectFrom('activity_best_effort').selectAll().orderBy('activity_id').orderBy('type').execute();

  type Effort = Awaited<ReturnType<typeof storedEfforts>>[number];

  // A ranking writes only what changed, and this makes that every effort.
  const forgetRanks = () =>
    db.updateTable('activity_best_effort').set({ overall_rank: UNRANKED, year_rank: UNRANKED }).execute();

  const lockEffort = async (id: string, type: Effort['type']) => {
    const transaction = await db.startTransaction().execute();
    await transaction
      .selectFrom('activity_best_effort')
      .select('type')
      .where('activity_id', '=', id)
      .where('type', '=', type)
      .forUpdate()
      .execute();
    return transaction;
  };

  /**
  The stored efforts with the years and ranks they should have, worked out here from nothing but their values.
  */
  const rankedAnew = async (): Promise<Effort[]> => {
    const owners = await db
      .selectFrom('activity')
      .select(['id', 'user_id', 'sport', 'started_at', 'timezone_offset_minutes', 'exclude_from_rankings'])
      .execute();
    const activityOf = new Map(owners.map((activity) => [activity.id, activity]));
    const stored = await storedEfforts();
    const efforts = stored.map((effort) => {
      const activity = activityOf.get(effort.activity_id)!;
      const localStart = new Date(activity.started_at).getTime() + (activity.timezone_offset_minutes ?? 0) * 60_000;
      const running = [ActivityType.Run, ActivityType.TrailRun, ActivityType.VirtualRun].includes(activity.sport);
      return {
        effort: { ...effort, year: new Date(localStart).getUTCFullYear() },
        excluded: activity.exclude_from_rankings,
        group: `${activity.user_id} ${running} ${effort.type}`,
        score: effort.value_kind === 'duration' ? effort.value : -effort.value,
      };
    });
    const ranks = (keyOf: (ranked: (typeof efforts)[number]) => string) => {
      const result = new Map<Effort, number>();
      const counts = new Map<string, number>();
      const inOrder = efforts
        .filter(({ excluded }) => !excluded)
        .toSorted((a, b) => a.score - b.score || (a.effort.activity_id < b.effort.activity_id ? -1 : 1));
      for (const ranked of inOrder) {
        const rank = (counts.get(keyOf(ranked)) ?? 0) + 1;
        counts.set(keyOf(ranked), rank);
        result.set(ranked.effort, rank);
      }
      return result;
    };
    const overall = ranks(({ group }) => group);
    const yearly = ranks(({ group, effort }) => `${group} ${effort.year}`);
    return efforts.map(({ effort }) => ({
      ...effort,
      overall_rank: overall.get(effort) ?? UNRANKED,
      year_rank: yearly.get(effort) ?? UNRANKED,
    }));
  };

  const createFromFile = async (userId: string) => {
    const name = `${crypto.randomUUID()}.gpx`;
    await writeFile(join(testApp.storageDir, name), GPX_TRACK);
    const upload = await uploads.create({
      checksum: name,
      original_name: name,
      byte_size: GPX_TRACK.length,
      storage_path: name,
      user_id: userId,
    });
    await sut.handleActivityParse({ id: upload.id });
  };

  const add = (random: Random, userId: string) => {
    const activity = randomActivity(random);
    return random.chance(0.8)
      ? sut.createDirectActivity(userId, activity)
      : sut.handleActivityManualCreate({
          id: crypto.randomUUID(),
          userId,
          activitySport: activity.sport,
          startedAt: activity.startedAt,
          elapsedTime: activity.metrics.elapsedTime,
          distance: activity.metrics.distance,
          elevationGain: activity.metrics.elevationGain,
        });
  };

  // An edit as the apps send it: the whole editor, of which some fields differ.
  const edit = (random: Random, id: string, current: { sport: ActivityType; exclude_from_rankings: boolean }) =>
    sut.updateById(id, undefined, {
      name: random.pick(['before', 'after']),
      sport: random.chance(0.4) ? random.pick(SPORTS) : current.sport,
      excludeFromRankings: random.chance(0.4) ? !current.exclude_from_rankings : current.exclude_from_rankings,
      startedAt: random.chance(0.3) ? randomStart(random) : undefined,
      tags: random.chance(0.3) ? ['race'] : [],
    });

  const change = async (random: Random) => {
    const existing = await db
      .selectFrom('activity')
      .innerJoin('upload', 'upload.id', 'activity.upload_id')
      .select(['activity.id', 'activity.sport', 'activity.exclude_from_rankings', 'upload.id as upload_id'])
      .select('upload.storage_path')
      .orderBy('activity.created_at')
      .execute();
    const target = random.pick(existing);
    const action = random.int(1, 10);
    if (action <= 4) {
      await edit(random, target.id, target);
    } else if (action <= 6) {
      await sut.deleteById(target.id);
    } else if (action === 7) {
      const file = existing.find(({ storage_path }) => storage_path !== '');
      if (file) {
        await sut.handleActivityParse({ id: file.upload_id, force: true });
      }
    } else {
      await add(random, random.pick(users).id);
    }
  };

  it.each(SEEDS)(
    'leaves every effort with its right rank after any mix of changes (seed %i)',
    async (seed) => {
      const random = seededRandom(seed);
      const refresh = vi.spyOn(activities, 'refreshBestEffortRankings');
      const analysis = [QueueName.ActivityParsing, QueueName.ActivityEnrichment];
      const seen = { full: 0, onlyAdded: 0 };

      try {
        for (const user of users) {
          await createFromFile(user.id);
          for (let left = 8; left > 0; left -= 1) {
            await add(random, user.id);
          }
        }
        for (let round = 0; round < ROUNDS; round += 1) {
          // The requests of one round are answered by one ranking, whatever mix of them there is.
          await jobs.pause(QueueName.ActivityRanking);
          const onlyAdd = random.chance(0.4);
          for (let left = random.int(1, 4); left > 0; left -= 1) {
            await (onlyAdd ? add(random, random.pick(users).id) : change(random));
          }
          await jobs.waitForQueueCompletion(...analysis);
          refresh.mockClear();
          await jobs.resume(QueueName.ActivityRanking);
          await jobs.waitForQueueCompletion(QueueName.ActivityRanking);
          for (const call of refresh.mock.calls) {
            seen[call[2] ? 'onlyAdded' : 'full'] += 1;
          }

          expect(await storedEfforts(), `after round ${round}`).toEqual(await rankedAnew());
        }
        expect(seen.full).toBeGreaterThan(0);
        expect(seen.onlyAdded).toBeGreaterThan(0);

        // The efforts themselves are those a new computation finds, also where an edit left them in place.
        const efforts = await storedEfforts();
        for (const { id } of await db.selectFrom('activity').select('id').execute()) {
          await activities.recomputeBestEfforts(id);
        }
        await activities.refreshBestEffortRankings();
        await expect(storedEfforts()).resolves.toEqual(efforts);
      } finally {
        refresh.mockRestore();
        await jobs.resume(QueueName.ActivityRanking);
      }
    },
    120_000,
  );

  const waitingRequests = async () => {
    const { rows } = await sql<{ count: number }>`
      SELECT count(*)::int AS count FROM kondis_jobs.job
      WHERE name = ${QueueName.ActivityRanking} AND state = 'created'
    `.execute(db);
    return rows[0].count;
  };

  it.each(["somebody else's", 'their own'])(
    'ranks what a person just sent during %s import, also when a request runs twice',
    async (whose) => {
      const importer = users[0].id;
      const sender = whose === 'their own' ? importer : users[1].id;
      const random = seededRandom(1);
      const busy = vi.spyOn(jobs, 'countUnfinished').mockResolvedValue(1);
      const clock = vi.spyOn(Date, 'now');
      const ofSender = (efforts: Effort[]) => efforts.filter(({ activity_id }) => sentIds.includes(activity_id));
      const sentIds: string[] = [];

      try {
        await jobs.pause(QueueName.ActivityRanking);
        for (let left = 4; left > 0; left -= 1) {
          await sut.handleActivityManualCreate({
            id: crypto.randomUUID(),
            userId: importer,
            activitySport: ActivityType.Run,
            startedAt: randomStart(random).toISOString(),
            elapsedTime: 2800 + left * 100,
            distance: 11_000,
          });
        }
        for (const elapsedTime of [2850, 3050]) {
          const { id } = await sut.createDirectActivity(sender, run(elapsedTime));
          sentIds.push(id);
        }
        const again = { id: sentIds[0], userId: sender, added: true, prompt: true };

        await expect(sut.handleActivityBestEffortRank(again)).resolves.toBe(JobStatus.Skipped);
        await expect(waitingRequests()).resolves.toBe(2);
        clock.mockReturnValue(Date.now() + 3000);
        await expect(sut.handleActivityBestEffortRank(again)).resolves.toBe(JobStatus.Success);
        await expect(waitingRequests()).resolves.toBe(1);
        expect(ofSender(await storedEfforts())).toEqual(ofSender(await rankedAnew()));

        busy.mockResolvedValue(0);
        await expect(sut.handleActivityBestEffortRank(again)).resolves.toBe(JobStatus.Success);
        await expect(waitingRequests()).resolves.toBe(0);
        expect(await storedEfforts()).toEqual(await rankedAnew());
      } finally {
        clock.mockRestore();
        busy.mockRestore();
        await jobs.resume(QueueName.ActivityRanking);
      }
    },
  );

  it('keeps every request when a ranking of what a person just sent fails', async () => {
    const busy = vi.spyOn(jobs, 'countUnfinished').mockResolvedValue(1);
    const refresh = vi.spyOn(activities, 'refreshBestEffortRankings').mockRejectedValueOnce(new Error('disconnected'));

    try {
      await jobs.pause(QueueName.ActivityRanking);
      const imported = { activityIds: [], userIds: [users[0].id], since: Date.now(), onlyAdded: true };
      const { id } = await sut.createDirectActivity(users[1].id, run(3000));
      await jobs.queue({ name: JobName.ActivityBestEffortRank, data: { batch: imported } });
      const sent = { activityIds: [id], userIds: [users[1].id], since: 0, onlyAdded: true, prompt: true };

      await expect(sut.handleActivityBestEffortRank({ batch: { ...sent, since: Date.now() - 3000 } })).rejects.toThrow(
        'disconnected',
      );
      const left = await jobs.takeQueued(JobName.ActivityBestEffortRank);
      expect(left).toEqual(
        expect.arrayContaining([{ id, userId: users[1].id, added: true, prompt: true }, { batch: imported }]),
      );
      expect(left).toHaveLength(2);
    } finally {
      refresh.mockRestore();
      busy.mockRestore();
      await jobs.resume(QueueName.ActivityRanking);
    }
  });

  // Each test holds a lock where the two sides could meet, waits until both wait for one, and then lets them go on.
  describe('at the same time as another change to an activity', () => {
    let runs: string[];
    let types: Effort['type'][];

    beforeEach(async () => {
      runs = [];
      for (let index = 0; index < 8; index += 1) {
        const { id } = await sut.createDirectActivity(users[0].id, run(3000 + index * 60));
        runs.push(id);
      }
      await jobs.waitForQueueCompletion(QueueName.ActivityEnrichment, QueueName.ActivityRanking);
      const efforts = await activities.getBestEffortsOf([runs[0]]);
      types = efforts.map(({ type }) => type);
      expect(types.length).toBeGreaterThan(2);
      expect(types.length).toBeLessThan(runs.length);
    });

    // Which effort either side reaches first is up to PostgreSQL, so each takes its turn.
    it('ranks while an activity is deleted, whichever of its efforts goes first', async () => {
      for (const [index, type] of types.entries()) {
        const id = runs[index];
        const activity = await activities.getById(id);
        await forgetRanks();

        // What deleting an activity does, one step at a time: it goes first, and its efforts follow.
        const deletion = await db.startTransaction().execute();
        await deletion.selectFrom('activity').select('id').where('id', '=', id).forUpdate().execute();
        await deletion
          .deleteFrom('activity_best_effort')
          .where('activity_id', '=', id)
          .where('type', '=', type)
          .execute();
        const ranking = activities.refreshBestEffortRankings();
        await waitForBlocked(db, 1);
        const finished = await Promise.allSettled([
          finish(deletion, uploads.delete(activity!.upload_id, deletion)),
          ranking,
        ]);

        expect(finished, `${type} first`).toEqual([
          { status: 'fulfilled', value: undefined },
          { status: 'fulfilled', value: undefined },
        ]);
      }
    });

    it('computes efforts again while they are ranked, whichever of them is ranked first', async () => {
      const [id] = runs;
      for (const type of types) {
        // What the ranking does, one step at a time.
        const ranking = await db.startTransaction().execute();
        await ranking.selectFrom('activity').select('id').where('id', '=', id).forKeyShare().execute();
        const write = ranking
          .updateTable('activity_best_effort')
          .set({ overall_rank: 1 })
          .where('activity_id', '=', id);
        await write.where('type', '=', type).execute();
        const computation = activities.recomputeBestEfforts(id);
        await waitForBlocked(db, 1);
        const finished = await Promise.allSettled([finish(ranking, write.execute()), computation]);

        expect(finished, `${type} first`).toEqual([
          { status: 'fulfilled', value: undefined },
          { status: 'fulfilled', value: { userId: users[0].id } },
        ]);
      }
    });

    it('deletes an activity while its efforts are computed again', async () => {
      const [id] = runs;
      const effort = await lockEffort(id, types[0]);
      const computation = activities.recomputeBestEfforts(id);
      await waitForBlocked(db, 1);
      const deletion = sut.deleteById(id);
      await waitForBlocked(db, 2);
      await effort.commit().execute();

      await expect(Promise.allSettled([computation, deletion])).resolves.toEqual([
        { status: 'fulfilled', value: { userId: users[0].id } },
        { status: 'fulfilled', value: true },
      ]);
      await expect(activities.getById(id)).resolves.toBeUndefined();
    });

    it.each(['ranking', 'deletion'])(
      'leaves the right ranks after a deletion and a ranking, the %s first',
      async (first) => {
        for (const [index, type] of types.entries()) {
          const id = runs[index];
          await forgetRanks();
          const effort = await lockEffort(id, type);
          const start = {
            ranking: () => activities.refreshBestEffortRankings(),
            deletion: () => sut.deleteById(id),
          };
          const one = first === 'ranking' ? start.ranking() : start.deletion();
          await waitForBlocked(db, 1);
          const other = first === 'ranking' ? start.deletion() : start.ranking();
          await waitForBlocked(db, 2);
          await effort.commit().execute();
          const finished = await Promise.allSettled([one, other]);

          expect(
            finished.map(({ status }) => status),
            `${type} held`,
          ).toEqual(['fulfilled', 'fulfilled']);
          await expect(activities.getById(id)).resolves.toBeUndefined();
          await jobs.waitForQueueCompletion(QueueName.ActivityRanking);
          expect(await storedEfforts(), `${type} held`).toEqual(await rankedAnew());
        }
      },
    );
  });
});
