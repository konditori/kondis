import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { sql } from 'kysely';
import { type PromiseService } from 'src/effect';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthenticatedUser } from 'src/auth';
import { ROUTE_CANDIDATE_LIMIT, UNRANKED } from 'src/constants';
import { ActivityDetailSchema } from 'src/dtos/activity.dto';
import { ActivityMapType, ActivityType, JobStatus, QueueName, StreamType } from 'src/enum';
import { BadRequestError } from 'src/errors';
import { ActivityRepository } from 'src/repositories/activity.repository';
import { PgBossJobRepository } from 'src/repositories/node/pgboss-job.repository';
import { UploadRepository } from 'src/repositories/upload.repository';
import { ActivityService } from 'src/services/activity.service';
import type { ActivityStreamInput, KondisDatabase } from 'src/types';

import { createMediumFactory, defaultMetrics } from 'test/medium.factory';
import { createTestApp, type TestApp } from 'test/medium/test-app';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';

const MISSING_UUID = 'ba5eba11-0000-4000-a000-000000000000';

const fiveKStreams = (seconds: number): ActivityStreamInput[] => [
  { type: StreamType.Distance, data: [0, 5000] },
  { type: StreamType.Time, data: [0, seconds] },
];

const tenKStreams = (seconds: number): ActivityStreamInput[] => [
  { type: StreamType.Distance, data: [0, 5000, 10_000] },
  { type: StreamType.Time, data: [0, seconds / 2, seconds] },
];

const gpxTrack = (points: number) => `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>From the file</name><type>running</type><trkseg>
${Array.from({ length: points }, (_, i) => `<trkpt lat="${57.7 + i * 0.001}" lon="12.47"><time>${new Date(Date.UTC(2024, 4, 1, 8, 0, i * 30)).toISOString()}</time></trkpt>`).join('\n')}
</trkseg></trk></gpx>`;

// A track through points given in metres east and north of one front door, in the flat projection (EPSG:3857)
// that route shapes are compared in. At this latitude such a metre is about half a real one.
const track = (points: [east: number, north: number][]): ActivityStreamInput[] => [
  {
    type: StreamType.Latitude,
    data: points.map(([, north]) => 59.3293 + (north * Math.cos((59.3293 * Math.PI) / 180)) / 111_319.49),
  },
  { type: StreamType.Longitude, data: points.map(([east]) => 18.0686 + east / 111_319.49) },
];

const shiftedTrack = (points: [number, number][], east: number, north: number) =>
  track(points.map(([x, y]) => [x + east, y + north]));

const detour = (points: [number, number][], at: number, metres: number) =>
  points.map(([x, y], index): [number, number] => (index === at ? [x + metres, y] : [x, y]));

/**
The shape of a route through thirteen places a kilometre apart, five points at each, of which it is at the first for
the given number only. An outline, which keeps the middle one of every five points, has all the places when that is
five, and begins at the second when it is two.
*/
const shapeStaying = (points: number) =>
  sql<string>`(
    SELECT ST_SetSRID(ST_MakeLine(ST_MakePoint(1000 * LEAST((point + ${5 - points}::int) / 5, 12), 0) ORDER BY point), 3857)
    FROM generate_series(0, 64) AS point
  )`;

