import { type Expression, type ExpressionBuilder, type RawBuilder, sql } from 'kysely';
import { jsonArrayFrom, jsonObjectFrom } from 'kysely/helpers/postgres';

import {
  ACTIVITY_TAG_IDS,
  ROUTE_CANDIDATE_LIMIT,
  ROUTE_ENDPOINT_TOLERANCE_METERS,
  ROUTE_FRECHET_TOLERANCE_METERS,
  ROUTE_MAX_LENGTH_RATIO,
  ROUTE_MIN_LENGTH_RATIO,
  TRACK_SIMPLIFY_TOLERANCE_DEG,
  UNRANKED,
} from 'src/constants';
import { numberArray } from 'src/db/database';
import { Activity, ActivityMetric, ActivityStream, type DB } from 'src/db/schema';
import { ActivityType, BestEffortGroup, StreamType } from 'src/enum';
import { activityVisibleTo } from 'src/repositories/social.repository';
import { getColumns, type Timestamp } from 'src/schema/decorators';
import { ActivityMetricTable } from 'src/schema/tables/activity-metric.table';
import { ActivityTable } from 'src/schema/tables/activity.table';
import type {
  ActivityGeometryColumn,
  ActivityMetrics,
  ActivityRecord,
  ActivityRecording,
  ActivityStreamInput,
  ActivityTag,
  BestEffortType,
  CreateActivityInput,
  GeoPoint,
  KondisDatabase,
  KondisExecutor,
  KondisTransaction,
  UpdateActivityInput,
} from 'src/types';
import { firstCoordinate, getActivityTypeSettings } from 'src/utils/activity';
import {
  computeBiggestClimb,
  computeCyclingBestEfforts,
  computeCyclingPowerBestEfforts,
  computeCyclingSummaryBestEfforts,
  computeRunningBestEfforts,
} from 'src/utils/best-effort';

const ACTIVITY_EXCLUDED_COLUMNS = new Set<keyof Activity>([
  'detail_track',
  'location',
  'route_embedding',
  'route_end',
  'route_length',
  'route_shape',
  'route_start',
  'track',
] satisfies ActivityGeometryColumn[]);
type ActivityColumn = Exclude<keyof Activity, ActivityGeometryColumn>;
const ACTIVITY_COLUMNS = getColumns(ActivityTable)
  .filter((column): column is ActivityColumn => !ACTIVITY_EXCLUDED_COLUMNS.has(column))
  .map((column) => `activity.${column}` as const);

/**
The activity's location as latitude and longitude, selected wherever ACTIVITY_COLUMNS is.
*/
const selectLocation = sql<GeoPoint | null>`CASE WHEN activity.location IS NOT NULL THEN json_build_object(
  'latitude', ST_Y(activity.location::geometry),
  'longitude', ST_X(activity.location::geometry)
) END`.as('location');

const geographyPoint = (point: GeoPoint | null) =>
  point ? sql`ST_SetSRID(ST_MakePoint(${point.longitude}, ${point.latitude}), 4326)::geography` : null;

/**
The calendar year a moment falls in where it happened, as best efforts count years.
*/
const localYear = (startedAt: Expression<unknown>, offsetMinutes: Expression<unknown>) =>
  sql<number>`extract(year FROM (${startedAt} AT TIME ZONE 'UTC') + make_interval(mins => coalesce(${offsetMinutes}, 0)))::integer`;

/**
The streams each kind of best effort is computed from.
*/
const BEST_EFFORT_STREAMS: Record<BestEffortGroup, StreamType[]> = {
  [BestEffortGroup.None]: [],
  [BestEffortGroup.Run]: [StreamType.Distance, StreamType.Time, StreamType.Heartrate, StreamType.Altitude],
  [BestEffortGroup.Ride]: [
    StreamType.Distance,
    StreamType.Time,
    StreamType.Heartrate,
    StreamType.Altitude,
    StreamType.Power,
  ],
};

/**
The strength workout behind an activity, if there is one. Its summary is read separately, by listStrengthSummaries:
planning that query takes longer than reading an activity, and most activities have no workout.
*/
const selectStrengthWorkoutId = sql<string | null>`(
  SELECT strength_workout.id FROM strength_workout WHERE strength_workout.activity_id = activity.id
)`.as('strength_workout_id');

/**
Whose activities a viewer's feed shows: their own and those of the people they follow, without anyone who blocked the
other. Read once per query, so that the activities of these people can be found through an index.
*/
const feedAuthors = (viewerId: string) => sql`ARRAY(
  SELECT author.id
  FROM (
    SELECT ${viewerId}::uuid AS id
    UNION
    SELECT followee_id FROM user_follow WHERE follower_id = ${viewerId}::uuid
  ) author
  WHERE NOT EXISTS (
    SELECT 1 FROM user_block b
    WHERE (b.blocker_id = ${viewerId}::uuid AND b.blocked_id = author.id)
      OR (b.blocker_id = author.id AND b.blocked_id = ${viewerId}::uuid)
  )
)`;

/**
Whether an activity's name, description, sport or tags contain the search text. Sports and tags have fixed values, so
those that contain the text are picked here and compared as a whole, which leaves every condition to an index.
*/
const matchesSearch = (eb: ExpressionBuilder<DB, 'activity'>, search: string) => {
  const pattern = `%${search}%`;
  const text = [eb('activity.name', 'ilike', pattern), eb('activity.description', 'ilike', pattern)];
  if (/[%_\\]/.test(search)) {
    return eb.or([
      ...text,
      sql<boolean>`activity.sport ILIKE ${pattern}`,
      sql<boolean>`EXISTS (SELECT 1 FROM unnest(activity.tags) AS tag WHERE tag ILIKE ${pattern})`,
    ]);
  }
  const contained = search.toLowerCase();
  const sports = Object.values(ActivityType).filter((sport) => sport.includes(contained));
  const tags = ACTIVITY_TAG_IDS.filter((tag) => tag.includes(contained));
  return eb.or([
    ...text,
    ...(sports.length > 0 ? [eb('activity.sport', 'in', sports)] : []),
    ...(tags.length > 0 ? [eb('activity.tags', '&&', eb.val([...tags]))] : []),
  ]);
};

/**
The track as a list draws it, on a small map: without the details that are less than a thousandth of its extent, and
with coordinates to about 10 cm. A small track keeps every stored point.
*/
const selectCardTrack = sql<string | null>`(
  SELECT ST_AsGeoJSON(
    ST_Simplify(line, greatest(
      ${TRACK_SIMPLIFY_TOLERANCE_DEG}::float8,
      (ST_XMax(line) - ST_XMin(line)) / 1000,
      (ST_YMax(line) - ST_YMin(line)) / 1000
    ), true),
    6
  )
  FROM (SELECT activity.track::geometry AS line OFFSET 0) card
)`.as('track_geojson');

/**
The track as a map of the whole route draws it: the simplified one, unless the route covers so little ground, such as
the laps of a stadium, that what is left out would show. This way it is at most a 500th of the route's extent in degrees.
*/
const selectMapTrack = sql<string | null>`(
  SELECT ST_AsGeoJSON(
    CASE
      WHEN greatest(ST_XMax(line) - ST_XMin(line), ST_YMax(line) - ST_YMin(line))
        >= ${500 * TRACK_SIMPLIFY_TOLERANCE_DEG}::float8 THEN line
      ELSE coalesce(activity.detail_track, activity.track)::geometry
    END,
    6
  )
  FROM (SELECT activity.track::geometry AS line OFFSET 0) map
)`.as('track_geojson');

const METRIC_EXCLUDED_COLUMNS = new Set<keyof ActivityMetric>(['activity_id']);
const METRIC_COLUMNS = getColumns(ActivityMetricTable).filter(
  (column): column is Exclude<keyof ActivityMetric, 'activity_id'> => !METRIC_EXCLUDED_COLUMNS.has(column),
);

type ActivityCursor = {
  startedAt: Date;
  id: string;
};

// Samples in the order of their times, no two at the same time.
type TimedValues = { times: number[]; values: number[] };

const timedValues = (time: number[], values: number[], valid: (value: number) => boolean): TimedValues => {
  const points: TimedValues = { times: [], values: [] };
  let last = -Infinity;
  for (let index = 0; index < Math.min(time.length, values.length); index++) {
    const sampleTime = time[index];
    const value = values[index];
    if (!Number.isFinite(sampleTime) || !Number.isFinite(value) || !valid(value) || sampleTime <= last) {
      continue;
    }
    points.times.push(sampleTime);
    points.values.push(value);
    last = sampleTime;
  }
  return points;
};

// The index of the first sample at or after `time`, or the number of samples when all are earlier.
const firstAtOrAfter = (times: readonly number[], time: number): number => {
  let low = 0;
  let high = times.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (times[middle] < time) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
};

