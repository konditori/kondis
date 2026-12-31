import { sql } from 'kysely';

import { AUTHENTICATED_USER_COLUMNS, toAuthenticatedUser } from 'src/auth';
import {
  DEMO_ACTIVITIES,
  DEMO_ACTIVITY_IMAGE_IDS,
  DEMO_IMAGE_MIME_TYPE,
  DEMO_PASSWORD_HASH,
  DEMO_SESSION_TOKEN_HASH,
  DEMO_UPLOAD_IDS,
  DEMO_USERS,
  JOHN_USER_ID,
  SESSION_ID,
} from 'src/demo/demo-data';
import { DEMO_WORKOUTS, findDemoExercises, type DemoWorkout } from 'src/demo/demo-workouts';
import { ActivityType, JobName } from 'src/enum';
import { ActivityRepository } from 'src/repositories/activity.repository';
import { MediaRepository } from 'src/repositories/media.repository';
import { PostgresJobRepository } from 'src/repositories/postgres-job.repository';
import { SessionRepository } from 'src/repositories/session.repository';
import { SocialRepository } from 'src/repositories/social.repository';
import { StrengthRepository } from 'src/repositories/strength.repository';
import { UploadRepository } from 'src/repositories/upload.repository';
import { UserRepository } from 'src/repositories/user.repository';
import { STRENGTH_CHECKSUM_PREFIX } from 'src/strength/types';
import { buildSummary, orderSets } from 'src/strength/workout';
import type { ActivityStreamInput, KondisDatabase, KondisExecutor } from 'src/types';
import { directActivityRows } from 'src/utils/direct-activity';
import { haversineDistance } from 'src/utils/geo';

export { SESSION_ID as DEMO_SESSION_ID } from 'src/demo/demo-data';

export type DemoImageMetadata = {
  originalName: string;
  storagePath: string;
  byteSize: number;
  width: number;
  height: number;
};

export type DemoProvisioningDependencies = {
  database: KondisDatabase;
  activities: ActivityRepository;
  imageMetadata: Readonly<Record<string, readonly DemoImageMetadata[]>>;
  images: MediaRepository;
  uploads: UploadRepository;
  social: SocialRepository;
  sessions: SessionRepository;
  users: UserRepository;
};

type DemoActivityData = {
  streams: ActivityStreamInput[];
  laps: {
    lap_index: number;
    started_at: Date;
    elapsed_time: number;
    moving_time: number;
    distance: number;
    avg_hr: number;
    max_hr: number;
    avg_power: number;
    avg_speed_mps: number;
  }[];
};

const demoActivityProgress = (ratio: number): number => {
  const variation = Math.sin(ratio * Math.PI * 5) * 0.012 + Math.sin(ratio * Math.PI * 13) * 0.004;
  return Math.min(1, Math.max(0, ratio + variation * ratio * (1 - ratio)));
};

const interpolateDemoRoute = (
  route: (typeof DEMO_ACTIVITIES)[number]['route'],
  distances: readonly number[],
  targetDistance: number,
) => {
  let distanceBefore = 0;
  for (let index = 1; index < route.length; index += 1) {
    const distance = distances[index - 1]!;
    if (distanceBefore + distance >= targetDistance || index === route.length - 1) {
      const before = route[index - 1]!;
      const after = route[index]!;
      const remainder = distance === 0 ? 0 : (targetDistance - distanceBefore) / distance;
      return [
        before[0] + (after[0] - before[0]) * remainder,
        before[1] + (after[1] - before[1]) * remainder,
        before[2] + (after[2] - before[2]) * remainder,
      ] as const;
    }
    distanceBefore += distance;
  }
  return route.at(-1)!;
};

const createDemoActivityData = (spec: (typeof DEMO_ACTIVITIES)[number]): DemoActivityData => {
  const distances = spec.route.slice(1).map((point, index) => {
    const before = spec.route[index]!;
    return haversineDistance(before[0], before[1], point[0], point[1]);
  });
  const distanceM = distances.reduce((total, distance) => total + distance, 0);
  const averageSpeed = distanceM / spec.elapsedTimeS;
  const recordCount = Math.max(121, Math.floor(spec.elapsedTimeS / 5) + 1);
  const data: Record<ActivityStreamInput['type'], number[]> = {
    time: [],
    latitude: [],
    longitude: [],
    altitude: [],
    distance: [],
    speed: [],
    heartrate: [],
    cadence: [],
    power: [],
    temperature: [],
  };
  for (let index = 0; index < recordCount; index += 1) {
    const ratio = index / (recordCount - 1);
    const progress = demoActivityProgress(ratio);
    const [latitude, longitude, altitude] = interpolateDemoRoute(spec.route, distances, distanceM * progress);
    data.time.push(Math.round(spec.elapsedTimeS * ratio));
    data.latitude.push(latitude);
    data.longitude.push(longitude);
    data.altitude.push(altitude);
    data.distance.push(distanceM * progress);
    data.speed.push(averageSpeed * (1 + Math.sin(ratio * Math.PI * 4) * 0.04 + Math.sin(ratio * Math.PI * 11) * 0.015));
    data.heartrate.push(spec.averageHeartRate + Math.sin(ratio * Math.PI * 2) * 5 + Math.sin(ratio * Math.PI * 7) * 2);
    data.cadence.push(spec.averageCadence + Math.sin(ratio * Math.PI * 6) * 4);
    data.power.push(spec.averagePower > 0 ? spec.averagePower + Math.sin(ratio * Math.PI * 3) * 25 : 0);
    data.temperature.push(12 - altitude / 100);
  }
  return {
    streams: Object.entries(data).map(([type, values]) => ({
      type: type as ActivityStreamInput['type'],
      data: values,
    })),
    laps: [
      {
        lap_index: 0,
        started_at: spec.startedAt,
        elapsed_time: spec.elapsedTimeS,
        moving_time: spec.elapsedTimeS - 30,
        distance: distanceM,
        avg_hr: spec.averageHeartRate,
        max_hr: spec.maximumHeartRate,
        avg_power: spec.averagePower,
        avg_speed_mps: averageSpeed,
      },
    ],
  };
};

