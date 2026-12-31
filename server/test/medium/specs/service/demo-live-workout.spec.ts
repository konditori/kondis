import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEMO_ACTIVITIES, DEMO_USERS, JOHN_USER_ID } from 'src/demo/demo-data';
import { provisionDemoData } from 'src/demo/demo-provisioner';
import { DEMO_LIVE_WORKOUT, DEMO_WORKOUTS } from 'src/demo/demo-workouts';
import { DEMO_LIVE_WORKOUT_CYCLE_MS, demoLiveWorkoutAt, syncDemoLiveWorkout } from 'src/demo/live-workout';
import type { PromiseService } from 'src/effect';
import { ActivityType } from 'src/enum';
import { ActivityRepository } from 'src/repositories/activity.repository';
import { MediaRepository } from 'src/repositories/media.repository';
import { PostgresRealtimeRepository } from 'src/repositories/node/postgres-realtime.repository';
import { SessionRepository } from 'src/repositories/session.repository';
import { SocialRepository } from 'src/repositories/social.repository';
import { UploadRepository } from 'src/repositories/upload.repository';
import { UserRepository } from 'src/repositories/user.repository';
import { LiveService } from 'src/services/live-activity.service';
import { StrengthService } from 'src/services/strength.service';
import type { KondisDatabase } from 'src/types';

import { createTestApp, type TestApp } from 'test/medium/test-app';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';

describe('demo strength workouts', () => {
  let db: KondisDatabase;
  let testApp: TestApp;
  let strengthService: PromiseService<StrengthService>;
  let liveActivityService: PromiseService<LiveService>;
  const { ownerId } = DEMO_LIVE_WORKOUT;
  const sets = DEMO_LIVE_WORKOUT.exercises.flatMap((exercise) => exercise.sets);
  // The start of a workout, a while ago, so that nothing is left of it in the future.
  const { startedAt } = demoLiveWorkoutAt(Date.now() - 2 * DEMO_LIVE_WORKOUT_CYCLE_MS);

  // The other specs of this worker share the database, and resetting it keeps the users.
  const removeDemo = async () => {
    await resetMediumTestDatabase(db);
    const ids = DEMO_USERS.map(({ id }) => id);
    await db.deleteFrom('user').where('id', 'in', ids).execute();
  };

  beforeAll(async () => {
    db = createMediumTestDatabase();
    testApp = await createTestApp();
    strengthService = testApp.get(StrengthService) as PromiseService<StrengthService>;
    liveActivityService = testApp.get(LiveService) as PromiseService<LiveService>;
    await removeDemo();
    await provisionDemoData({
      database: db,
      activities: new ActivityRepository(db),
      imageMetadata: Object.fromEntries(DEMO_ACTIVITIES.map(({ slug }) => [slug, []])),
      images: new MediaRepository(db),
      uploads: new UploadRepository(db),
      social: new SocialRepository(db),
      sessions: new SessionRepository(db),
      users: new UserRepository(db),
    });
    for (const userId of new Set(DEMO_WORKOUTS.map((workout) => workout.ownerId))) {
      await strengthService.handleRecordsRecompute({ userId });
    }
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.spyOn(testApp.get(PostgresRealtimeRepository), 'emit').mockResolvedValue();
    await db.deleteFrom('strength_workout').where('status', '=', 'active').execute();
    await db.deleteFrom('live_activity').execute();
  });

  afterAll(async () => {
    await removeDemo();
    await testApp?.destroy();
    await db?.destroy();
  });

  const sync = (now: number) =>
    syncDemoLiveWorkout({ database: db, liveActivityService, strengthService } as never, now);
  const live = async () => {
    const activities = await liveActivityService.list(JOHN_USER_ID);
    return activities.filter(({ strength }) => strength !== null);
  };

  it('seeds a finished workout for every spec, with its sets', async () => {
    const activities = await db
      .selectFrom('activity')
      .select('id')
      .where('sport', '=', ActivityType.WeightTraining)
      .execute();
    expect(activities.map(({ id }) => id).toSorted()).toEqual(
      DEMO_WORKOUTS.map(({ activityId }) => activityId).toSorted(),
    );
    const { workouts } = await strengthService.listWorkouts(JOHN_USER_ID, undefined, 20);
    expect(workouts[0]).toMatchObject({ name: 'Triple digits on the squat', summary: { setCount: 13 } });
    expect(workouts[0]!.summary!.recordCount).toBeGreaterThan(0);
  });

  it('shows followers one workout that moves on with the clock and sets records', async () => {
    await sync(startedAt);
    const [started] = await live();
    expect(started).toMatchObject({ athlete: { id: ownerId }, status: 'recording', strength: { setsDone: 0 } });
    const planned = sets.filter(({ kind }) => kind !== 'warmup').length;
    expect(started!.strength!.setsPlanned).toBe(planned);

    await sync(startedAt + 20 * 60_000);
    const [halfway] = await live();
    expect(halfway!.id).toBe(started!.id);
    expect(halfway!.strength!.setsDone).toBeGreaterThan(0);
    expect(halfway!.strength!.setsDone).toBeLessThan(planned);

    await sync(startedAt + DEMO_LIVE_WORKOUT_CYCLE_MS - 1);
    const shown = await live();
    expect(shown).toHaveLength(1);
    expect(shown[0]!.strength).toMatchObject({ setsDone: planned, lastSet: { weightKg: 210, reps: 1 } });
    expect(
      shown[0]!.strength!.lifts!.map(({ exerciseName, barKg, sets }) => [exerciseName, barKg, sets.at(-1)]),
    ).toEqual([
      ['Squat', 20, { weightKg: 155, reps: 3 }],
      ['Bench press', 20, { weightKg: 107.5, reps: 2 }],
      ['Deadlift', 20, { weightKg: 210, reps: 1 }],
    ]);
    expect(new Set(shown[0]!.strength!.records.map(({ exerciseName }) => exerciseName))).toEqual(
      new Set(['Squat', 'Bench press', 'Deadlift']),
    );
  });

  it('announces a set once, however many ticks follow it', async () => {
    const emit = vi.spyOn(testApp.get(PostgresRealtimeRepository), 'emit').mockResolvedValue();
    await sync(startedAt + 60_000);
    emit.mockClear();
    await sync(startedAt + 70_000);
    expect(emit).not.toHaveBeenCalled();
  });

  it('replaces the workout when its time is up and keeps nothing of the last one', async () => {
    await sync(startedAt);
    const [first] = await live();
    await sync(startedAt + DEMO_LIVE_WORKOUT_CYCLE_MS);
    const [second, ...others] = await live();
    expect(others).toEqual([]);
    expect(second!.strength!.workoutId).not.toBe(first!.strength!.workoutId);
    const rows = await db.selectFrom('live_activity').select('id').where('user_id', '=', ownerId).execute();
    expect(rows).toEqual([{ id: second!.id }]);
    const workouts = await db
      .selectFrom('strength_workout')
      .select('id')
      .where('user_id', '=', ownerId)
      .where('status', '!=', 'finished')
      .execute();
    expect(workouts).toHaveLength(1);
  });

  it('starts one workout when two ticks arrive together', async () => {
    await Promise.allSettled([sync(startedAt + 60_000), sync(startedAt + 60_000)]);
    await sync(startedAt + 70_000);
    const shown = await live();
    expect(shown).toHaveLength(1);
    expect(shown[0]!.strength).toMatchObject({ lastSet: { weightKg: 60, reps: 5 } });
  });
});