const valueAtTime = ({ times, values }: TimedValues, targetTime: number): number | null => {
  if (times.length === 0) {
    return null;
  }
  const after = firstAtOrAfter(times, targetTime);
  if (after === 0) {
    return values[0];
  }
  if (after === times.length) {
    return values[after - 1];
  }
  const before = after - 1;
  const ratio = (targetTime - times[before]) / (times[after] - times[before]);
  return values[before] + ratio * (values[after] - values[before]);
};

const averageBetween = ({ times, values }: TimedValues, startTime: number, endTime: number): number | null => {
  let sum = 0;
  let count = 0;
  for (let index = firstAtOrAfter(times, startTime); index < times.length && times[index] <= endTime; index++) {
    sum += values[index];
    count += 1;
  }
  return count === 0 ? null : sum / count;
};

/**
An activity's best efforts as they are stored, but for the activity they belong to and their ranks. Each type
appears once. An effort the table would refuse is left out, as it must not keep the activity from being stored: one
that starts before the activity does, which a recording can when its clock was set along the way, or one of no power.
*/
const bestEffortRows = (
  sport: ActivityType,
  streams: readonly ActivityStreamInput[],
  metrics: { elapsed_time: number; distance?: number | null; elevation_gain?: number | null },
) => {
  const { bestEffortGroup } = getActivityTypeSettings(sport);
  if (bestEffortGroup === BestEffortGroup.None) {
    return [];
  }

  const data = (type: StreamType) => streams.find((stream) => stream.type === type)?.data ?? [];
  const distance = data(StreamType.Distance);
  const time = data(StreamType.Time);
  const efforts = bestEffortGroup === BestEffortGroup.Run ? computeRunningBestEfforts(distance, time) : [];
  if (bestEffortGroup === BestEffortGroup.Ride) {
    efforts.push(
      ...computeCyclingBestEfforts(distance, time),
      ...computeCyclingSummaryBestEfforts({
        distance: metrics.distance ?? null,
        elevationGain: metrics.elevation_gain ?? null,
        elapsedTime: metrics.elapsed_time,
      }),
      ...computeCyclingPowerBestEfforts(data(StreamType.Power), time),
    );
    const biggestClimb = computeBiggestClimb(data(StreamType.Altitude), time);
    if (biggestClimb) {
      efforts.push(biggestClimb);
    }
  }
  if (efforts.length === 0) {
    return [];
  }

  const heartRate = timedValues(time, data(StreamType.Heartrate), (value) => value >= 1 && value <= 300);
  const altitude = timedValues(time, data(StreamType.Altitude), (value) => value >= -1000 && value <= 10_000);
  const seen = new Set<BestEffortType>();
  return efforts
    .filter(
      ({ distance, elapsedTime, startTime, endTime, value }) =>
        distance > 0 && value > 0 && elapsedTime > 0 && startTime >= 0 && endTime > startTime,
    )
    .filter(({ type }) => !seen.has(type) && seen.add(type))
    .map((effort) => {
      const averageHeartRate = averageBetween(heartRate, effort.startTime, effort.endTime);
      const startAltitude = valueAtTime(altitude, effort.startTime);
      const endAltitude = valueAtTime(altitude, effort.endTime);
      return {
        type: effort.type,
        distance: effort.distance,
        elapsed_time: effort.elapsedTime,
        start_time: effort.startTime,
        end_time: effort.endTime,
        value: effort.value,
        value_kind: effort.valueKind,
        avg_hr: averageHeartRate === null ? null : Math.round(averageHeartRate),
        elevation_change: startAltitude === null || endAltitude === null ? null : endAltitude - startAltitude,
      };
    });
};

export class ActivityRepository {
  constructor(private readonly db: KondisDatabase) {}