describe(ActivityService.name, () => {
  let testApp: TestApp;
  let db: KondisDatabase;
  let activities: ActivityRepository;
  let uploads: UploadRepository;
  let sut: PromiseService<ActivityService>;
  let jobs: PgBossJobRepository;
  let factory: ReturnType<typeof createMediumFactory>;
  let testUser: AuthenticatedUser;

  beforeAll(async () => {
    db = createMediumTestDatabase();
    testApp = await createTestApp();

    activities = testApp.get(ActivityRepository);
    uploads = testApp.get(UploadRepository);
    sut = testApp.get(ActivityService);
    jobs = testApp.get(PgBossJobRepository);
    factory = createMediumFactory(db);
  });

  beforeEach(async () => {
    await resetMediumTestDatabase(db, jobs);
    testUser = await factory.newUser();
  });

  const restoreFromTakeout = (userId: string, sourceId: string) =>
    sut.handleActivityManualCreate({
      id: crypto.randomUUID(),
      userId,
      sourceId,
      activitySport: ActivityType.Run,
      startedAt: '2024-01-01T08:00:00.000Z',
      elapsedTime: 1800,
    });

  const createActivity = (
    startedAt: Date,
    name: string,
    streams: ActivityStreamInput[] = [],
    sport: ActivityType.Run | ActivityType.Ride = ActivityType.Run,
  ) => factory.newActivity(testUser.id, startedAt, name, streams, {}, sport);

  const serviceApi = {
    listRecent: (query: Parameters<PromiseService<ActivityService>['listRecent']>[0]) =>
      sut.listRecent(query, testUser.id),
    listBestEfforts: (params: {
      sport: Parameters<PromiseService<ActivityService>['listBestEfforts']>[0];
      type: Parameters<PromiseService<ActivityService>['listBestEfforts']>[1];
    }) => sut.listBestEfforts(params.sport, params.type, testUser.id),
    getById: async ({ id }: { id: string }) => {
      const activity = await sut.getById(id, testUser.id);
      if (!activity) {
        throw new Error(`Activity ${id} does not exist`);
      }
      return activity;
    },
    listMatchedRoutes: async ({ id }: { id: string }) => {
      const matches = await sut.listMatchedRoutes(id, testUser.id);
      if (!matches) {
        throw new Error(`Activity ${id} does not exist`);
      }
      return matches;
    },
    updateById: async (
      { id }: { id: string },
      payload: {
        name?: string;
        description?: string;
        sport?: ActivityType.Run | ActivityType.Ride | ActivityType.TrailRun;
        startedAt?: string;
        excludeFromRankings?: boolean;
        tags?: ('race' | 'long_run')[];
      },
    ) => {
      const updated = await sut.updateById(id, testUser.id, {
        ...payload,
        startedAt: payload.startedAt ? new Date(payload.startedAt) : undefined,
      });
      if (!updated) {
        throw new Error(`Activity ${id} does not exist`);
      }
      return updated;
    },
    deleteById: ({ id }: { id: string }) => sut.deleteById(id, testUser.id),
  };

  const bestEffortRecord = async (sport: 'run' | 'ride', type: string) => {
    const { efforts } = await sut.listBestEffortRecords(testUser.id);
    return efforts.find((effort) => effort.sport === sport && effort.type === type);
  };

  /**
  How often matching an activity compares two lines: outlines, and the full shapes where those are near enough.
  */
  const comparisonsFor = (id: string) =>
    db.transaction().execute(async (trx) => {
      // What this connection counted before is still in here until it has passed that on, which takes a second.
      const count = async () => {
        const { rows } = await sql<{ calls: number }>`
          SELECT calls::int AS calls FROM pg_stat_xact_user_functions WHERE funcname = 'st_frechetdistance'
        `.execute(trx);
        return rows[0]?.calls ?? 0;
      };
      await sql`SET LOCAL track_functions = 'all'`.execute(trx);
      const before = await count();
      await activities.recomputeRouteMatches([id], trx);
      return (await count()) - before;
    });

  const storedMatchesOf = async (id: string) => {
    const rows = await db
      .selectFrom('activity_route_match')
      .select('matched_activity_id')
      .where('activity_id', '=', id)
      .execute();
    return rows.map((row) => row.matched_activity_id).toSorted();
  };

  const fiveKRanks = (activityId: string) =>
    db
      .selectFrom('activity_best_effort')
      .select(['overall_rank', 'year_rank'])
      .where('activity_id', '=', activityId)
      .where('type', '=', '5k')
      .executeTakeFirstOrThrow();

  afterAll(async () => {
    await testApp?.destroy();
    await db?.destroy();
  });

  const parseFile = async (points: number) => {
    const name = `${crypto.randomUUID()}.gpx`;
    const path = join(testApp.storageDir, name);
    await writeFile(path, gpxTrack(points));
    const upload = await uploads.create({
      checksum: name,
      original_name: name,
      byte_size: 1,
      storage_path: name,
      user_id: testUser.id,
    });
    await sut.handleActivityParse({ id: upload.id });
    const { id } = (await activities.getByUploadId(upload.id))!;
    return { id, path, uploadId: upload.id };
  };

  const reparseAll = async () => {
    await sut.handleActivityParseQueueAll({ force: true });
    await jobs.waitForQueueCompletion(
      QueueName.ActivityParsing,
      QueueName.ActivityEnrichment,
      QueueName.ActivityRanking,
    );
  };

  describe('GET /activities', () => {
    it('returns activities in reverse chronological order', async () => {
      await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'older');
      const newerId = await createActivity(new Date('2024-01-01T09:00:00.000Z'), 'newer');

      const response = await serviceApi.listRecent({ limit: 50 });

      expect(response.activities).toHaveLength(2);
      expect(response.activities[0].id).toBe(newerId);
      expect(response.activities[1].name).toBe('older');
      expect(response.nextCursor).toBeNull();
      expect(response.total).toBe(2);
    });

    it('includes the simplified GPS route needed for activity feed maps', async () => {
      await createActivity(new Date('2024-01-01T09:00:00.000Z'), 'mapped run', [
        { type: StreamType.Latitude, data: [58.4101, 58.4112, 58.4124] },
        { type: StreamType.Longitude, data: [15.6211, 15.6222, 15.6234] },
      ]);

      const response = await serviceApi.listRecent({ limit: 50 });
      expect(response.activities[0].track).toEqual({
        type: 'LineString',
        coordinates: [
          [15.6211, 58.4101],
          [15.6234, 58.4124],
        ],
      });
    });

    it('leaves only the track out of a profile page that asks for none', async () => {
      await createActivity(new Date('2024-01-01T09:00:00.000Z'), 'mapped run', [
        { type: StreamType.Latitude, data: [58.4101, 58.4112, 58.4124] },
        { type: StreamType.Longitude, data: [15.6211, 15.6222, 15.6234] },
      ]);

      const page = await sut.profileActivities(testUser.id, testUser.id, {});
      const trackless = await sut.profileActivities(testUser.id, testUser.id, { track: 'none' });
      expect(page.activities[0].track).not.toBeNull();
      expect(trackless).toEqual({ ...page, activities: page.activities.map((item) => ({ ...item, track: null })) });
    });

    it('paginates through every activity without duplicates', async () => {
      await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'oldest');
      await createActivity(new Date('2024-01-01T09:00:00.000Z'), 'middle');
      await createActivity(new Date('2024-01-01T10:00:00.000Z'), 'newest');

      const first = await serviceApi.listRecent({ limit: 2 });
      expect(first.activities.map(({ name }) => name)).toEqual(['newest', 'middle']);
      expect(first.nextCursor).not.toBeNull();
      expect(first.total).toBe(3);

      const second = await serviceApi.listRecent({ limit: 2, cursor: first.nextCursor ?? undefined });
      expect(second.activities.map(({ name }) => name)).toEqual(['oldest']);
      expect(second.nextCursor).toBeNull();
      expect(second.total).toBe(3);
    });

    it('includes up to three distinct achievement ranks for each activity', async () => {
      await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'fastest', [
        { type: StreamType.Distance, data: [0, 400, 1000] },
        { type: StreamType.Time, data: [0, 100, 250] },
      ]);
      const secondId = await createActivity(new Date('2024-02-01T08:00:00.000Z'), 'second', [
        { type: StreamType.Distance, data: [0, 400, 1000] },
        { type: StreamType.Time, data: [0, 110, 270] },
      ]);
      await createActivity(new Date('2024-03-01T08:00:00.000Z'), 'third', [
        { type: StreamType.Distance, data: [0, 400, 1000] },
        { type: StreamType.Time, data: [0, 120, 290] },
      ]);
      await createActivity(new Date('2024-04-01T08:00:00.000Z'), 'fourth', [
        { type: StreamType.Distance, data: [0, 400, 1000] },
        { type: StreamType.Time, data: [0, 130, 310] },
      ]);

      const response = await serviceApi.listRecent({ limit: 50 });
      const second = response.activities.find(({ id }) => id === secondId);
      const fourth = response.activities.find(({ name }) => name === 'fourth');

      expect(second?.topBestEfforts).toHaveLength(1);
      expect(second?.topBestEfforts?.every(({ overallRank }) => overallRank === 2)).toBe(true);
      expect(second?.topBestEfforts?.every(({ yearRank }) => yearRank === 2)).toBe(true);
      expect(fourth?.topBestEfforts).toEqual([]);
      // Every ranked distance counts, of which the list shows one per rank.
      expect(second?.achievementCount).toBe(3);
      expect(fourth?.achievementCount).toBe(0);
    });

    it('includes power medals in the activity summary', async () => {
      const activityId = await createActivity(
        new Date('2024-05-01T08:00:00.000Z'),
        'ride with power medals',
        [
          { type: StreamType.Distance, data: [0, 5000, 10_000] },
          { type: StreamType.Time, data: [0, 600, 1200] },
          { type: StreamType.Power, data: Array.from({ length: 31 }, (_, index) => (index >= 10 ? 300 : 100)) },
        ],
        ActivityType.Ride,
      );

      const recent = await serviceApi.listRecent({ limit: 50 });
      const activity = recent.activities.find(({ id }) => id === activityId);

      expect(activity?.topBestEfforts?.some(({ type }) => type.startsWith('power_'))).toBe(true);
      expect(activity?.achievementCount).toBeGreaterThan(activity?.topBestEfforts?.length ?? 0);
    });

    it('rejects unknown tags and malformed cursors', async () => {
      await expect(serviceApi.listRecent({ tags: 'race,unknown' })).rejects.toBeInstanceOf(BadRequestError);
      await expect(serviceApi.listRecent({ cursor: 'not-json' })).rejects.toThrow('Invalid activity cursor');
      await expect(
        serviceApi.listRecent({ cursor: Buffer.from(JSON.stringify(['not-a-date', 'id'])).toString('base64url') }),
      ).rejects.toThrow('Invalid activity cursor');
      const badId = JSON.stringify(['2024-01-01T08:00:00.000Z', 'not-a-uuid']);
      await expect(serviceApi.listRecent({ cursor: Buffer.from(badId).toString('base64url') })).rejects.toThrow(
        'Invalid activity cursor',
      );
    });

    it('normalizes tags and removes duplicate tags before querying', async () => {
      const activityId = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'tagged run');
      await activities.update(activityId, { tags: ['race'] });

      const response = await serviceApi.listRecent({ tags: ' race, race, ' });

      expect(response.activities.map(({ id }) => id)).toEqual([activityId]);
    });
  });

  describe('GET /activities/best-efforts', () => {
    it('assigns consecutive podium rankings to the three fastest efforts', async () => {
      await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'bronze', [
        { type: StreamType.Distance, data: [0, 5000] },
        { type: StreamType.Time, data: [0, 1500] },
      ]);
      await createActivity(new Date('2024-02-01T08:00:00.000Z'), 'gold', [
        { type: StreamType.Distance, data: [0, 5000] },
        { type: StreamType.Time, data: [0, 1300] },
      ]);
      await createActivity(new Date('2024-03-01T08:00:00.000Z'), 'silver', [
        { type: StreamType.Distance, data: [0, 5000] },
        { type: StreamType.Time, data: [0, 1400] },
      ]);
      await createActivity(new Date('2024-04-01T08:00:00.000Z'), 'outside podium', [
        { type: StreamType.Distance, data: [0, 5000] },
        { type: StreamType.Time, data: [0, 1600] },
      ]);

      const response = await serviceApi.listBestEfforts({ sport: 'run', type: '5k' });

      expect(response.efforts.map(({ activityName, overallRank }) => ({ activityName, overallRank }))).toEqual([
        { activityName: 'bronze', overallRank: 3 },
        { activityName: 'gold', overallRank: 1 },
        { activityName: 'silver', overallRank: 2 },
        { activityName: 'outside podium', overallRank: 4 },
      ]);
    });

    it('removes an excluded podium activity and reranks the remaining efforts', async () => {
      const goldId = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'excluded gold', [
        { type: StreamType.Distance, data: [0, 5000] },
        { type: StreamType.Time, data: [0, 1300] },
      ]);
      await createActivity(new Date('2024-02-01T08:00:00.000Z'), 'silver becomes gold', [
        { type: StreamType.Distance, data: [0, 5000] },
        { type: StreamType.Time, data: [0, 1400] },
      ]);
      await createActivity(new Date('2024-03-01T08:00:00.000Z'), 'bronze becomes silver', [
        { type: StreamType.Distance, data: [0, 5000] },
        { type: StreamType.Time, data: [0, 1500] },
      ]);
      await createActivity(new Date('2024-04-01T08:00:00.000Z'), 'fourth becomes bronze', [
        { type: StreamType.Distance, data: [0, 5000] },
        { type: StreamType.Time, data: [0, 1600] },
      ]);

      await serviceApi.updateById({ id: goldId }, { excludeFromRankings: true });
      await jobs.waitForQueueCompletion(
        QueueName.ActivityParsing,
        QueueName.ActivityEnrichment,
        QueueName.ActivityRanking,
      );

      const history = await serviceApi.listBestEfforts({ sport: 'run', type: '5k' });
      expect(history.efforts.map(({ activityName, overallRank }) => ({ activityName, overallRank }))).toEqual([
        { activityName: 'silver becomes gold', overallRank: 1 },
        { activityName: 'bronze becomes silver', overallRank: 2 },
        { activityName: 'fourth becomes bronze', overallRank: 3 },
      ]);

      const excludedActivity = await serviceApi.getById({ id: goldId });
      expect(excludedActivity.excludeFromRankings).toBe(true);
      expect(excludedActivity.bestEfforts?.find(({ type }) => type === '5k')).toMatchObject({ elapsedTime: 1300 });
    });

    it('ranks overall and yearly efforts while preserving chronological order', async () => {
      const first = await createActivity(new Date('2023-06-01T08:00:00.000Z'), 'first', [
        { type: StreamType.Distance, data: [0, 5000] },
        { type: StreamType.Time, data: [0, 1500] },
      ]);
      const yearlyBest = await createActivity(new Date('2024-05-01T08:00:00.000Z'), 'yearly best', [
        { type: StreamType.Distance, data: [0, 5000] },
        { type: StreamType.Time, data: [0, 1400] },
      ]);
      await createActivity(new Date('2024-08-01T08:00:00.000Z'), 'later', [
        { type: StreamType.Distance, data: [0, 5000] },
        { type: StreamType.Time, data: [0, 1450] },
      ]);

      const response = await serviceApi.listBestEfforts({ sport: 'run', type: '5k' });

      expect(response.type).toBe('5k');
      expect(response.efforts.map(({ activityName }) => activityName)).toEqual(['first', 'yearly best', 'later']);
      expect(response.efforts.find(({ activityId }) => activityId === first)).toMatchObject({
        overallRank: 3,
        yearRank: 1,
      });
      expect(response.efforts.find(({ activityId }) => activityId === yearlyBest)).toMatchObject({
        overallRank: 1,
        yearRank: 1,
      });
    });

    it('ranks each user only against their own efforts', async () => {
      const otherUser = await factory.newUser();
      const ownId = await createActivity(new Date('2024-05-01T08:00:00.000Z'), 'own 5k', fiveKStreams(1300));
      const otherId = await factory.newActivity(
        otherUser.id,
        new Date('2024-06-01T08:00:00.000Z'),
        'other 5k',
        fiveKStreams(1200),
      );

      await expect(fiveKRanks(ownId)).resolves.toEqual({ overall_rank: 1, year_rank: 1 });
      await expect(fiveKRanks(otherId)).resolves.toEqual({ overall_rank: 1, year_rank: 1 });

      const fasterOtherId = await factory.newActivity(
        otherUser.id,
        new Date('2024-07-01T08:00:00.000Z'),
        'faster other 5k',
        fiveKStreams(1),
      );

      await expect(fiveKRanks(fasterOtherId)).resolves.toEqual({ overall_rank: 1, year_rank: 1 });
      await expect(fiveKRanks(otherId)).resolves.toEqual({ overall_rank: 2, year_rank: 2 });
      await expect(fiveKRanks(ownId)).resolves.toEqual({ overall_rank: 1, year_rank: 1 });
      const response = await serviceApi.listBestEfforts({ sport: 'run', type: '5k' });
      expect(response.efforts).toEqual([expect.objectContaining({ activityId: ownId, overallRank: 1, yearRank: 1 })]);
    });

    it('returns cycling efforts separately from running efforts', async () => {
      const rideId = await createActivity(new Date('2024-06-01T08:00:00.000Z'), 'fast ride', [
        { type: StreamType.Distance, data: [0, 5000, 10_000, 20_000] },
        { type: StreamType.Time, data: [0, 600, 1200, 2400] },
      ]);
      await activities.update(rideId, { sport: ActivityType.Ride });
      await sut.handleActivityBestEffortCompute({ id: rideId });

      const response = await serviceApi.listBestEfforts({ sport: ActivityType.Ride, type: '20k' });

      expect(response.sport).toBe('ride');
      expect(response.options.map(({ type }) => type)).toContain('longest_ride');
      expect(response.options.map(({ type }) => type)).not.toContain('power_1h');
      expect(response.options.map(({ type }) => type)).not.toContain('100k');
      expect(response.efforts).toHaveLength(1);
      expect(response.efforts[0]).toMatchObject({ activityId: rideId, value: 2400 });
    });

    it('rejects a best-effort type from another sport', async () => {
      await expect(serviceApi.listBestEfforts({ sport: 'run', type: '100k' as '5k' })).rejects.toThrow(
        '100k is not a supported run best-effort distance',
      );
    });
  });

  describe('GET /activities/best-efforts', () => {
    it('gives the best of each type for running and cycling, in the order they are defined', async () => {
      const otherUser = await factory.newUser();
      await factory.newActivity(otherUser.id, new Date('2024-01-01T08:00:00.000Z'), 'other', tenKStreams(1000));
      await createActivity(new Date('2023-01-01T08:00:00.000Z'), 'slow run', tenKStreams(3000));
      const run = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'fast run', tenKStreams(2400));
      await createActivity(new Date('2024-02-01T08:00:00.000Z'), 'run in the same year', tenKStreams(2600));
      const ride = await createActivity(
        new Date('2024-03-01T08:00:00.000Z'),
        'ride',
        tenKStreams(1200),
        ActivityType.Ride,
      );

      const { efforts } = await sut.listBestEffortRecords(testUser.id);

      expect(efforts.map(({ sport, type }) => `${sport} ${type}`)).toEqual([
        ...['400m', '1k', 'half_mile', '1_mile', '2_miles', '5k', '10k'].map((type) => `run ${type}`),
        ...['longest_ride', 'elevation_gain', '5_miles', '10k'].map((type) => `ride ${type}`),
      ]);
      expect(await bestEffortRecord('run', '10k')).toEqual({
        sport: 'run',
        type: '10k',
        valueKind: 'duration',
        value: 2400,
        activityId: run,
        startedAt: '2024-01-01T08:00:00.000Z',
      });
      expect(await bestEffortRecord('ride', '10k')).toMatchObject({ value: 1200, activityId: ride });
    });

    it('gives the next best while the ranks still miss a deleted or excluded activity', async () => {
      const second = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'second', tenKStreams(2500));
      await createActivity(new Date('2024-02-01T08:00:00.000Z'), 'third', tenKStreams(2600));
      const deleted = await createActivity(new Date('2024-03-01T08:00:00.000Z'), 'deleted', tenKStreams(2300));
      const excluded = await createActivity(new Date('2024-04-01T08:00:00.000Z'), 'excluded', tenKStreams(2400));
      expect(await bestEffortRecord('run', '10k')).toMatchObject({ activityId: deleted });

      // Straight in the database, so no job ranks the rest again.
      await db.deleteFrom('activity').where('id', '=', deleted).execute();
      await db.updateTable('activity').set({ exclude_from_rankings: true }).where('id', '=', excluded).execute();

      expect(await bestEffortRecord('run', '10k')).toMatchObject({ activityId: second });
      const history = await serviceApi.listBestEfforts({ sport: 'run', type: '5k' });
      expect(history.options.map(({ type }) => type)).toContain('10k');
      const records = await sut.profileEnduranceRecords(testUser.id, testUser.id);
      expect(records.run5k).toMatchObject({ activityId: second });
    });

    it('lists types whose efforts are not ranked yet', async () => {
      const run = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'new', tenKStreams(2500));
      await db
        .updateTable('activity_best_effort')
        .set({ overall_rank: UNRANKED, year_rank: UNRANKED })
        .where('activity_id', '=', run)
        .execute();

      expect(await bestEffortRecord('run', '10k')).toMatchObject({ activityId: run });
    });
  });

  describe('GET /activities/:id', () => {
    it('returns null analysis fields while computations are pending', async () => {
      const activityId = await factory.newPendingActivity(testUser.id);

      const activity = await serviceApi.getById({ id: activityId });
      const list = await serviceApi.listRecent({ limit: 50 });
      const matches = await serviceApi.listMatchedRoutes({ id: activityId });

      expect(activity.metrics).toBeNull();
      expect(activity.bestEfforts).toBeNull();
      expect(activity.matchedRouteCount).toBeNull();
      expect(list.activities[0].topBestEfforts).toBeNull();
      expect(matches.activities).toBeNull();
    });

    it('returns persisted running best efforts in standard-distance order', async () => {
      const activityId = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'run', [
        { type: StreamType.Distance, data: [0, 400, 1000, 1700] },
        { type: StreamType.Time, data: [0, 100, 250, 425] },
        { type: StreamType.Heartrate, data: [100, 120, 140, 160] },
        { type: StreamType.Altitude, data: [10, 15, 7, 20] },
      ]);

      const activity = await serviceApi.getById({ id: activityId });

      expect(activity.bestEfforts?.map(({ type }) => type)).toEqual(['400m', '1k', 'half_mile', '1_mile']);
      expect(activity.bestEfforts?.find(({ type }) => type === '1_mile')?.elapsedTime).toBeCloseTo(402.336);
      expect(activity.bestEfforts?.find(({ type }) => type === '1k')).toMatchObject({
        avgHr: 120,
        elevationChange: -3,
        overallRank: 1,
      });
    });

    it('includes each effort ranking for the activity calendar year', async () => {
      await createActivity(new Date('2024-02-01T08:00:00.000Z'), 'fastest', [
        { type: StreamType.Distance, data: [0, 1000] },
        { type: StreamType.Time, data: [0, 230] },
      ]);
      await createActivity(new Date('2024-03-01T08:00:00.000Z'), 'second', [
        { type: StreamType.Distance, data: [0, 1000] },
        { type: StreamType.Time, data: [0, 240] },
      ]);
      const activityId = await createActivity(new Date('2024-04-01T08:00:00.000Z'), 'third', [
        { type: StreamType.Distance, data: [0, 1000] },
        { type: StreamType.Time, data: [0, 250] },
      ]);
      await createActivity(new Date('2023-04-01T08:00:00.000Z'), 'another year', [
        { type: StreamType.Distance, data: [0, 1000] },
        { type: StreamType.Time, data: [0, 220] },
      ]);

      const activity = await serviceApi.getById({ id: activityId });

      expect(activity.bestEfforts?.find(({ type }) => type === '1k')).toMatchObject({
        overallRank: 4,
        year: 2024,
        yearRank: 3,
      });

      await expect(
        db
          .selectFrom('activity_best_effort')
          .select(['year', 'year_rank'])
          .where('activity_id', '=', activityId)
          .where('type', '=', '1k')
          .executeTakeFirstOrThrow(),
      ).resolves.toEqual({ year: 2024, year_rank: 3 });
    });

    // The route handler sends the track, analysis and heatmap points without checking them again.
    it.each([
      { sport: ActivityType.Run, mapType: null },
      { sport: ActivityType.AlpineSki, mapType: ActivityMapType.Heatmap },
    ])('matches the response schema for a $sport with gaps in its recording', async ({ sport, mapType }) => {
      const samples = Array.from({ length: 3000 }, (_, index) => index);
      const activityId = await factory.newActivity(
        testUser.id,
        new Date('2024-01-01T08:00:00.000Z'),
        'gaps',
        [
          { type: StreamType.Time, data: samples },
          { type: StreamType.Distance, data: samples.map((index) => index * 3.3) },
          { type: StreamType.Altitude, data: samples.map((index) => (index % 7 === 0 ? NaN : Math.sin(index) * 40)) },
          { type: StreamType.Heartrate, data: samples.map((index) => (index < 1500 ? 0 : 140.4)) },
          { type: StreamType.Latitude, data: samples.map((index) => (index % 11 === 0 ? NaN : 59 + index / 70_000)) },
          { type: StreamType.Longitude, data: samples.map((index) => (index % 11 === 0 ? NaN : 18 + index / 70_000)) },
        ],
        {},
        sport,
      );
      await db.updateTable('activity').set({ map_type: mapType }).where('id', '=', activityId).execute();

      const activity = await serviceApi.getById({ id: activityId });

      expect(ActivityDetailSchema.parse(activity)).toEqual(activity);
      if (mapType === ActivityMapType.Heatmap) {
        expect(activity.analysis).toBeNull();
        expect(activity.heatmapRoute).toHaveLength(2400);
      } else {
        expect(activity.heatmapRoute).toBeNull();
        expect(activity.analysis?.route).toHaveLength(2400);
        expect(activity.analysis?.profile).toHaveLength(1200);
        expect(activity.analysis?.splits.map(({ avgHr }) => avgHr)).toContain(null);
        expect(activity.analysis?.splits.at(-1)?.avgHr).toBe(140);
      }
    });

    it.each([ActivityType.Run, ActivityType.AlpineSki])(
      'leaves out the parts of a %s that were not asked for, and the rest as it is',
      async (sport) => {
        const samples = Array.from({ length: 3000 }, (_, index) => index);
        const activityId = await factory.newActivity(
          testUser.id,
          new Date('2024-01-01T08:00:00.000Z'),
          'long',
          [
            { type: StreamType.Time, data: samples },
            { type: StreamType.Distance, data: samples.map((index) => index * 3.3) },
            { type: StreamType.Altitude, data: samples.map((index) => Math.sin(index / 50) * 40) },
            { type: StreamType.Heartrate, data: samples.map((index) => 120 + (index % 40)) },
            { type: StreamType.Latitude, data: samples.map((index) => 59 + index / 70_000) },
            { type: StreamType.Longitude, data: samples.map((index) => 18 + Math.sin(index / 300) / 100) },
          ],
          {},
          sport,
        );
        await db
          .updateTable('activity')
          .set({ map_type: ActivityMapType.Heatmap })
          .where('id', '=', activityId)
          .execute();
        const { track: fullTrack, analysis, heatmapRoute, ...rest } = await serviceApi.getById({ id: activityId });
        const getStreams = vi.spyOn(activities, 'getStreams');
        const ask = async (query: Parameters<typeof sut.getById>[2]) => {
          getStreams.mockClear();
          const activity = await sut.getById(activityId, testUser.id, query);
          expect(ActivityDetailSchema.parse(activity)).toEqual(activity);
          return { activity, streams: getStreams.mock.calls.flatMap(([, types]) => types) };
        };

        const splits = await ask({ track: 'simplified', analysis: 'splits' });
        const profile = await ask({ analysis: 'profile' });
        const none = await ask({ analysis: 'none' });
        getStreams.mockRestore();

        const hasAnalysis = sport === ActivityType.Run;
        expect(hasAnalysis ? analysis?.route : heatmapRoute).toHaveLength(2400);
        expect(splits.activity).toEqual({
          ...rest,
          track: splits.activity?.track,
          analysis: analysis && { splits: analysis.splits, profile: [], route: [] },
          heatmapRoute: null,
        });
        const { coordinates } = splits.activity!.track!;
        expect(coordinates.length).toBeLessThan(200);
        expect([coordinates[0], coordinates.at(-1)]).toEqual([
          fullTrack?.coordinates[0],
          fullTrack?.coordinates.at(-1),
        ]);
        expect(profile.activity).toEqual({
          ...rest,
          track: fullTrack,
          analysis: analysis && { ...analysis, route: [] },
          heatmapRoute: null,
        });
        expect(none.activity).toEqual({ ...rest, track: fullTrack, analysis: null, heatmapRoute: null });
        expect(none.streams).toEqual([]);
        expect(splits.streams).toHaveLength(hasAnalysis ? 4 : 0);
        expect(splits.streams).not.toContain(StreamType.Latitude);
      },
    );

    it('gives a follower the athlete, the photos in order and what others thought of it', async () => {
      const follower = await factory.newUser();
      const activityId = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'shared run');
      const other = await createActivity(new Date('2024-01-02T08:00:00.000Z'), 'other run');
      await db.insertInto('user_follow').values({ follower_id: follower.id, followee_id: testUser.id }).execute();
      await db
        .insertInto('activity_like')
        .values([
          { activity_id: activityId, user_id: testUser.id },
          { activity_id: activityId, user_id: follower.id },
          { activity_id: other, user_id: testUser.id },
        ])
        .execute();
      await db
        .insertInto('activity_comment')
        .values(['one', 'two', 'three'].map((body) => ({ activity_id: activityId, user_id: testUser.id, body })))
        .execute();
      const image = (name: string, sort_order: number, status: 'ready' | 'processing' = 'ready') => ({
        activity_id: activityId,
        checksum: name,
        original_name: name,
        caption: name,
        sort_order,
        status,
      });
      const images = await db
        .insertInto('activity_image')
        .values([image('second', 1), image('first', 0), image('unfinished', 2, 'processing')])
        .returning(['id', 'caption'])
        .execute();
      const first = images.find(({ caption }) => caption === 'first')!.id;
      await db
        .insertInto('activity_image_file')
        .values(
          (['original', 'thumbnail'] as const).map((variant) => ({
            image_id: first,
            variant,
            storage_path: `images/${first}/${variant}.jpg`,
            mime_type: 'image/jpeg',
            byte_size: 1,
          })),
        )
        .execute();

      const activity = await sut.getById(activityId, follower.id);

      expect(activity).toMatchObject({
        athlete: { id: testUser.id, firstName: testUser.firstName, lastName: testUser.lastName, avatarUrl: null },
        likeCount: 2,
        commentCount: 3,
        viewerLiked: true,
        images: [
          {
            caption: 'first',
            original: `/api/v1/activity-images/${first}/original`,
            thumbnail: `/api/v1/activity-images/${first}/thumbnail`,
            preview: null,
          },
          { caption: 'second', original: null },
        ],
      });
      expect(ActivityDetailSchema.parse(activity)).toEqual(activity);
      await expect(sut.getById(other, follower.id)).resolves.toMatchObject({
        likeCount: 1,
        commentCount: 0,
        viewerLiked: false,
        images: [],
      });
    });

    it('shows an activity only to its owner and to followers neither side has blocked', async () => {
      const viewer = await factory.newUser();
      const activityId = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'private run');
      const seen = async () => (await sut.getById(activityId, viewer.id)) !== undefined;

      await expect(sut.getById(activityId, testUser.id)).resolves.toBeDefined();
      await expect(seen()).resolves.toBe(false);

      // Being followed by the athlete does not count.
      await db.insertInto('user_follow').values({ follower_id: testUser.id, followee_id: viewer.id }).execute();
      await expect(seen()).resolves.toBe(false);
      await db.insertInto('user_follow').values({ follower_id: viewer.id, followee_id: testUser.id }).execute();
      await expect(seen()).resolves.toBe(true);

      for (const [blocker_id, blocked_id] of [
        [viewer.id, testUser.id],
        [testUser.id, viewer.id],
      ]) {
        await db.insertInto('user_block').values({ blocker_id, blocked_id }).execute();
        await expect(seen()).resolves.toBe(false);
        await db.deleteFrom('user_block').execute();
      }
      await expect(seen()).resolves.toBe(true);
      await expect(sut.getById(MISSING_UUID, viewer.id)).resolves.toBeUndefined();
    });

    it('returns the persisted full-resolution detail track', async () => {
      const activityId = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'mapped run', [
        { type: StreamType.Latitude, data: [59, 59.000001, 59.000002] },
        { type: StreamType.Longitude, data: [18, 18.000001, 18.000002] },
      ]);

      const activity = await serviceApi.getById({ id: activityId });

      expect(activity.track?.coordinates).toHaveLength(3);
      await expect(
        db
          .selectFrom('activity')
          .select(({ ref }) => ref('detail_track').$castTo<string | null>().as('detail_track'))
          .where('id', '=', activityId)
          .executeTakeFirstOrThrow(),
      ).resolves.toMatchObject({ detail_track: expect.anything() });
    });

    it('groups repeated GPS tracks while excluding nearby and reversed routes', async () => {
      const first = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'first route effort', [
        { type: StreamType.Latitude, data: [59.3293, 59.333, 59.337, 59.3293] },
        { type: StreamType.Longitude, data: [18.0686, 18.074, 18.07, 18.0686] },
      ]);
      // The same route with uneven, slightly noisy recording intervals. Comparing the raw
      // vertices produces a large discrete Frechet distance despite the lines overlapping.
      const second = await createActivity(new Date('2024-02-01T08:00:00.000Z'), 'same direction with GPS drift', [
        {
          type: StreamType.Latitude,
          data: [
            59.32932, 59.330265, 59.33111, 59.332115, 59.33305, 59.33404, 59.33496, 59.33604, 59.33702, 59.335115,
            59.33311, 59.331265, 59.32931,
          ],
        },
        {
          type: StreamType.Longitude,
          data: [
            18.06861, 18.06995, 18.0713, 18.07265, 18.07403, 18.073, 18.072, 18.071, 18.07004, 18.06965, 18.0693,
            18.06895, 18.06859,
          ],
        },
      ]);
      const lateStart = await createActivity(new Date('2024-02-10T08:00:00.000Z'), 'same route with a late start', [
        { type: StreamType.Latitude, data: [59.32999, 59.333, 59.337, 59.3293] },
        { type: StreamType.Longitude, data: [18.06963, 18.074, 18.07, 18.0686] },
      ]);
      await createActivity(new Date('2024-02-15T08:00:00.000Z'), 'same loop in reverse', [
        { type: StreamType.Latitude, data: [59.3293, 59.337, 59.333, 59.3293] },
        { type: StreamType.Longitude, data: [18.0686, 18.07, 18.074, 18.0686] },
      ]);
      await createActivity(new Date('2024-03-01T08:00:00.000Z'), 'different route', [
        { type: StreamType.Latitude, data: [59.3293, 59.333, 59.337, 59.3293] },
        { type: StreamType.Longitude, data: [18.0686, 18.079, 18.075, 18.0686] },
      ]);

      const detail = await serviceApi.getById({ id: first });
      const response = await serviceApi.listMatchedRoutes({ id: first });

      expect(detail.matchedRouteCount).toBe(3);
      expect(response.activities?.map(({ id }) => id)).toEqual([first, second, lateStart]);

      await db.deleteFrom('activity_route_match').where('activity_id', '=', first).execute();
      const detailAfterRemovingPersistedMatches = await serviceApi.getById({ id: first });
      expect(detailAfterRemovingPersistedMatches.matchedRouteCount).toBe(0);
    });

    describe('comparing route shapes', () => {
      const loop: [number, number][] = [
        [0, 0],
        [2000, 0],
        [2000, 1500],
        [0, 1500],
        [0, 0],
      ];

      it('does not compare the shapes of loops that leave the same door in other directions', async () => {
        const mirrored = (x: number, y: number) => track(loop.map(([east, north]) => [east * x, north * y]));
        const first = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'north-east', track(loop));
        const again = await createActivity(new Date('2024-01-02T08:00:00.000Z'), 'north-east again', track(loop));
        await createActivity(new Date('2024-01-03T08:00:00.000Z'), 'north-west', mirrored(-1, 1));
        await createActivity(new Date('2024-01-04T08:00:00.000Z'), 'south-east', mirrored(1, -1));
        await createActivity(new Date('2024-01-05T08:00:00.000Z'), 'south-west', mirrored(-1, -1));

        // Only the repeated loop: its outline and its shape. The other three start and end here too and are as long.
        await expect(comparisonsFor(first)).resolves.toBe(2);
        await expect(storedMatchesOf(first)).resolves.toEqual([first, again].toSorted());
      });

      it('does not compare the full shapes of a loop and the same loop the other way round', async () => {
        const first = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'one way', track(loop));
        await createActivity(new Date('2024-01-02T08:00:00.000Z'), 'other way', track(loop.toReversed()));

        // Only the outlines.
        await expect(comparisonsFor(first)).resolves.toBe(1);
        await expect(storedMatchesOf(first)).resolves.toEqual([first]);
      });

      it('matches two shapes that visit the same places, though their outlines keep other ones of them', async () => {
        const even = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'even', track(loop));
        const early = await createActivity(new Date('2024-01-02T08:00:00.000Z'), 'early', track(loop));
        await db
          .updateTable('activity')
          .set({ route_shape: shapeStaying(5) })
          .where('id', '=', even)
          .execute();
        await db
          .updateTable('activity')
          .set({ route_shape: shapeStaying(2) })
          .where('id', '=', early)
          .execute();

        for (const computed of [even, early]) {
          await db.deleteFrom('activity_route_match').execute();
          await activities.recomputeRouteMatches([computed]);
          await expect(storedMatchesOf(computed)).resolves.toEqual([even, early].toSorted());
        }
      });

      it('skips no candidate that ST_FrechetDistance puts within 200 metres', async () => {
        let seed = 1;
        const random = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
        const far = (metres: number) => (random() - 0.5) * 2 * metres;
        const noisy = (points: [number, number][], metres: number) =>
          points.map(([x, y], index): [number, number] =>
            index === 0 || index === points.length - 1 ? [x, y] : [x + far(metres), y + far(metres)],
          );
        // Enough corners that some points of a shape lie far from the one that its outline keeps.
        const winding = Array.from({ length: 41 }, (_, index): [number, number] => {
          const angle = (index / 40) * 2 * Math.PI;
          const radius = 900 + 450 * Math.cos(7 * angle);
          return [radius * Math.cos(angle) - 1350, radius * Math.sin(angle)];
        });
        const routes = [loop, winding].flatMap((route) => [
          route,
          route.toReversed(),
          ...[80, 160, 240].map((metres) => noisy(route, metres)),
          ...[-205, -195, 195, 205].map((metres) => detour(route, 2, metres)),
        ]);
        const ids: string[] = [];
        for (const [index, route] of routes.entries()) {
          ids.push(await createActivity(new Date(Date.UTC(2024, 0, 1, index)), `route ${index}`, track(route)));
        }

        // The candidates by the same rules, with no shape skipped.
        const { rows } = await sql<{ id: string; matches: string[]; near: number }>`
          SELECT source.id,
            array_agg(candidate.id ORDER BY candidate.id) FILTER (
              WHERE ST_FrechetDistance(candidate.route_shape, source.route_shape) <= 200
            ) AS matches,
            (count(*) FILTER (
              WHERE ST_FrechetDistance(candidate.route_shape, source.route_shape) BETWEEN 150 AND 250
            ))::int AS near
          FROM activity AS source
          JOIN activity AS candidate ON candidate.id = source.id
            OR (
              ST_DWithin(candidate.route_start, source.route_start, 120)
              AND ST_DWithin(candidate.route_end, source.route_end, 120)
              AND candidate.route_length / source.route_length BETWEEN 0.88 AND 1.14
            )
          GROUP BY source.id
        `.execute(db);
        const expected = new Map(rows.map(({ id, matches }) => [id, matches]));
        // Or this would show little: there are matches besides an activity itself, and many pairs near the tolerance.
        expect(rows.filter(({ matches }) => matches.length > 1).length).toBeGreaterThan(10);
        expect(rows.reduce((total, { near }) => total + near, 0)).toBeGreaterThan(20);

        await db.deleteFrom('activity_route_match').execute();
        await activities.recomputeRouteMatches(ids);
        for (const id of ids) {
          await expect(storedMatchesOf(id)).resolves.toEqual(expected.get(id));
        }
      });

      it.each([
        ['east', 1, 0],
        ['west', -1, 0],
        ['north', 0, 1],
        ['south', 0, -1],
      ])('matches a route up to 200 metres further %s and no further', async (_, east, north) => {
        const first = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'route', track(loop));
        const near = await createActivity(
          new Date('2024-01-02T08:00:00.000Z'),
          'just near enough',
          shiftedTrack(loop, 199 * east, 199 * north),
        );
        await expect(storedMatchesOf(first)).resolves.toEqual([first, near].toSorted());

        // On the other side, so that it is not near the second one either.
        const far = await createActivity(
          new Date('2024-01-03T08:00:00.000Z'),
          'just too far',
          shiftedTrack(loop, -201 * east, -201 * north),
        );
        await expect(storedMatchesOf(first)).resolves.toEqual([first, near].toSorted());
        await expect(storedMatchesOf(far)).resolves.toEqual([far]);
      });

      it('matches a route inside another whichever of the two is computed', async () => {
        const inside: [number, number][] = [
          [80, 80],
          [1920, 80],
          [1920, 1420],
          [80, 1420],
          [80, 80],
        ];
        const outer = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'outer', track(loop));
        const inner = await createActivity(new Date('2024-01-02T08:00:00.000Z'), 'inner', track(inside));

        for (const computed of [outer, inner]) {
          await db.deleteFrom('activity_route_match').execute();
          await activities.recomputeRouteMatches([computed]);
          await expect(storedMatchesOf(computed)).resolves.toEqual([outer, inner].toSorted());
        }
      });
    });

    describe('when two people use the same route', () => {
      const route: [number, number][] = [
        [0, 0],
        [2000, 0],
        [2000, 1500],
        [0, 1500],
        [0, 0],
      ];
      let otherUser: AuthenticatedUser;

      beforeEach(async () => {
        otherUser = await factory.newUser();
      });

      const createActivities = async () => ({
        first: await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'own', track(route)),
        theirs: await factory.newActivity(otherUser.id, new Date('2024-01-02T08:00:00.000Z'), 'theirs', track(route)),
        again: await createActivity(new Date('2024-01-03T08:00:00.000Z'), 'own again', track(route)),
      });

      it('matches the activities of each only with their own, whoever is computed', async () => {
        const { first, theirs, again } = await createActivities();

        for (const computed of [[first], [theirs], [again], [first, theirs, again]]) {
          await activities.recomputeRouteMatches(computed);
          await expect(storedMatchesOf(first)).resolves.toEqual([first, again].toSorted());
          await expect(storedMatchesOf(again)).resolves.toEqual([first, again].toSorted());
          await expect(storedMatchesOf(theirs)).resolves.toEqual([theirs]);
        }
      });

      it('counts the activities it lists', async () => {
        const { first, theirs, again } = await createActivities();

        for (const [id, userId, listed] of [
          [first, testUser.id, [first, again]],
          [theirs, otherUser.id, [theirs]],
        ] as const) {
          const matches = await sut.listMatchedRoutes(id, userId);
          expect(matches?.activities?.map((activity) => activity.id)).toEqual(listed);
          await expect(sut.getById(id, userId)).resolves.toMatchObject({ matchedRouteCount: listed.length });
        }

        // A follower sees how often the athlete used the route, without their own activities on it.
        await db.insertInto('user_follow').values({ follower_id: otherUser.id, followee_id: testUser.id }).execute();
        await expect(sut.getById(first, otherUser.id)).resolves.toMatchObject({ matchedRouteCount: 2 });
      });

      it('finds an own activity behind as many nearer ones of someone else as are compared', async () => {
        const first = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'own', track(route));
        const theirs = await factory.newActivity(
          otherUser.id,
          new Date('2024-01-02T08:00:00.000Z'),
          'theirs',
          shiftedTrack(route, 50, 0),
        );
        await sql`
          WITH copied AS (
            INSERT INTO upload (checksum, original_name, byte_size, storage_path, user_id)
            SELECT gen_random_uuid()::text, 'copy.fit', 1, 'seed/copy.fit', ${otherUser.id}
            FROM generate_series(2, ${ROUTE_CANDIDATE_LIMIT}::int)
            RETURNING id
          )
          INSERT INTO activity (upload_id, user_id, sport, name, started_at, track)
          SELECT copied.id, theirs.user_id, theirs.sport, 'copy', theirs.started_at, theirs.track
          FROM copied, activity AS theirs
          WHERE theirs.id = ${theirs}
        `.execute(db);
        // Each of the two has all of the other person's activities nearer than the other one.
        const again = await createActivity(new Date('2024-01-03T08:00:00.000Z'), 'again', shiftedTrack(route, 100, 0));
        await activities.recomputeRouteMatches([first, again]);

        const matches = await serviceApi.listMatchedRoutes({ id: again });
        expect(matches.activities?.map(({ id }) => id)).toEqual([first, again]);
        const detail = await serviceApi.getById({ id: again });
        expect(detail.matchedRouteCount).toBe(2);
      });
    });

    it('stores the best efforts of a new activity along with it, without one that the table refuses', async () => {
      const upload = await uploads.create({
        checksum: 'efforts',
        original_name: 'efforts.fit',
        byte_size: 1,
        storage_path: 'activities/efforts.fit',
        user_id: testUser.id,
      });

      // The fastest 400 metres begin ten seconds before the activity does, the fastest kilometre after.
      const id = await activities.create({
        activity: {
          upload_id: upload.id,
          sport: ActivityType.Run,
          name: 'efforts',
          started_at: new Date('2024-02-01T08:00:00.000Z'),
          timezone_offset_minutes: 0,
          user_id: testUser.id,
        },
        streams: [
          { type: StreamType.Distance, data: [0, 400, 1000, 2000] },
          { type: StreamType.Time, data: [-10, 40, 240, 440] },
        ],
        laps: [],
        metrics: { ...defaultMetrics, distance: 2000, elapsed_time: 400 },
        completesUpload: true,
      });

      const efforts = await activities.getBestEffortsOf([id]);
      expect(efforts.find(({ type }) => type === '1k')).toMatchObject({ elapsed_time: 200, start_time: 240 });
      expect(efforts.map(({ type }) => type)).not.toContain('400m');
      await expect(uploads.getById(upload.id)).resolves.toMatchObject({ status: 'parsed' });
    });

    it('recomputes overlapping route matches concurrently without deadlocking', async () => {
      const route: ActivityStreamInput[] = [
        { type: StreamType.Latitude, data: [59.3293, 59.333, 59.337, 59.3293] },
        { type: StreamType.Longitude, data: [18.0686, 18.074, 18.07, 18.0686] },
      ];
      const ids = await Promise.all([
        createActivity(new Date('2024-01-01T08:00:00.000Z'), 'first overlapping route', route),
        createActivity(new Date('2024-02-01T08:00:00.000Z'), 'second overlapping route', route),
        createActivity(new Date('2024-03-01T08:00:00.000Z'), 'third overlapping route', route),
      ]);

      await expect(Promise.all(ids.map((id) => activities.recomputeRouteMatches([id])))).resolves.toEqual(
        ids.map((id) => [id]),
      );

      await expect(
        db
          .selectFrom('activity_route_match')
          .select(({ fn }) => fn.countAll<number>().as('count'))
          .where('activity_id', '=', ids[0])
          .executeTakeFirstOrThrow(),
      ).resolves.toEqual({ count: 3 });
    });

    it('returns no route matches for an activity without GPS data', async () => {
      const activityId = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'indoor run');

      const activity = await serviceApi.getById({ id: activityId });

      expect(activity.matchedRouteCount).toBe(0);
    });

    it('does not compute missing best efforts while reading an activity', async () => {
      const activityId = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'older run', [
        { type: StreamType.Distance, data: [0, 400, 1000] },
        { type: StreamType.Time, data: [0, 100, 250] },
      ]);
      await db.deleteFrom('activity_best_effort').where('activity_id', '=', activityId).execute();

      const activity = await serviceApi.getById({ id: activityId });

      expect(activity.bestEfforts).toEqual([]);
      await expect(
        db.selectFrom('activity_best_effort').selectAll().where('activity_id', '=', activityId).execute(),
      ).resolves.toEqual([]);
    });
  });

  describe('PUT /activities/:id', () => {
    it('updates the activity name and description', async () => {
      const activityId = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'before');

      const updated = await serviceApi.updateById({ id: activityId }, { name: 'after', description: 'A lovely run' });

      expect(updated.id).toBe(activityId);
      expect(updated.name).toBe('after');
      expect(updated.description).toBe('A lovely run');
    });

    it('updates sport and startedAt', async () => {
      const activityId = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'before');

      const updated = await serviceApi.updateById(
        { id: activityId },
        {
          sport: ActivityType.TrailRun,
          startedAt: '2024-01-01T10:15:00.000Z',
        },
      );
      await jobs.waitForQueueCompletion(
        QueueName.ActivityParsing,
        QueueName.ActivityEnrichment,
        QueueName.ActivityRanking,
      );

      expect(updated.sport).toBe('trail_run');
      expect(updated.startedAt).toBe('2024-01-01T10:15:00.000Z');
    });

    it('removes and recomputes running best efforts when the activity type changes', async () => {
      const activityId = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'before', [
        { type: StreamType.Distance, data: [0, 400, 1000] },
        { type: StreamType.Time, data: [0, 100, 250] },
      ]);
      const initialActivity = await serviceApi.getById({ id: activityId });
      expect(initialActivity.bestEfforts).toHaveLength(3);

      await serviceApi.updateById({ id: activityId }, { sport: ActivityType.Ride });
      await jobs.waitForQueueCompletion(
        QueueName.ActivityParsing,
        QueueName.ActivityEnrichment,
        QueueName.ActivityRanking,
      );
      const rideActivity = await serviceApi.getById({ id: activityId });
      expect(rideActivity.bestEfforts?.map(({ type }) => type)).toEqual(['longest_ride', 'elevation_gain']);

      await serviceApi.updateById({ id: activityId }, { sport: ActivityType.Run });
      await jobs.waitForQueueCompletion(
        QueueName.ActivityParsing,
        QueueName.ActivityEnrichment,
        QueueName.ActivityRanking,
      );
      const runActivity = await serviceApi.getById({ id: activityId });
      expect(runActivity.bestEfforts).toHaveLength(3);
    });

    it('queues ranking exclusion changes and refreshes the activity feed podium', async () => {
      const goldId = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'gold', [
        { type: StreamType.Distance, data: [0, 5000] },
        { type: StreamType.Time, data: [0, 1300] },
      ]);
      await createActivity(new Date('2024-02-01T08:00:00.000Z'), 'silver', [
        { type: StreamType.Distance, data: [0, 5000] },
        { type: StreamType.Time, data: [0, 1400] },
      ]);
      await createActivity(new Date('2024-03-01T08:00:00.000Z'), 'bronze', [
        { type: StreamType.Distance, data: [0, 5000] },
        { type: StreamType.Time, data: [0, 1500] },
      ]);

      await serviceApi.updateById({ id: goldId }, { excludeFromRankings: true });

      // The request keeps the efforts and takes their medals away. The others move up in the worker.
      const immediatelyHidden = await serviceApi.listRecent({ limit: 50 });
      expect(immediatelyHidden.activities.find(({ id }) => id === goldId)?.topBestEfforts).toEqual([]);
      const immediateDetail = await serviceApi.getById({ id: goldId });
      expect(immediateDetail.bestEfforts).not.toHaveLength(0);
      expect(
        immediateDetail.bestEfforts?.every(
          ({ overallRank, yearRank }) => overallRank === UNRANKED && yearRank === UNRANKED,
        ),
      ).toBe(true);

      await jobs.waitForQueueCompletion(
        QueueName.ActivityParsing,
        QueueName.ActivityEnrichment,
        QueueName.ActivityRanking,
      );
      const afterAdd = await serviceApi.listRecent({ limit: 50 });
      expect(afterAdd.activities.find(({ id }) => id === goldId)?.topBestEfforts).toEqual([]);
      const goldActivity = await serviceApi.getById({ id: goldId });
      expect(goldActivity.bestEfforts).toEqual(expect.arrayContaining([expect.objectContaining({ type: '5k' })]));
      const effortsAfterAdd = await serviceApi.listBestEfforts({ sport: 'run', type: '5k' });
      expect(effortsAfterAdd.efforts.map(({ activityName, overallRank }) => ({ activityName, overallRank }))).toEqual([
        { activityName: 'silver', overallRank: 1 },
        { activityName: 'bronze', overallRank: 2 },
      ]);

      await serviceApi.updateById({ id: goldId }, { excludeFromRankings: false });
      // Re-enabling ranking also queues a ranking; do not rely on the
      // request thread to make the old podium correct.
      await jobs.waitForQueueCompletion(
        QueueName.ActivityParsing,
        QueueName.ActivityEnrichment,
        QueueName.ActivityRanking,
      );

      const afterRemove = await serviceApi.listRecent({ limit: 50 });
      expect(afterRemove.activities.find(({ id }) => id === goldId)?.topBestEfforts).toEqual(
        expect.arrayContaining([expect.objectContaining({ overallRank: 1 })]),
      );
      const effortsAfterRemove = await serviceApi.listBestEfforts({ sport: 'run', type: '5k' });
      expect(
        effortsAfterRemove.efforts.map(({ activityName, overallRank }) => ({ activityName, overallRank })),
      ).toEqual([
        { activityName: 'gold', overallRank: 1 },
        { activityName: 'silver', overallRank: 2 },
        { activityName: 'bronze', overallRank: 3 },
      ]);
    });

    it('leaves everything computed in place when the editor is saved with only a new name', async () => {
      const streams = fiveKStreams(1300);
      const activityId = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'before', streams);
      const matchedId = await createActivity(new Date('2024-01-02T08:00:00.000Z'), 'other', fiveKStreams(1400));
      await db
        .insertInto('activity_route_match')
        .values({ activity_id: activityId, matched_activity_id: matchedId })
        .execute();
      const before = await activities.getById(activityId);
      const effortsBefore = await activities.getBestEffortsOf([activityId]);
      const queueAll = vi.spyOn(jobs, 'queueAll');

      try {
        // The apps send every field, changed or not.
        const editor = { sport: ActivityType.Run, excludeFromRankings: false, tags: [] } as const;
        await serviceApi.updateById({ id: activityId }, { ...editor, tags: [], name: 'after' });
        const renamed = await activities.getById(activityId);
        expect(renamed).toEqual({
          ...before,
          name: 'after',
          revision: before!.revision + 1,
          updated_at: expect.anything(),
        });

        // Saving the same again changes nothing at all.
        await serviceApi.updateById({ id: activityId }, { ...editor, tags: [], name: 'after' });
        await expect(activities.getById(activityId)).resolves.toEqual(renamed);

        expect(queueAll).not.toHaveBeenCalled();
        await expect(activities.getBestEffortsOf([activityId])).resolves.toEqual(effortsBefore);
        await expect(
          db.selectFrom('activity_route_match').selectAll().where('activity_id', '=', activityId).execute(),
        ).resolves.toEqual([{ activity_id: activityId, matched_activity_id: matchedId }]);
      } finally {
        queueAll.mockRestore();
      }
    });

    it('refreshes persisted ranking years after the activity date changes', async () => {
      const activityId = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'dated run', [
        { type: StreamType.Distance, data: [0, 1000] },
        { type: StreamType.Time, data: [0, 250] },
      ]);

      await serviceApi.updateById({ id: activityId }, { startedAt: '2025-01-01T08:00:00.000Z' });
      await jobs.waitForQueueCompletion(
        QueueName.ActivityParsing,
        QueueName.ActivityEnrichment,
        QueueName.ActivityRanking,
      );

      await expect(
        db
          .selectFrom('activity_best_effort')
          .select('year')
          .where('activity_id', '=', activityId)
          .where('type', '=', '1k')
          .executeTakeFirstOrThrow(),
      ).resolves.toEqual({ year: 2025 });
    });

    it('returns no activity for a missing activity id', async () => {
      await expect(sut.updateById(MISSING_UUID, testUser.id, { name: 'x' })).resolves.toBeUndefined();
    });

    it('does not allow another user to update an activity', async () => {
      const activityId = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'owner activity');
      const otherUser = await factory.newUser();

      await expect(
        sut.updateById(activityId, otherUser.id, { name: 'changed by another user' }),
      ).resolves.toBeUndefined();
      await expect(activities.getById(activityId)).resolves.toMatchObject({ name: 'owner activity' });
    });

    it('rejects incompatible long-run tags and deduplicates valid tags', async () => {
      const activityId = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'ride', [], ActivityType.Ride);

      await expect(serviceApi.updateById({ id: activityId }, { tags: ['long_run'] })).rejects.toThrow(
        'Long Run is only available for run activities',
      );

      const updated = await serviceApi.updateById({ id: activityId }, { tags: ['race', 'race'] });
      expect(updated.tags).toEqual(['race']);
    });

    it('rejects unknown tags before changing the activity', async () => {
      const activityId = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'tagged run');

      await expect(sut.updateById(activityId, testUser.id, { tags: ['not-a-tag' as 'race'] })).rejects.toThrow(
        'Unknown activity tag',
      );
      await expect(activities.getById(activityId)).resolves.toMatchObject({ tags: [] });
    });
  });

  describe('activity workers', () => {
    it('skips parsing when the source upload no longer exists', async () => {
      await expect(sut.handleActivityParse({ id: MISSING_UUID })).resolves.toBe(JobStatus.Skipped);
    });

    it('skips metric work when the source upload is missing', async () => {
      const activityId = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'missing source');
      const activity = await activities.getById(activityId);
      expect(activity).toBeDefined();
      const getById = vi.spyOn(uploads, 'getById').mockResolvedValueOnce(undefined);

      await expect(sut.handleActivityMetricCompute({ id: activityId })).resolves.toBe(JobStatus.Skipped);
      getById.mockRestore();
    });

    it('skips manual creation when the job has no owner', async () => {
      await expect(
        sut.handleActivityManualCreate({
          id: crypto.randomUUID(),
          activitySport: ActivityType.Run,
          startedAt: '2024-01-01T08:00:00.000Z',
          elapsedTime: 0,
        }),
      ).rejects.toThrow('Manual activity job has no owner');
    });

    it('adds a hand-entered activity from a takeout only when the account does not have it', async () => {
      const activityId = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'by hand');
      const other = await factory.newUser();

      await expect(restoreFromTakeout(testUser.id, `kondis:${activityId}`)).resolves.toBe(JobStatus.Skipped);
      await expect(restoreFromTakeout(testUser.id, 'kondis:not-an-id')).resolves.toBe(JobStatus.Success);
      await expect(restoreFromTakeout(other.id, `kondis:${activityId}`)).resolves.toBe(JobStatus.Success);
      await expect(restoreFromTakeout(other.id, `kondis:${activityId}`)).resolves.toBe(JobStatus.Skipped);
    });

    it('creates a manual activity with null average speed for zero distance and time', async () => {
      const activityId = crypto.randomUUID();
      await expect(
        sut.handleActivityManualCreate({
          id: activityId,
          userId: testUser.id,
          activitySport: ActivityType.Run,
          startedAt: '2024-01-01T08:00:00.000Z',
          elapsedTime: 0,
          movingTime: 0,
          distance: 0,
        }),
      ).resolves.toBe(JobStatus.Success);

      const activity = await activities.getById(activityId);
      expect(activity).toBeDefined();
      await expect(
        db
          .selectFrom('activity_metric')
          .select('avg_speed')
          .where('activity_id', '=', activityId)
          .executeTakeFirstOrThrow(),
      ).resolves.toMatchObject({ avg_speed: null });
    });
  });

  describe('DELETE /activities/:id', () => {
    it('deletes the source upload row through cascade flow', async () => {
      const activityId = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'to-delete');
      const activityBefore = await activities.getById(activityId);
      expect(activityBefore).toBeDefined();

      await serviceApi.deleteById({ id: activityId });

      expect(await uploads.getById(activityBefore!.upload_id)).toBeUndefined();
    });

    it('refreshes persisted rankings after deletion', async () => {
      const firstId = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'first', [
        { type: StreamType.Distance, data: [0, 1000] },
        { type: StreamType.Time, data: [0, 230] },
      ]);
      const secondId = await createActivity(new Date('2024-02-01T08:00:00.000Z'), 'second', [
        { type: StreamType.Distance, data: [0, 1000] },
        { type: StreamType.Time, data: [0, 240] },
      ]);

      await serviceApi.deleteById({ id: firstId });
      await jobs.waitForQueueCompletion(
        QueueName.ActivityParsing,
        QueueName.ActivityEnrichment,
        QueueName.ActivityRanking,
      );

      await expect(
        db
          .selectFrom('activity_best_effort')
          .select(['overall_rank', 'year_rank'])
          .where('activity_id', '=', secondId)
          .where('type', '=', '1k')
          .executeTakeFirstOrThrow(),
      ).resolves.toEqual({ overall_rank: 1, year_rank: 1 });
    });

    it('returns false for a missing activity id', async () => {
      await expect(serviceApi.deleteById({ id: MISSING_UUID })).resolves.toBe(false);
    });

    it('does not allow another user to delete an activity', async () => {
      const activityId = await createActivity(new Date('2024-01-01T08:00:00.000Z'), 'owner activity');
      const otherUser = await factory.newUser();

      await expect(sut.deleteById(activityId, otherUser.id)).resolves.toBe(false);
      await expect(activities.getById(activityId)).resolves.toBeDefined();
    });
  });

  describe('parsing every upload again', () => {
    it('replaces what came from the file and keeps edits, photos, comments and likes', async () => {
      const { id, path } = await parseFile(20);
      await sut.updateById(id, testUser.id, {
        name: 'My race',
        description: 'Windy',
        sport: ActivityType.TrailRun,
        startedAt: new Date('2024-05-01T09:00:00.000Z'),
        mapType: ActivityMapType.Heatmap,
        tags: ['race'],
      });
      await db.insertInto('activity_comment').values({ activity_id: id, user_id: testUser.id, body: 'Nice' }).execute();
      await db.insertInto('activity_like').values({ activity_id: id, user_id: testUser.id }).execute();
      await db
        .insertInto('activity_image')
        .values({ activity_id: id, checksum: 'photo', original_name: 'photo.jpg' })
        .execute();
      const before = (await activities.getById(id))!;
      await writeFile(path, gpxTrack(60));

      await reparseAll();

      const after = (await activities.getById(id))!;
      expect(after).toMatchObject({
        name: 'My race',
        description: 'Windy',
        sport: ActivityType.TrailRun,
        started_at: before.started_at,
        map_type: ActivityMapType.Heatmap,
        tags: ['race'],
        created_at: before.created_at,
      });
      expect(after.metrics!.distance).toBeGreaterThan(before.metrics!.distance! * 2);
      expect(after.route_matches_computed_at).not.toBeNull();
      const streams = await activities.getStreams(id, [StreamType.Latitude]);
      expect(streams[0].data).toHaveLength(60);
      await expect(
        db.selectFrom('activity_best_effort').select('overall_rank').where('type', '=', '5k').execute(),
      ).resolves.toEqual([{ overall_rank: 1 }]);
      for (const table of ['activity_comment', 'activity_like', 'activity_image'] as const) {
        await expect(db.selectFrom(table).select('activity_id').execute(), table).resolves.toEqual([
          { activity_id: id },
        ]);
      }
    });

    it('keeps activities that have no file or whose file is gone', async () => {
      const manualId = crypto.randomUUID();
      await sut.handleActivityManualCreate({
        id: manualId,
        userId: testUser.id,
        activitySport: ActivityType.Yoga,
        startedAt: '2024-05-02T08:00:00.000Z',
        elapsedTime: 1800,
      });
      const { id, path, uploadId } = await parseFile(20);
      await rm(path);
      const before = await activities.getById(id);

      // A manual activity shares its id with its upload.
      for (const upload of [uploadId, manualId]) {
        await expect(sut.handleActivityParse({ id: upload, force: true })).rejects.toThrow();
      }

      await expect(activities.getById(manualId)).resolves.toBeDefined();
      await expect(activities.getById(id)).resolves.toMatchObject({ metrics: before!.metrics, name: before!.name });
      await expect(uploads.getById(uploadId)).resolves.toMatchObject({ status: 'parsed' });
    });
  });
});