export const getDemoUser = async (database: KondisDatabase) => {
  const user = await database
    .selectFrom('user')
    .select(AUTHENTICATED_USER_COLUMNS)
    .where('id', '=', JOHN_USER_ID)
    .executeTakeFirst();
  if (!user) {
    throw new Error(`Demo database is not seeded; expected ${JOHN_USER_ID}`);
  }
  return toAuthenticatedUser(user);
};

const provisionSocial = async (
  social: SocialRepository,
  executor: KondisExecutor,
  activityId: string,
  spec: Pick<DemoWorkout, 'comments' | 'likes' | 'startedAt'>,
): Promise<void> => {
  for (const [commentIndex, comment] of spec.comments.entries()) {
    const createdAt = new Date(spec.startedAt.getTime() + (commentIndex + 1) * 60 * 60 * 1000);
    await social.createComment(
      {
        activity_id: activityId,
        user_id: comment.userId,
        body: comment.body,
        created_at: createdAt,
        updated_at: createdAt,
      },
      executor,
    );
  }
  for (const likeUserId of spec.likes) {
    await executor.insertInto('activity_like').values({ activity_id: activityId, user_id: likeUserId }).execute();
  }
};

const provisionActivity = async (
  { database, activities, imageMetadata, images, uploads, social }: DemoProvisioningDependencies,
  executor: KondisExecutor,
  userId: string,
  spec: (typeof DEMO_ACTIVITIES)[number],
): Promise<void> => {
  const data = createDemoActivityData(spec);
  const upload = await uploads.create(
    {
      id: DEMO_UPLOAD_IDS[spec.slug],
      checksum: `demo-activity-v1:${spec.slug}`,
      original_name: `${spec.slug}.activity.json`,
      byte_size: 0,
      storage_path: '',
      user_id: userId,
      status: 'parsed',
    },
    executor,
  );
  const activityId = await activities.create(
    {
      activity: {
        id: spec.id,
        upload_id: upload.id,
        user_id: userId,
        sport: spec.activitySport,
        name: spec.title,
        description: spec.description,
        tags: spec.tags,
        started_at: spec.startedAt,
        timezone_offset_minutes: 120,
      },
      streams: data.streams,
      laps: data.laps,
    },
    executor,
  );
  await new PostgresJobRepository(database).insert(
    [
      { name: JobName.ActivityMetricCompute, data: { id: activityId } },
      { name: JobName.ActivityRouteMatchCompute, data: { id: activityId } },
    ],
    executor,
  );
  await provisionSocial(social, executor, activityId, spec);
  for (const [imageIndex, metadata] of imageMetadata[spec.slug].entries()) {
    const checksum = imageIndex === 0 ? `demo-image-v1:${spec.slug}` : `demo-image-v1:${spec.slug}:${imageIndex + 1}`;
    const image = await images.create(
      {
        id: DEMO_ACTIVITY_IMAGE_IDS[spec.slug][imageIndex],
        activity_id: activityId,
        checksum,
        original_name: metadata.originalName,
        sort_order: imageIndex,
        mime_type: DEMO_IMAGE_MIME_TYPE,
        byte_size: metadata.byteSize,
        width: metadata.width,
        height: metadata.height,
        status: 'ready',
      },
      executor,
    );

    await images.upsertFile(
      {
        image_id: image.id,
        variant: 'preview',
        storage_path: metadata.storagePath,
        mime_type: DEMO_IMAGE_MIME_TYPE,
        byte_size: metadata.byteSize,
        width: metadata.width,
        height: metadata.height,
      },
      executor,
    );
  }
};