  /**
  The track in PostGIS's binary form, which node-postgres sends as it is: a line of longitude and latitude in WGS 84.
  PostGIS reads this in half a millisecond where the same line as GeoJSON took seven, and the insert needed it twice.
  */
  private trackLine(streams: ActivityStreamInput[]): Buffer | null {
    const latitude = streams.find((stream) => stream.type === StreamType.Latitude)?.data;
    const longitude = streams.find((stream) => stream.type === StreamType.Longitude)?.data;
    if (!latitude || !longitude) {
      return null;
    }
    const length = Math.min(latitude.length, longitude.length);
    const header = 13;
    const line = Buffer.allocUnsafe(header + 16 * length);
    let points = 0;
    for (let index = 0; index < length; index++) {
      const lat = latitude[index];
      const lon = longitude[index];
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        line.writeDoubleLE(lon, header + 16 * points);
        line.writeDoubleLE(lat, header + 16 * points + 8);
        points += 1;
      }
    }
    if (points < 2) {
      return null;
    }
    // Little-endian, a LineString that carries its coordinate system, WGS 84, and the number of points.
    line.writeUInt8(1, 0);
    line.writeUInt32LE(0x20_00_00_02, 1);
    line.writeUInt32LE(4326, 5);
    line.writeUInt32LE(points, 9);
    return line.subarray(0, header + 16 * points);
  }

  /**
  Stores an activity with its streams and laps and, when its metrics are given, those and its best efforts, which
  are then still to be ranked. All of it is one statement: an import stores hundreds of activities, and every
  statement is a round trip that the job waits for. The best efforts are worked out here because the streams are at
  hand; a job of their own would have to read back everything this writes.
  */
  async create(input: CreateActivityInput, executor: KondisExecutor = this.db): Promise<string> {
    const statements = [
      // The line is sent once; the full track and the simplified one are both made from it.
      sql`line AS (SELECT ${this.trackLine(input.streams)}::geometry AS geom)`,
      sql`created AS (${executor
        .insertInto('activity')
        .values({
          ...input.activity,
          location: geographyPoint(input.location === undefined ? firstCoordinate(input.streams) : input.location),
          track: sql`(SELECT ST_Simplify(geom, ${TRACK_SIMPLIFY_TOLERANCE_DEG})::geography FROM line)`,
          detail_track: sql`(SELECT geom::geography FROM line)`,
          ...(input.metrics && {
            metrics_computed_at: sql<Date>`now()`,
            best_efforts_computed_at: sql<Date>`now()`,
          }),
        })
        .returning('id')})`,
      ...this.recordingInserts(sql<string>`(SELECT id FROM created)`, input.activity.sport, input, executor),
    ];
    if (input.completesUpload) {
      statements.push(
        sql`parsed AS (${executor
          .updateTable('upload')
          .set({ status: 'parsed', error: null })
          .where('id', '=', input.activity.upload_id)})`,
      );
    }
    const { rows } = await sql<{ id: string }>`WITH ${sql.join(statements)} SELECT id FROM created`.execute(executor);
    return rows[0].id;
  }

  /**
  Replaces what an activity got from its file: its track, streams, laps, metrics and best efforts. Everything else
  about it stays, such as its name, photos and comments. The best efforts are then still to be ranked and the route
  to be matched. The caller holds the activity's row lock.
  */
  async replaceRecording(id: string, input: ActivityRecording, transaction: KondisTransaction): Promise<void> {
    // A statement of its own, because one statement cannot both delete a row and insert another with the same key.
    await sql`
      WITH streams AS (${transaction.deleteFrom('activity_stream').where('activity_id', '=', id)}),
        laps AS (${transaction.deleteFrom('lap').where('activity_id', '=', id)}),
        metrics AS (${transaction.deleteFrom('activity_metric').where('activity_id', '=', id)})
      ${transaction.deleteFrom('activity_best_effort').where('activity_id', '=', id)}
    `.execute(transaction);
    const statements = [
      sql`line AS (SELECT ${this.trackLine(input.streams)}::geometry AS geom)`,
      sql`updated AS (${transaction
        .updateTable('activity')
        .set({
          timezone_offset_minutes: input.timezoneOffsetMinutes,
          location: geographyPoint(firstCoordinate(input.streams)),
          track: sql`(SELECT ST_Simplify(geom, ${TRACK_SIMPLIFY_TOLERANCE_DEG})::geography FROM line)`,
          detail_track: sql`(SELECT geom::geography FROM line)`,
          metrics_computed_at: sql<Date>`now()`,
          best_efforts_computed_at: sql<Date>`now()`,
          route_matches_computed_at: null,
        })
        .where('id', '=', id)})`,
      ...this.recordingInserts(id, input.sport, input, transaction),
    ];
    await sql`WITH ${sql.join(statements)} SELECT 1`.execute(transaction);
    // Last, because another activity on the same route waits for these rows until this transaction ends.
    await this.deleteRouteMatches(id, transaction);
  }

  /**
  Locks an activity that is about to be deleted and removes it from the matches of all others.
  */
  async removeRouteMatches(id: string, transaction: KondisTransaction): Promise<void> {
    await transaction.selectFrom('activity').select('id').where('id', '=', id).forUpdate().execute();
    await this.deleteRouteMatches(id, transaction);
  }

  /**
  Removes an activity from the matches, its own and those of the activities it matched. Two activities on the same
  route share a pair of rows, one in each direction. Each locks its rows in the same order, because otherwise either
  could hold one row of the pair and wait for the other. The caller holds the activity's row lock, which keeps the
  matching from writing rows of this activity.
  */
  private async deleteRouteMatches(id: string, transaction: KondisTransaction): Promise<void> {
    await sql`
      WITH locked AS MATERIALIZED (
        SELECT activity_id, matched_activity_id
        FROM activity_route_match
        WHERE activity_id = ${id} OR matched_activity_id = ${id}
        ORDER BY activity_id, matched_activity_id
        FOR UPDATE
      )
      DELETE FROM activity_route_match AS stored
      USING locked
      WHERE stored.activity_id = locked.activity_id AND stored.matched_activity_id = locked.matched_activity_id
    `.execute(transaction);
  }

  /**
  The parts of a statement that store an activity's streams and laps and, when given, its metrics and best efforts.
  */
  private recordingInserts(
    activityId: string | RawBuilder<string>,
    sport: ActivityType,
    { streams, laps, metrics }: Pick<CreateActivityInput, 'streams' | 'laps' | 'metrics'>,
    executor: KondisExecutor,
  ): RawBuilder<unknown>[] {
    const efforts = metrics ? bestEffortRows(sport, streams, metrics) : [];
    const statements: RawBuilder<unknown>[] = [];
    if (streams.length > 0) {
      statements.push(
        sql`streams AS (${executor.insertInto('activity_stream').values(
          streams.map((stream) => ({
            activity_id: activityId,
            type: stream.type,
            data: numberArray(stream.data),
          })),
        )})`,
      );
    }
    if (laps.length > 0) {
      statements.push(
        sql`laps AS (${executor
          .insertInto('lap')
          .values(laps.map((lap) => ({ id: crypto.randomUUID(), ...lap, activity_id: activityId })))})`,
      );
    }
    if (metrics) {
      statements.push(
        sql`metrics AS (${executor.insertInto('activity_metric').values({ activity_id: activityId, ...metrics })})`,
      );
    }
    if (efforts.length > 0) {
      statements.push(
        sql`efforts AS (${executor
          .insertInto('activity_best_effort')
          .values(efforts.map((effort) => ({ activity_id: activityId, ...effort })))})`,
      );
    }
    return statements;
  }

  /**
  Stores activities that have no streams or laps, such as strength workouts, with their metrics: all of them in one
  statement, as an import writes many at once.
  */
  async createWithoutStreams(
    inputs: readonly {
      activity: CreateActivityInput['activity'];
      location: GeoPoint | null;
      metrics: ActivityMetrics;
    }[],
    executor: KondisExecutor = this.db,
  ): Promise<void> {
    if (inputs.length === 0) {
      return;
    }
    const activities = executor.insertInto('activity').values(
      inputs.map(({ activity, location }) => ({
        ...activity,
        location: geographyPoint(location),
        metrics_computed_at: sql<Date>`now()`,
      })),
    );
    const metrics = executor
      .insertInto('activity_metric')
      .values(inputs.map(({ activity, metrics }) => ({ activity_id: activity.id!, ...metrics })));
    await sql`WITH created AS (${activities}) ${metrics}`.execute(executor);
  }

  async getById(id: string, userId?: string, executor: KondisExecutor = this.db) {
    const rows = await this.selectActivities(executor)
      .where('activity.id', '=', id)
      .$if(!!userId, (qb) => qb.where('activity.user_id', '=', userId!))
      .execute();
    const [activity] = await this.withStrength(rows, executor);
    return activity;
  }

  /**
  The activities with these ids that exist, in no particular order.
  */
  async getByIds(ids: readonly string[]) {
    const rows = await this.selectActivities(this.db)
      .where('activity.id', '=', sql<string>`ANY(${sql.val(ids)}::uuid[])`)
      .execute();
    return this.withStrength(rows);
  }

  private selectActivities(executor: KondisExecutor) {
    return executor
      .selectFrom('activity')
      .select(ACTIVITY_COLUMNS)
      .select(selectLocation)
      .select(selectStrengthWorkoutId)
      .select((eb) =>
        jsonObjectFrom(
          eb
            .selectFrom('activity_metric')
            .select(METRIC_COLUMNS)
            .whereRef('activity_metric.activity_id', '=', 'activity.id'),
        ).as('metrics'),
      );
  }

  /**
  Replaces the id of each row's strength workout with the workout's summary.
  */
  private async withStrength<T extends { strength_workout_id: string | null }>(
    rows: T[],
    executor: KondisExecutor = this.db,
  ) {
    const workoutIds = rows.flatMap(({ strength_workout_id }) => strength_workout_id ?? []);
    const summaries = workoutIds.length > 0 ? await this.listStrengthSummaries(workoutIds, executor) : [];
    const strengthByWorkout = new Map(summaries.map(({ id, strength }) => [id, strength]));
    return rows.map(({ strength_workout_id, ...row }) => ({
      ...row,
      strength: strengthByWorkout.get(strength_workout_id ?? '') ?? null,
    }));
  }

  private async listStrengthSummaries(workoutIds: readonly string[], executor: KondisExecutor) {
    const { rows } = await sql<{ id: string; strength: ActivityRecord['strength'] }>`
      WITH viewed AS MATERIALIZED (
        SELECT workout.id, workout.user_id, workout.summary,
          ${localYear(sql.ref('workout.started_at'), sql.ref('workout.timezone_offset_minutes'))} AS year
        FROM strength_workout workout
        WHERE workout.id = ANY(${sql.val(workoutIds)}::uuid[])
      ), top_set AS (
        -- The heaviest set, most reps breaking a tie, of every lift in the workouts of the years viewed.
        SELECT DISTINCT ON (block.exercise_id, workout.id)
          block.exercise_id, workout.id AS workout_id, workout.user_id, workout.started_at, season.year,
          round(lift_set.weight_kg * 1000) AS grams, lift_set.reps
        FROM (SELECT DISTINCT user_id, year FROM viewed) season
        -- The index finds the workouts around the year; a local year begins at most a day from the one in UTC.
        JOIN strength_workout workout ON workout.user_id = season.user_id
          AND workout.started_at >= make_timestamptz(season.year, 1, 1, 0, 0, 0, 'UTC') - interval '1 day'
          AND workout.started_at < make_timestamptz(season.year + 1, 1, 1, 0, 0, 0, 'UTC') + interval '1 day'
          AND ${localYear(sql.ref('workout.started_at'), sql.ref('workout.timezone_offset_minutes'))} = season.year
        JOIN strength_block block ON block.workout_id = workout.id
        JOIN strength_set lift_set ON lift_set.block_id = block.id
        WHERE workout.status = 'finished'
          AND block.exercise_id = ANY(ARRAY(
            SELECT viewed_block.exercise_id
            FROM viewed
            JOIN strength_block viewed_block ON viewed_block.workout_id = viewed.id
          ))
          AND lift_set.completed_at IS NOT NULL
          AND lift_set.kind = 'working'
          AND NOT lift_set.failed
          AND lift_set.weight_kg > 0
          AND lift_set.reps > 0
        ORDER BY block.exercise_id, workout.id, lift_set.weight_kg DESC, lift_set.reps DESC
      ), standing AS MATERIALIZED (
        -- Rank each workout's heaviest set, the earlier workout first on a tie, among the lifter's finished workouts
        -- with this lift in the same calendar year, as best efforts rank a 5K.
        SELECT ranked.workout_id, ranked.exercise_id, ranked.rank
        FROM (
          SELECT workout_id, exercise_id,
            row_number() OVER (
              PARTITION BY user_id, year, exercise_id ORDER BY grams DESC, reps DESC, started_at, workout_id
            ) AS rank,
            count(*) OVER (PARTITION BY user_id, year, exercise_id) AS workouts
          FROM top_set
        ) ranked
        JOIN viewed ON viewed.id = ranked.workout_id
        WHERE ranked.workouts > 1 AND ranked.rank <= 3
      )
      SELECT viewed.id, viewed.summary || jsonb_build_object(
        'workoutId', viewed.id,
        'records', coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'exerciseId', strength_record.exercise_id,
            'exerciseName', exercise.name,
            'kind', strength_record.kind,
            'value', strength_record.value,
            'previousValue', strength_record.previous_value,
            'weightKg', strength_record.weight_kg,
            'reps', strength_record.reps
          ) ORDER BY strength_record.achieved_at, strength_record.weight_kg DESC)
          FROM strength_record
          JOIN exercise ON exercise.id = strength_record.exercise_id
          -- The first time an exercise is done sets every record, which is no news.
          WHERE strength_record.workout_id = viewed.id AND strength_record.previous_value IS NOT NULL
        ), '[]'::jsonb),
        'year', viewed.year,
        'exercises', coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'exerciseId', lift.exercise_id,
            'exerciseName', exercise.name,
            'equipment', exercise.equipment,
            'barKg', CASE WHEN exercise.equipment = 'barbell'
              THEN coalesce(exercise_preference.bar_kg, preference.bar_kg, 20) END,
            'sets', lift.sets,
            'yearRank', standing.rank
          ) ORDER BY lift.position)
          FROM (
            -- The sets that counted, or for a lift that was only warmed up or failed, every set done, so
            -- the lift still shows with its heaviest weight.
            SELECT block.exercise_id,
              min(block.position) AS position,
              coalesce(
                jsonb_agg(jsonb_build_object('weightKg', lift_set.weight_kg, 'reps', lift_set.reps)
                  ORDER BY block.position, lift_set.position)
                  FILTER (WHERE lift_set.kind <> 'warmup' AND NOT lift_set.failed),
                jsonb_agg(jsonb_build_object('weightKg', lift_set.weight_kg, 'reps', lift_set.reps)
                  ORDER BY block.position, lift_set.position)
              ) AS sets
            FROM strength_block block
            JOIN strength_set lift_set ON lift_set.block_id = block.id
            WHERE block.workout_id = viewed.id
              AND lift_set.completed_at IS NOT NULL
              AND lift_set.reps > 0
            GROUP BY block.exercise_id
          ) lift
          JOIN exercise ON exercise.id = lift.exercise_id
          LEFT JOIN strength_preference preference ON preference.user_id = viewed.user_id
          LEFT JOIN strength_exercise_preference exercise_preference
            ON exercise_preference.user_id = viewed.user_id
            AND exercise_preference.exercise_id = lift.exercise_id
          LEFT JOIN standing ON standing.workout_id = viewed.id AND standing.exercise_id = lift.exercise_id
        ), '[]'::jsonb)
      ) || coalesce((
        -- A workout logged in pounds reads in pounds afterwards, whatever the viewer's own units. With
        -- sets in both units there is no one unit, and the key is left out.
        SELECT jsonb_build_object('weightUnit', min(unit_set.entered_unit))
        FROM strength_block unit_block
        JOIN strength_set unit_set ON unit_set.block_id = unit_block.id
        WHERE unit_block.workout_id = viewed.id
          AND unit_set.completed_at IS NOT NULL
          AND unit_set.weight_kg > 0
        HAVING count(DISTINCT unit_set.entered_unit) = 1
      ), '{}'::jsonb) AS strength
      FROM viewed
    `.execute(executor);
    return rows;
  }

  getByIdForUpdate(id: string, userId: string | undefined, transaction: KondisTransaction) {
    return transaction
      .selectFrom('activity')
      .select(ACTIVITY_COLUMNS)
      .select(selectLocation)
      .select((eb) =>
        jsonObjectFrom(
          eb
            .selectFrom('activity_metric')
            .select(METRIC_COLUMNS)
            .whereRef('activity_metric.activity_id', '=', 'activity.id'),
        ).as('metrics'),
      )
      .where('activity.id', '=', id)
      .$if(!!userId, (qb) => qb.where('activity.user_id', '=', userId!))
      .forUpdate()
      .executeTakeFirst();
  }

  /**
  Everything an activity's page shows apart from its streams, in one statement, because a request has a single
  connection and every further query is another round trip. Given a viewer, it finds only an activity they may see, and
  tells whether they liked it.
  */
  async getDetailById(id: string, viewerId?: string, { simplifiedTrack = false }: { simplifiedTrack?: boolean } = {}) {
    const rows = await this.selectActivities(this.db)
      .select((eb) => [
        // Six decimals are a tenth of a metre, finer than any GPS fix.
        simplifiedTrack
          ? selectMapTrack
          : eb
              .fn<string | null>('ST_AsGeoJSON', [eb.fn.coalesce('activity.detail_track', 'activity.track'), eb.lit(6)])
              .as('track_geojson'),
        eb
          .selectFrom('activity_route_match')
          .select(({ fn }) => fn.countAll<number>().as('count'))
          .whereRef('activity_route_match.activity_id', '=', 'activity.id')
          .as('matched_route_count'),
        eb
          .selectFrom('activity_like')
          .select(({ fn }) => fn.countAll<number>().as('count'))
          .whereRef('activity_like.activity_id', '=', 'activity.id')
          .as('like_count'),
        eb
          .selectFrom('activity_comment')
          .select(({ fn }) => fn.countAll<number>().as('count'))
          .whereRef('activity_comment.activity_id', '=', 'activity.id')
          .as('comment_count'),
        jsonObjectFrom(
          eb
            .selectFrom('user')
            .select(['user.id', 'user.first_name', 'user.last_name', 'user.avatar_path'])
            .whereRef('user.id', '=', 'activity.user_id'),
        ).as('athlete'),
        jsonArrayFrom(
          eb
            .selectFrom('activity_best_effort')
            .select([
              'type',
              'value',
              'distance',
              'elapsed_time',
              'start_time',
              'end_time',
              'avg_hr',
              'elevation_change',
              'overall_rank',
              'year',
              'year_rank',
            ])
            .whereRef('activity_best_effort.activity_id', '=', 'activity.id'),
        ).as('best_efforts'),
        jsonArrayFrom(
          eb
            .selectFrom('activity_image')
            .select([
              'activity_image.id',
              'kind',
              'caption',
              'sort_order',
              'width',
              'height',
              'duration_ms',
              'status',
              'progress',
              'error',
            ])
            .select((image) =>
              jsonArrayFrom(
                image
                  .selectFrom('activity_image_file')
                  .select(['variant', 'storage_path'])
                  .whereRef('activity_image_file.image_id', '=', 'activity_image.id'),
              ).as('files'),
            )
            .whereRef('activity_image.activity_id', '=', 'activity.id')
            .where('status', '=', 'ready')
            .orderBy('sort_order')
            .orderBy('activity_image.created_at'),
        ).as('images'),
      ])
      .where('activity.id', '=', id)
      .$if(viewerId !== undefined, (qb) =>
        qb
          .select((eb) =>
            eb
              .exists(
                eb
                  .selectFrom('activity_like')
                  .select('activity_like.user_id')
                  .whereRef('activity_like.activity_id', '=', 'activity.id')
                  .where('activity_like.user_id', '=', viewerId!),
              )
              .$castTo<boolean>()
              .as('viewer_liked'),
          )
          .where(activityVisibleTo(viewerId!)),
      )
      .execute();
    const [activity] = await this.withStrength(rows);
    return activity;
  }

  /**
  The pairs of activities on the same route, for each of the given activities: which one, and which activity of the
  same user it matches. An activity matches itself. One that is left out of rankings, or has no track, matches nothing.
  */
  private async computeRouteMatches(
    activityIds: readonly string[],
    executor: KondisExecutor,
  ): Promise<{ source_id: string; id: string }[]> {
    // Everything a match needs is stored beside the track: where it starts and ends, its length and its shape.
    // The candidates are the activities that start where this one does, found through the index on route_start,
    // so the cost follows how often this route was run, not how many activities there are.
    // Comparing two shapes is the expensive part, and far more so when they do not match, such as a loop and the same
    // loop the other way round. Two cheaper tests skip most of those, and neither loses a match:
    // - The Frechet distance pairs every point of one shape with a point of the other and is the longest of those
    //   distances, so a candidate that leaves reach, the source's bounding box widened by the tolerance, is no match.
    // - An outline keeps the middle one of every five points, and slack is the furthest that any point is from the
    //   one kept in its place. Pairing the kept points in the same way makes a distance at most the two slacks
    //   longer, so when the outlines are further apart than the tolerance and both slacks, the shapes do not match.
    //   A shape always has 65 points, see kondis_route_shape. One that had not would have no slack, and the test would
    //   then skip nothing. The number is written out because the planner cannot tell how many rows a series up to
    //   ST_NPoints has, and guesses so many that compiling the query takes longer than running it.
    // The extra metre is for rounding. Each shape is read and outlined once, however many it is compared with:
    // ST_Force2D takes it out of its row, where every use of it would otherwise read it again.
    const { rows } = await sql<{ source_id: string; id: string }>`
      WITH source AS MATERIALIZED (
        SELECT id, user_id, sport, route_start, route_end, route_length, route_embedding
        FROM activity
        WHERE id = ANY(${sql.val(activityIds)}::uuid[])
          AND exclude_from_rankings = false
          AND route_shape IS NOT NULL
          AND route_embedding IS NOT NULL
      ), pair AS MATERIALIZED (
        SELECT source.id AS source_id, candidate.id
        FROM source
        CROSS JOIN LATERAL (
          SELECT candidate.id
          FROM activity AS candidate
          WHERE ST_DWithin(candidate.route_start, source.route_start, ${ROUTE_ENDPOINT_TOLERANCE_METERS})
            AND candidate.user_id = source.user_id
            AND candidate.sport = source.sport
            AND candidate.route_embedding IS NOT NULL
            AND candidate.exclude_from_rankings = false
            AND (
              candidate.id = source.id
              OR (
                ST_DWithin(candidate.route_end, source.route_end, ${ROUTE_ENDPOINT_TOLERANCE_METERS})
                AND candidate.route_length / NULLIF(source.route_length, 0)
                  BETWEEN ${ROUTE_MIN_LENGTH_RATIO} AND ${ROUTE_MAX_LENGTH_RATIO}
              )
            )
          ORDER BY candidate.route_embedding <-> source.route_embedding
          LIMIT ${ROUTE_CANDIDATE_LIMIT}
        ) AS candidate
      ), route AS MATERIALIZED (
        SELECT id, shape, ST_Expand(shape, ${ROUTE_FRECHET_TOLERANCE_METERS + 1}) AS reach,
          ST_MakeLine(ARRAY(
            SELECT ST_PointN(shape, point) FROM generate_series(3, 65, 5) AS point ORDER BY point
          )) AS outline,
          CASE WHEN ST_NPoints(shape) = 65 THEN (
            SELECT max(ST_Distance(ST_PointN(shape, point), ST_PointN(shape, (point - 1) / 5 * 5 + 3)))
            FROM generate_series(1, 65) AS point
          ) END AS slack
        FROM (
          SELECT id, ST_Force2D(route_shape) AS shape
          FROM activity
          WHERE id = ANY(ARRAY(SELECT source_id FROM pair UNION SELECT id FROM pair))
          OFFSET 0
        ) AS stored
      )
      SELECT pair.source_id, pair.id
      FROM pair
      JOIN route AS source ON source.id = pair.source_id
      JOIN route AS candidate ON candidate.id = pair.id
      WHERE pair.id = pair.source_id
        OR (
          source.reach ~ candidate.shape
          AND (
            ST_FrechetDistance(candidate.outline, source.outline)
              > ${ROUTE_FRECHET_TOLERANCE_METERS + 1} + candidate.slack + source.slack
          ) IS NOT TRUE
          AND ST_FrechetDistance(candidate.shape, source.shape) <= ${ROUTE_FRECHET_TOLERANCE_METERS}
        )
    `.execute(executor);
    return rows;
  }

  /**
  Waits for this transaction's turn to write route matches. One writes at a time: two that match each other write the
  same pair of rows, and without this each could hold one row and wait for the other. A caller that chooses its
  activities from those waiting takes the lock first, so that it also gets the ones that came while it waited.
  */
  async lockRouteMatches(transaction: KondisTransaction): Promise<void> {
    await sql`SELECT pg_advisory_xact_lock(hashtext('kondis:route-matches'))`.execute(transaction);
  }

  /**
  Finds the activities on the same route as each of the given ones and stores the pairs. Returns the ids of those
  that exist. Many activities take the same few statements as one, which is what makes an import's matching cheap.
  */
  async recomputeRouteMatches(activityIds: readonly string[], transaction?: KondisTransaction): Promise<string[]> {
    if (!transaction) {
      return this.db.transaction().execute((trx) => this.recomputeRouteMatches(activityIds, trx));
    }
    const ids = [...new Set(activityIds)];
    await this.lockRouteMatches(transaction);
    const matches = await this.computeRouteMatches(ids, transaction);
    // An activity can be deleted between the query above and the rows written below. A key-share lock is what
    // the foreign keys of the new rows take anyway, it waits for such a delete to finish, and unlike a row lock for
    // update it does not hold up other jobs that write to the same activities. The activities these were matched
    // with before are locked too, so that deleting one of them cannot interleave with removing its rows here.
    // The ids are gathered into one array first: as alternatives joined by OR they would make this read every
    // activity there is to find the few it locks.
    const { rows: locked } = await sql<{ id: string }>`
      SELECT id
      FROM activity
      WHERE id = ANY(
        ${sql.val([...new Set([...ids, ...matches.map(({ id }) => id)])])}::uuid[]
        || ARRAY(SELECT matched_activity_id FROM activity_route_match WHERE activity_id = ANY(${sql.val(ids)}::uuid[]))
        || ARRAY(SELECT activity_id FROM activity_route_match WHERE matched_activity_id = ANY(${sql.val(ids)}::uuid[]))
      )
      ORDER BY id
      FOR KEY SHARE
    `.execute(transaction);
    const present = new Set(locked.map(({ id }) => id));
    const pairs = matches.filter(({ source_id, id }) => present.has(source_id) && present.has(id));

    // Only the rows that changed are written: a recomputation that finds the same matches writes nothing.
    await sql`
      WITH pair AS (
        SELECT activity_id, matched_activity_id
        FROM unnest(
          ${sql.val(pairs.map(({ source_id }) => source_id))}::uuid[],
          ${sql.val(pairs.map(({ id }) => id))}::uuid[]
        ) AS pair(activity_id, matched_activity_id)
      ), wanted AS (
        SELECT activity_id, matched_activity_id FROM pair
        UNION
        SELECT matched_activity_id, activity_id FROM pair
      ), removed AS (
        DELETE FROM activity_route_match AS existing
        WHERE (
            existing.activity_id = ANY(${sql.val(ids)}::uuid[])
            OR existing.matched_activity_id = ANY(${sql.val(ids)}::uuid[])
          )
          AND NOT EXISTS (
            SELECT 1 FROM wanted
            WHERE wanted.activity_id = existing.activity_id
              AND wanted.matched_activity_id = existing.matched_activity_id
          )
      )
      INSERT INTO activity_route_match (activity_id, matched_activity_id)
      SELECT activity_id, matched_activity_id FROM wanted
      ORDER BY activity_id, matched_activity_id
      ON CONFLICT DO NOTHING
    `.execute(transaction);
    // An activity that no longer exists matches nothing and has no rows left to remove.
    const updated = await transaction
      .updateTable('activity')
      .set({ route_matches_computed_at: sql`now()` })
      .where('id', 'in', ids)
      .returning('id')
      .execute();
    return updated.map(({ id }) => id);
  }

  async setMetrics(activityId: string, metrics: ActivityMetrics, executor?: KondisExecutor): Promise<boolean> {
    if (executor) {
      return this.setMetricsWithExecutor(activityId, metrics, executor);
    }
    return this.db.transaction().execute((trx) => this.setMetricsWithExecutor(activityId, metrics, trx));
  }

  private async setMetricsWithExecutor(
    activityId: string,
    metrics: ActivityMetrics,
    executor: KondisExecutor,
  ): Promise<boolean> {
    const activity = await executor.selectFrom('activity').select('id').where('id', '=', activityId).executeTakeFirst();
    if (!activity) {
      return false;
    }

    await executor
      .insertInto('activity_metric')
      .values({ activity_id: activityId, ...metrics })
      .onConflict((conflict) => conflict.column('activity_id').doUpdateSet(metrics))
      .execute();
    await executor
      .updateTable('activity')
      .set({ metrics_computed_at: sql`now()` })
      .where('id', '=', activityId)
      .execute();
    return true;
  }

  async listMatchedRoutes(
    activityId: string,
    userId?: string,
    options: { limit?: number; order?: 'asc' | 'desc' } = {},
  ): Promise<ActivityRecord[]> {
    return this.db
      .selectFrom('activity')
      .innerJoin('activity_route_match', 'activity_route_match.matched_activity_id', 'activity.id')
      .select(ACTIVITY_COLUMNS)
      .select(selectLocation)
      .select((eb) =>
        jsonObjectFrom(
          eb
            .selectFrom('activity_metric')
            .select(METRIC_COLUMNS)
            .whereRef('activity_metric.activity_id', '=', 'activity.id'),
        ).as('metrics'),
      )
      .where('activity_route_match.activity_id', '=', activityId)
      .$if(!!userId, (qb) => qb.where('activity.user_id', '=', userId!))
      .orderBy('activity.started_at', options.order ?? 'asc')
      .orderBy('activity.id', options.order ?? 'asc')
      .$if(options.limit !== undefined, (qb) => qb.limit(options.limit!))
      .execute();
  }

  getByUploadId(uploadId: string) {
    return this.db
      .selectFrom('activity')
      .select(ACTIVITY_COLUMNS)
      .select(selectLocation)
      .select((eb) =>
        jsonObjectFrom(
          eb
            .selectFrom('activity_metric')
            .select(METRIC_COLUMNS)
            .whereRef('activity_metric.activity_id', '=', 'activity.id'),
        ).as('metrics'),
      )
      .where('upload_id', '=', uploadId)
      .executeTakeFirst();
  }

  async listRecentPage({
    limit,
    cursor,
    search,
    userId,
    feedUserId,
    tags,
    tagMatch = 'any',
    from,
    to,
    sport,
    minDistance,
    maxDistance,
    minDuration,
    maxDuration,
    searchFields = 'all',
    includeTrack = true,
    includeStrength = true,
  }: {
    limit: number;
    cursor?: ActivityCursor;
    search?: string;
    userId?: string;
    feedUserId?: string;
    tags?: string[];
    tagMatch?: 'any' | 'all';
    from?: Date;
    to?: Date;
    sport?: ActivityType;
    minDistance?: number;
    maxDistance?: number;
    minDuration?: number;
    maxDuration?: number;
    searchFields?: 'all' | 'name-description';
    includeTrack?: boolean;
    includeStrength?: boolean;
  }) {
    let query = this.db.selectFrom('activity').select(['activity.id', 'activity.started_at']);
    if (userId) {
      query = query.where('activity.user_id', '=', userId);
    }
    // Without a search the feed takes the newest activities of each author and keeps the newest of those, which costs
    // the same however rarely the authors train and however many activities others have.
    const perAuthor = !!feedUserId && !search && !tags?.length;
    if (feedUserId) {
      query = query.where(
        'activity.user_id',
        '=',
        perAuthor ? sql<string>`author.id` : sql<string>`ANY(${feedAuthors(feedUserId)})`,
      );
    }

    if (search) {
      const pattern = `%${search}%`;
      query = query.where((eb) =>
        searchFields === 'name-description'
          ? eb.or([eb('activity.name', 'ilike', pattern), eb('activity.description', 'ilike', pattern)])
          : matchesSearch(eb, search),
      );
    }

    if (tags?.length) {
      query = query.where((eb) => eb('activity.tags', tagMatch === 'all' ? '@>' : '&&', eb.val(tags)));
    }

    if (cursor) {
      // Compared as a row, which an index on the start time can begin reading from.
      query = query.where(
        sql<boolean>`(activity.started_at, activity.id) < (${cursor.startedAt}::timestamptz, ${cursor.id}::uuid)`,
      );
    }

    if (from) {
      query = query.where('activity.started_at', '>=', from);
    }
    if (to) {
      query = query.where('activity.started_at', '<', to);
    }
    if (sport) {
      query = query.where('activity.sport', '=', sport);
    }
    if (
      minDistance !== undefined ||
      maxDistance !== undefined ||
      minDuration !== undefined ||
      maxDuration !== undefined
    ) {
      query = query.where(({ exists, selectFrom }) => {
        let metrics = selectFrom('activity_metric')
          .select('activity_id')
          .whereRef('activity_metric.activity_id', '=', 'activity.id');
        if (minDistance !== undefined) {
          metrics = metrics.where('activity_metric.distance', '>=', minDistance);
        }
        if (maxDistance !== undefined) {
          metrics = metrics.where('activity_metric.distance', '<=', maxDistance);
        }
        if (minDuration !== undefined) {
          metrics = metrics.where('activity_metric.elapsed_time', '>=', minDuration);
        }
        if (maxDuration !== undefined) {
          metrics = metrics.where('activity_metric.elapsed_time', '<=', maxDuration);
        }
        return exists(metrics);
      });
    }

    query = query.orderBy('activity.started_at', 'desc').orderBy('activity.id', 'desc').limit(limit);
    const page = perAuthor
      ? this.db
          .selectFrom(sql<{ id: string }>`unnest(${feedAuthors(feedUserId)})`.as<'author'>(sql`author(id)`))
          .innerJoinLateral(query.as('recent'), (join) => join.onTrue())
          .select('recent.id')
          .orderBy('recent.started_at', 'desc')
          .orderBy('recent.id', 'desc')
          .limit(limit)
      : query.clearSelect().select('activity.id');
    const rows = await this.db
      .selectFrom(page.as('page'))
      .innerJoin('activity', 'activity.id', 'page.id')
      .select(ACTIVITY_COLUMNS)
      .select(selectLocation)
      .select(includeStrength ? selectStrengthWorkoutId : sql<string | null>`NULL`.as('strength_workout_id'))
      .select((eb) =>
        jsonObjectFrom(
          eb
            .selectFrom('activity_metric')
            .select(METRIC_COLUMNS)
            .whereRef('activity_metric.activity_id', '=', 'activity.id'),
        ).as('metrics'),
      )
      .select(includeTrack ? selectCardTrack : sql<string | null>`NULL`.as('track_geojson'))
      .orderBy('activity.started_at', 'desc')
      .orderBy('activity.id', 'desc')
      .execute();
    return this.withStrength(rows);
  }

  private async readWithTimeout<T>(read: (trx: KondisTransaction) => Promise<T>): Promise<T> {
    return this.db.transaction().execute(async (trx) => {
      await trx
        .selectNoFrom((eb) =>
          eb.fn('set_config', [eb.val('statement_timeout'), eb.val('5s'), eb.val(true)]).as('timeout'),
        )
        .execute();
      return read(trx);
    });
  }

  summarize({
    userId,
    from,
    to,
    sport,
    timezone,
    period,
  }: {
    userId: string;
    from: Date;
    to: Date;
    sport?: ActivityType;
    timezone: string;
    period: 'week' | 'month';
  }) {
    return this.readWithTimeout((trx) =>
      trx
        .with('period_activities', (db) =>
          db
            .selectFrom('activity')
            .leftJoin('activity_metric', (join) =>
              join
                .onRef('activity_metric.activity_id', '=', 'activity.id')
                .on('activity.metrics_computed_at', 'is not', null),
            )
            .select([
              'activity.id',
              'activity.started_at',
              'activity_metric.activity_id as metric_id',
              'activity_metric.distance',
              'activity_metric.elapsed_time',
              'activity_metric.elevation_gain',
              'activity_metric.avg_hr',
              'activity_metric.avg_power',
            ])
            .select((eb) =>
              eb
                .fn<Date>('date_trunc', [
                  eb.val(period),
                  eb.fn('timezone', [eb.val(timezone), eb.ref('activity.started_at')]),
                ])
                .as('period'),
            )
            .where('activity.user_id', '=', userId)
            .where('activity.started_at', '>=', from)
            .where('activity.started_at', '<', to)
            .$if(sport !== undefined, (qb) => qb.where('activity.sport', '=', sport!)),
        )
        .with('ranked', (db) =>
          db
            .selectFrom('period_activities')
            .selectAll()
            .select((eb) =>
              eb.fn
                .agg<number>('row_number', [])
                .over((window) => window.partitionBy('period').orderBy('started_at', 'desc').orderBy('id', 'desc'))
                .as('position'),
            ),
        )
        .selectFrom('ranked')
        .select((eb) => [
          eb.fn<string>('to_char', [eb.ref('period'), eb.val('YYYY-MM-DD HH24:MI:SS')]).as('period'),
          eb.cast<number>(eb.fn.countAll(), 'integer').as('activityCount'),
          eb.cast<number>(eb.fn.count('metric_id'), 'integer').as('activitiesWithMetrics'),
          eb.cast<number>(eb.fn.count('distance'), 'integer').as('activitiesWithDistance'),
          eb.cast<number>(eb.fn.count('avg_hr'), 'integer').as('activitiesWithHeartRate'),
          eb.cast<number>(eb.fn.count('avg_power'), 'integer').as('activitiesWithPower'),
          eb.fn.sum<number | null>('distance').as('distance'),
          eb.cast<number | null>(eb.fn.sum('elapsed_time'), 'double precision').as('elapsedTime'),
          eb.fn.sum<number | null>('elevation_gain').as('elevationGain'),
          eb(
            eb.fn.sum<number | null>(
              eb(eb.ref('avg_hr'), '*', eb.cast<number | null>(eb.ref('elapsed_time'), 'double precision')),
            ),
            '/',
            eb.fn<number | null>('nullif', [
              eb.fn.sum('elapsed_time').filterWhere('avg_hr', 'is not', null),
              eb.val(0),
            ]),
          ).as('weightedHeartRate'),
          eb(
            eb.fn.sum<number | null>(
              eb(eb.ref('avg_power'), '*', eb.cast<number | null>(eb.ref('elapsed_time'), 'double precision')),
            ),
            '/',
            eb.fn<number | null>('nullif', [
              eb.fn.sum('elapsed_time').filterWhere('avg_power', 'is not', null),
              eb.val(0),
            ]),
          ).as('weightedPower'),
          eb.fn
            .agg<string[]>('array_agg', ['id'])
            .orderBy('started_at', 'desc')
            .orderBy('id', 'desc')
            .filterWhere('position', '<=', 20)
            .as('sampleActivityIds'),
        ])
        .groupBy('ranked.period')
        .orderBy('ranked.period')
        .execute(),
    );
  }

  getSampledStreams({
    id,
    userId,
    types,
    from,
    to,
    maxPoints,
  }: {
    id: string;
    userId: string;
    types: StreamType[];
    from: number;
    to?: number;
    maxPoints: number;
  }) {
    // Each array is unpacked once, in order. Reading elements by subscript instead unpacks the whole array again for
    // every element, which took seconds for a recording of a few hours.
    return this.readWithTimeout(async (trx) => {
      const { rows } = await sql<{
        type: StreamType;
        values: (number | null)[];
        times: number[];
        originalPointCount: number;
        downsampling: 'uniform-index';
      }>`
        WITH times AS (
          SELECT sample.i, sample.value,
            row_number() OVER (ORDER BY sample.i) AS n,
            count(*) OVER () AS total
          FROM activity_stream
          JOIN activity ON activity.id = activity_stream.activity_id
          CROSS JOIN LATERAL unnest(activity_stream.data) WITH ORDINALITY AS sample(value, i)
          WHERE activity.id = ${id}
            AND activity.user_id = ${userId}
            AND activity_stream.type = ${StreamType.Time}
            AND sample.value >= ${from}
            ${to === undefined ? sql`` : sql`AND sample.value <= ${to}`}
        ), sampled AS MATERIALIZED (
          SELECT i, value, total
          FROM times
          WHERE (n - 1) % greatest(1, ceil(total::numeric / ${maxPoints})::bigint) = 0
        )
        SELECT stream.type, picked.*, 'uniform-index' AS downsampling
        FROM activity_stream stream
        CROSS JOIN LATERAL (
          -- A sensor that stopped before the clock did has nulls for the rest.
          SELECT array_agg(sample.value ORDER BY sampled.i) AS "values",
            array_agg(sampled.value ORDER BY sampled.i) AS times,
            max(sampled.total)::integer AS "originalPointCount"
          FROM sampled
          LEFT JOIN unnest(stream.data) WITH ORDINALITY AS sample(value, i) ON sample.i = sampled.i
          HAVING count(*) > 0
        ) picked
        WHERE stream.activity_id = ${id} AND stream.type = ANY(${types}::text[])
        ORDER BY stream.type
      `.execute(trx);
      return rows;
    });
  }

  getLaps(activityId: string, userId: string, limit: number) {
    return this.db
      .selectFrom('lap')
      .innerJoin('activity', 'activity.id', 'lap.activity_id')
      .select(['lap.lap_index', 'lap.started_at', 'lap.elapsed_time', 'lap.distance', 'lap.avg_hr', 'lap.avg_power'])
      .where('lap.activity_id', '=', activityId)
      .where('activity.user_id', '=', userId)
      .orderBy('lap.lap_index')
      .limit(limit)
      .execute();
  }

  async count(
    search?: string,
    userId?: string,
    tags?: ActivityTag[],
    tagMatch: 'any' | 'all' = 'any',
    feedUserId?: string,
  ): Promise<number> {
    let query = this.db.selectFrom('activity').select(({ fn }) => fn.countAll<number>().as('count'));
    if (userId) {
      query = query.where('activity.user_id', '=', userId);
    }
    if (feedUserId) {
      query = query.where('activity.user_id', '=', sql<string>`ANY(${feedAuthors(feedUserId)})`);
    }
    if (search) {
      query = query.where((eb) => matchesSearch(eb, search));
    }
    if (tags?.length) {
      const expression =
        tagMatch === 'all'
          ? sql<boolean>`activity.tags @> ARRAY[${sql.join(tags)}]::text[]`
          : sql<boolean>`activity.tags && ARRAY[${sql.join(tags)}]::text[]`;
      query = query.where(expression);
    }
    const row = await query.executeTakeFirstOrThrow();
    return Number(row.count);
  }

  /**
  An activity's streams: every one, or only those of the given types.
  */
  getStreams(activityId: string, types?: readonly StreamType[]): Promise<Pick<ActivityStream, 'type' | 'data'>[]> {
    return this.db
      .selectFrom('activity_stream')
      .select(['type', 'data'])
      .where('activity_id', '=', activityId)
      .$if(types !== undefined, (qb) => qb.where('type', 'in', types!))
      .execute();
  }

  getBestEffortsOf(activityIds: readonly string[]) {
    return this.db
      .selectFrom('activity_best_effort')
      .selectAll()
      .where('activity_id', '=', sql<string>`ANY(${sql.val(activityIds)}::uuid[])`)
      .orderBy('activity_id')
      .orderBy('distance', 'asc')
      .execute();
  }

  listBestEfforts(
    type: BestEffortType,
    sports: ActivityType[],
    userId?: string,
    options: { year?: number; limit?: number; order?: 'rank' | 'chronological' } = {},
  ) {
    return this.db
      .selectFrom('activity_best_effort')
      .innerJoin('activity', 'activity.id', 'activity_best_effort.activity_id')
      .select([
        'activity_best_effort.activity_id',
        'activity_best_effort.distance',
        'activity_best_effort.elapsed_time',
        'activity_best_effort.value',
        'activity_best_effort.value_kind',
        'activity_best_effort.overall_rank',
        'activity_best_effort.year',
        'activity_best_effort.year_rank',
        'activity.name',
        'activity.sport',
        'activity.started_at',
      ])
      .where('activity_best_effort.type', '=', type)
      .where('activity.sport', 'in', sports)
      .$if(!!userId, (qb) => qb.where('activity.user_id', '=', userId!))
      .where('activity.exclude_from_rankings', '=', false)
      .$if(options.year !== undefined, (qb) => qb.where('activity_best_effort.year', '=', options.year!))
      .$if(options.order === 'rank', (qb) => qb.orderBy('activity_best_effort.overall_rank', 'asc'))
      .orderBy('activity.started_at', options.order === 'rank' ? 'desc' : 'asc')
      .orderBy('activity.id', 'asc')
      .$if(options.limit !== undefined, (qb) => qb.limit(options.limit!))
      .execute();
  }

  listTopBestEfforts(activityIds: string[]) {
    return this.db
      .selectFrom('activity_best_effort')
      .innerJoin('activity', 'activity.id', 'activity_best_effort.activity_id')
      .select([
        'activity_best_effort.activity_id',
        'activity_best_effort.type',
        'activity_best_effort.value',
        'activity_best_effort.overall_rank',
        'activity_best_effort.year_rank',
      ])
      .where('activity_best_effort.activity_id', 'in', activityIds)
      .where('activity.exclude_from_rankings', '=', false)
      .where((eb) =>
        eb.or([eb('activity_best_effort.overall_rank', '<=', 3), eb('activity_best_effort.year_rank', '<=', 3)]),
      )
      .execute();
  }

  /**
  Sums a user's activities per local calendar month and sport. Each activity counts in the month of its own local
  start time; one saved without an offset falls back to `timeZone`.
  */
  listMonthTotals(userId: string, timeZone: string) {
    const localStart = sql`CASE
      WHEN activity.timezone_offset_minutes IS NULL THEN activity.started_at AT TIME ZONE ${timeZone}
      ELSE (activity.started_at AT TIME ZONE 'UTC') + make_interval(mins => activity.timezone_offset_minutes)
    END`;
    return this.db
      .selectFrom('activity')
      .leftJoin('activity_metric', 'activity_metric.activity_id', 'activity.id')
      .leftJoin('strength_workout', 'strength_workout.activity_id', 'activity.id')
      .select([
        sql<string>`to_char(${localStart}, 'YYYY-MM')`.as('month'),
        'activity.sport',
        sql<number>`count(*)::integer`.as('count'),
        sql<number>`coalesce(sum(activity_metric.distance), 0)::float8`.as('distance'),
        sql<number>`coalesce(sum(coalesce(
          activity_metric.moving_time,
          activity_metric.elapsed_time,
          (strength_workout.summary->>'durationSeconds')::integer
        )), 0)::integer`.as('moving_time'),
        sql<number>`coalesce(sum((strength_workout.summary->>'volumeKg')::float8), 0)::float8`.as('volume_kg'),
      ])
      .where('activity.user_id', '=', userId)
      .groupBy([sql`1`, 'activity.sport'])
      .orderBy(sql`1`, 'desc')
      .orderBy('activity.sport', 'asc')
      .execute();
  }

  /**
  A user's best effort of each type, leaving out the types they have none of. The one ranked first overall is also
  first in its year. No index holds the ranks, but picking out those few rows is still faster than sorting all the
  user's efforts. A type without one, because its best activity was just deleted or nothing is ranked yet, falls
  back to the best of what is stored.
  */
  async listTopEffortPerType(types: readonly BestEffortType[], sports: readonly ActivityType[], userId: string) {
    const efforts = sql`
      FROM activity_best_effort AS effort
      JOIN activity ON activity.id = effort.activity_id
      WHERE activity.user_id = ${userId}
        AND activity.sport = ANY(${sql.val(sports)}::text[])
        AND NOT activity.exclude_from_rankings
    `;
    const columns = sql`effort.type, effort.activity_id, effort.value, activity.name, activity.started_at`;
    const { rows } = await sql<{
      type: BestEffortType;
      activity_id: string;
      value: number;
      name: string | null;
      started_at: Timestamp;
    }>`
      WITH ranked AS (
        SELECT ${columns} ${efforts}
          AND effort.type = ANY(${sql.val(types)}::text[])
          AND effort.year_rank = 1
          AND effort.overall_rank = 1
      )
      SELECT * FROM ranked
      UNION ALL
      (
        SELECT DISTINCT ON (effort.type) ${columns} ${efforts}
          AND effort.type = ANY(ARRAY(SELECT unnest(${sql.val(types)}::text[]) EXCEPT SELECT type FROM ranked))
        ORDER BY effort.type, effort.overall_rank, activity.started_at DESC, activity.id
      )
    `.execute(this.db);
    return rows;
  }

  /**
  Stores the given fields. A sport or a ranking exclusion among them counts as changed: what was computed from it is
  removed, and the caller queues the jobs that compute it again.
  */
  async update(id: string, input: UpdateActivityInput, userId?: string, transaction?: KondisTransaction) {
    const updateWithTransaction = async (trx: KondisTransaction) => {
      const invalidatesBestEfforts = input.sport !== undefined;
      const invalidatesRoutes = invalidatesBestEfforts || input.exclude_from_rankings !== undefined;
      const row = await trx
        .updateTable('activity')
        .set({
          ...input,
          ...(invalidatesBestEfforts && { best_efforts_computed_at: null }),
          ...(invalidatesRoutes && { route_matches_computed_at: null }),
        })
        .where('id', '=', id)
        .$if(!!userId, (qb) => qb.where('user_id', '=', userId!))
        .returning('id')
        .executeTakeFirst();
      if (!row) {
        return row;
      }

      if (invalidatesRoutes) {
        await this.deleteRouteMatches(id, trx);
      }
      if (invalidatesBestEfforts) {
        await trx.deleteFrom('activity_best_effort').where('activity_id', '=', id).execute();
      } else if (input.exclude_from_rankings) {
        // The efforts stay, but their medals must not show until the ranking has run.
        await trx
          .updateTable('activity_best_effort')
          .set({ overall_rank: UNRANKED, year_rank: UNRANKED })
          .where('activity_id', '=', id)
          .execute();
      }
      return row;
    };
    const updated = transaction
      ? await updateWithTransaction(transaction)
      : await this.db.transaction().execute(updateWithTransaction);
    return updated ? this.getById(updated.id, userId, transaction) : undefined;
  }

  async setLocation(id: string, location: GeoPoint | null, executor: KondisExecutor = this.db): Promise<void> {
    await executor
      .updateTable('activity')
      .set({ location: geographyPoint(location) })
      .where('id', '=', id)
      .execute();
  }

  /**
  Computes an activity's best efforts again. Returns who owns the activity, 'missing' when it no longer exists and
  'pending' while it has no metrics yet.

  Whoever changes or removes the efforts of a stored activity locks the activity first, as deleting it does by
  itself. The ranking counts on that.
  */
  async recomputeBestEfforts(activityId: string): Promise<'missing' | 'pending' | { userId: string }> {
    return this.db.transaction().execute(async (trx) => {
      const activity = await trx
        .selectFrom('activity')
        .select(['sport', 'user_id'])
        .where('id', '=', activityId)
        .forUpdate()
        .executeTakeFirst();
      if (!activity) {
        return 'missing';
      }

      // Speed, cadence, position and temperature make up about half of a recording and no best effort reads them.
      const streamTypes = BEST_EFFORT_STREAMS[getActivityTypeSettings(activity.sport).bestEffortGroup];
      const [streams, metrics] = await Promise.all([
        streamTypes.length === 0
          ? []
          : trx
              .selectFrom('activity_stream')
              .select(['type', 'data'])
              .where('activity_id', '=', activityId)
              .where('type', 'in', streamTypes)
              .execute(),
        trx
          .selectFrom('activity_metric')
          .select(['elapsed_time', 'distance', 'elevation_gain'])
          .where('activity_id', '=', activityId)
          .executeTakeFirst(),
      ]);
      if (!metrics) {
        return 'pending';
      }

      await trx.deleteFrom('activity_best_effort').where('activity_id', '=', activityId).execute();
      const efforts = bestEffortRows(activity.sport, streams, metrics);
      if (efforts.length > 0) {
        await trx
          .insertInto('activity_best_effort')
          .values(efforts.map((effort) => ({ activity_id: activityId, ...effort })))
          .onConflict((conflict) => conflict.columns(['activity_id', 'type']).doNothing())
          .execute();
      }
      await trx
        .updateTable('activity')
        .set({ best_efforts_computed_at: sql`now()` })
        .where('id', '=', activityId)
        .execute();
      return { userId: activity.user_id };
    });
  }

  /**
  Ranks best efforts again, everyone's or only the given users'. A user's efforts are ranked against their own,
  overall and within each year, and only the rows whose rank or year changed are written.

  `addedActivityIds` limits the work to the types of effort those activities have. That is enough when adding them is
  all that happened since the last ranking; any other change needs the full one.
  */
  async refreshBestEffortRankings(
    userIds?: readonly string[],
    executor?: KondisExecutor,
    addedActivityIds?: readonly string[],
  ): Promise<void> {
    if (userIds?.length === 0) {
      return;
    }
    if (!executor) {
      return this.db.transaction().execute((trx) => this.refreshBestEffortRankings(userIds, trx, addedActivityIds));
    }

    await sql`SELECT pg_advisory_xact_lock(hashtext('kondis:best-effort-rankings'))`.execute(executor);
    const year = localYear(sql.ref('activity.started_at'), sql.ref('activity.timezone_offset_minutes'));
    await sql`
      WITH effort AS (
        SELECT
          activity_best_effort.activity_id,
          activity_best_effort.type,
          activity_best_effort.year AS stored_year,
          activity_best_effort.overall_rank AS stored_overall_rank,
          activity_best_effort.year_rank AS stored_year_rank,
          activity.user_id,
          activity.exclude_from_rankings AS excluded,
          activity.sport IN ('run', 'trail_run', 'virtual_run') AS running,
          ${year} AS year,
          -- A shorter time is better; for everything else a larger value is.
          CASE
            WHEN activity_best_effort.value_kind = 'duration' THEN activity_best_effort.value
            ELSE -activity_best_effort.value
          END AS score
        FROM activity_best_effort
        JOIN activity ON activity.id = activity_best_effort.activity_id
        WHERE true
        ${userIds ? sql`AND activity.user_id = ANY(${sql.val(userIds)}::uuid[])` : sql``}
        ${
          addedActivityIds
            ? sql`AND activity_best_effort.type = ANY(ARRAY(
                SELECT DISTINCT type FROM activity_best_effort WHERE activity_id = ANY(${sql.val(addedActivityIds)}::uuid[])
              ))`
            : sql``
        }
      ), ranked AS (
        SELECT
          activity_id,
          type,
          year,
          stored_year,
          stored_overall_rank,
          stored_year_rank,
          -- The order of the types does not matter, and comparing them byte by byte makes the sorts faster.
          CASE WHEN excluded THEN ${UNRANKED} ELSE row_number() OVER (
            PARTITION BY excluded, user_id, running, type COLLATE "C" ORDER BY score, activity_id
          ) END::integer AS overall_rank,
          CASE WHEN excluded THEN ${UNRANKED} ELSE row_number() OVER (
            PARTITION BY excluded, user_id, running, type COLLATE "C", year ORDER BY score, activity_id
          ) END::integer AS year_rank
        FROM effort
      ), changed AS MATERIALIZED (
        -- Compared as read above, so that only the rows to write are looked up again.
        SELECT activity_id, type, year, overall_rank, year_rank
        FROM ranked
        WHERE (stored_year, stored_overall_rank, stored_year_rank) IS DISTINCT FROM (year, overall_rank, year_rank)
      ), locked AS MATERIALIZED (
        -- An activity is locked before its efforts are written. Deleting it locks it and then its efforts, in an
        -- order of its own, so without this each could hold an effort that the other waits for. A key-share lock
        -- waits for a delete or an edit of the activity and for nothing else.
        SELECT id FROM activity
        WHERE id = ANY(ARRAY(SELECT DISTINCT activity_id FROM changed))
        ORDER BY id
        FOR KEY SHARE
      )
      UPDATE activity_best_effort AS stored
      SET year = changed.year, overall_rank = changed.overall_rank, year_rank = changed.year_rank
      FROM changed
      JOIN locked ON locked.id = changed.activity_id
      WHERE stored.activity_id = changed.activity_id
        AND stored.type = changed.type
    `.execute(executor);
  }
}