const provisionWorkout = async (
  { database, activities, uploads, social }: DemoProvisioningDependencies,
  executor: KondisExecutor,
  spec: DemoWorkout,
  exercise: Awaited<ReturnType<typeof findDemoExercises>>,
): Promise<void> => {
  const endedAt = new Date(spec.startedAt.getTime() + spec.durationS * 1000);
  const rows = directActivityRows(
    spec.ownerId,
    {
      sport: ActivityType.WeightTraining,
      name: spec.title,
      description: spec.description || null,
      tags: [],
      startedAt: spec.startedAt.toISOString(),
      timezoneOffsetMinutes: 120,
      metrics: {
        elapsedTime: spec.durationS,
        movingTime: spec.durationS,
        distance: null,
        elevationGain: null,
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
      streams: [],
      laps: [],
    },
    { uploadId: crypto.randomUUID(), activityId: spec.activityId },
    { originalName: 'Strength workout', checksumPrefix: STRENGTH_CHECKSUM_PREFIX },
  );
  const workoutId = crypto.randomUUID();
  const blocks = spec.exercises.map(({ key }, index) => ({
    id: crypto.randomUUID(),
    workout_id: workoutId,
    exercise_id: exercise(key).id,
    position: index + 1,
    superset_key: null,
    rest_seconds: null,
    note: null,
    client_updated_at: endedAt,
  }));
  const planned = spec.exercises.flatMap(({ sets }, blockIndex) =>
    sets.map((set, index) => ({ ...set, blockId: blocks[blockIndex]!.id, position: index + 1 })),
  );
  const sets = planned.map(({ blockId, position, kind, weightKg, reps, failed }, index) => ({
    id: crypto.randomUUID(),
    block_id: blockId,
    position,
    kind,
    weight_kg: weightKg,
    entered_unit: 'kg' as const,
    reps,
    duration_seconds: null,
    distance_m: null,
    rpe: null,
    rir: null,
    failed: failed ?? false,
    completed_at: new Date(spec.startedAt.getTime() + ((index + 1) / planned.length) * spec.durationS * 1000),
    target_weight_kg: null,
    target_reps: null,
    client_updated_at: endedAt,
  }));
  const names = new Map(spec.exercises.map(({ key }) => [exercise(key).id, exercise(key).name]));
  const strength = new StrengthRepository(database);
  await uploads.create(rows.upload, executor);
  await activities.createWithoutStreams(
    [{ activity: rows.activity.activity, location: null, metrics: rows.metrics }],
    executor,
  );
  await strength.insertWorkouts(executor, [
    {
      id: workoutId,
      user_id: spec.ownerId,
      name: spec.title,
      status: 'finished',
      started_at: spec.startedAt,
      ended_at: endedAt,
      activity_id: spec.activityId,
      notes: spec.description || null,
      timezone_offset_minutes: 120,
      // The records are counted by the job that finds them.
      summary: buildSummary(orderSets(blocks, sets), names, spec.durationS, 0),
    },
  ]);
  await strength.insertWorkoutRows(executor, blocks, sets);
  await provisionSocial(social, executor, spec.activityId, spec);
};

export const provisionDemoData = async (dependencies: DemoProvisioningDependencies): Promise<void> => {
  const { database, social, sessions, users } = dependencies;
  await database.transaction().execute(async (transaction) => {
    await sql`SELECT pg_advisory_xact_lock(hashtext('kondis:demo-provisioning'))`.execute(transaction);

    console.log(`Creating ${DEMO_USERS.length} demo users`);
    for (const { follows: _follows, ...user } of DEMO_USERS) {
      await users.create({ ...user, password_hash: DEMO_PASSWORD_HASH }, transaction);
    }

    console.log('Creating follows and demo session');
    for (const { id, follows } of DEMO_USERS) {
      for (const followeeId of follows) {
        await social.addFollow(id, followeeId, transaction);
      }
    }
    await sessions.createSessionRecord(
      { id: SESSION_ID, userId: DEMO_USERS[0].id, tokenHash: DEMO_SESSION_TOKEN_HASH },
      transaction,
    );

    for (const [index, spec] of DEMO_ACTIVITIES.entries()) {
      console.log(`Creating activity ${index + 1}/${DEMO_ACTIVITIES.length}: ${spec.title}`);
      await provisionActivity(dependencies, transaction, DEMO_USERS[index % DEMO_USERS.length].id, spec);
    }

    const exercise = await findDemoExercises(transaction, DEMO_WORKOUTS);
    for (const [index, spec] of DEMO_WORKOUTS.entries()) {
      console.log(`Creating workout ${index + 1}/${DEMO_WORKOUTS.length}: ${spec.title}`);
      await provisionWorkout(dependencies, transaction, spec, exercise);
    }
    await new PostgresJobRepository(database).insert(
      [...new Set(DEMO_WORKOUTS.map(({ ownerId }) => ownerId))].map((userId) => ({
        name: JobName.StrengthRecordsRecompute as const,
        data: { userId },
      })),
      transaction,
    );
  });
};
