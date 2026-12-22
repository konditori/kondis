import { type Expression, type ExpressionBuilder, sql } from 'kysely';
import { jsonObjectFrom } from 'kysely/helpers/postgres';

import {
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
import { getColumns } from 'src/schema/decorators';
import { ActivityMetricTable } from 'src/schema/tables/activity-metric.table';
import { ActivityTable } from 'src/schema/tables/activity.table';
import type {
  ActivityGeometryColumn,
  ActivityMetrics,
  ActivityRecord,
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

const selectStrengthSummary = (eb: ExpressionBuilder<DB, 'activity'>) =>
  eb
    .selectFrom('strength_workout')
    .select(({ ref }) =>
      sql<NonNullable<ActivityRecord['strength']>>`
      ${ref('summary')} || jsonb_build_object(
        'workoutId', ${ref('strength_workout.id')},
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
          WHERE strength_record.workout_id = ${ref('strength_workout.id')} AND strength_record.previous_value IS NOT NULL
        ), '[]'::jsonb),
        'year', ${localYear(ref('strength_workout.started_at'), ref('strength_workout.timezone_offset_minutes'))},
        'exercises', coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'exerciseId', lift.exercise_id,
            'exerciseName', exercise.name,
            'equipment', exercise.equipment,
            'barKg', CASE WHEN exercise.equipment = 'barbell'
              THEN coalesce(exercise_preference.bar_kg, preference.bar_kg, 20) END,
            'sets', lift.sets,
            'yearRank', CASE WHEN standing.workouts > 1 AND standing.rank <= 3 THEN standing.rank END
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
            WHERE block.workout_id = ${ref('strength_workout.id')}
              AND lift_set.completed_at IS NOT NULL
              AND lift_set.reps > 0
            GROUP BY block.exercise_id
          ) lift
          JOIN exercise ON exercise.id = lift.exercise_id
          LEFT JOIN strength_preference preference ON preference.user_id = ${ref('strength_workout.user_id')}
          LEFT JOIN strength_exercise_preference exercise_preference
            ON exercise_preference.user_id = ${ref('strength_workout.user_id')}
            AND exercise_preference.exercise_id = lift.exercise_id
          -- Rank the workout's heaviest set (most reps breaking a tie, then the earlier workout) among the
          -- lifter's finished workouts with this lift in the same calendar year, as best efforts rank a 5K.
          LEFT JOIN LATERAL (
            SELECT ranked.rank, ranked.workouts
            FROM (
              SELECT tops.id,
                row_number() OVER (ORDER BY tops.top_grams DESC, tops.top_reps DESC, tops.started_at, tops.id) AS rank,
                count(*) OVER () AS workouts
              FROM (
                SELECT other.id, other.started_at,
                  (array_agg(round(other_set.weight_kg * 1000) ORDER BY other_set.weight_kg DESC, other_set.reps DESC))[1]
                    AS top_grams,
                  (array_agg(other_set.reps ORDER BY other_set.weight_kg DESC, other_set.reps DESC))[1] AS top_reps
                FROM strength_workout other
                JOIN strength_block other_block ON other_block.workout_id = other.id
                JOIN strength_set other_set ON other_set.block_id = other_block.id
                WHERE other.user_id = ${ref('strength_workout.user_id')}
                  AND other.status = 'finished'
                  AND other.started_at > ${ref('strength_workout.started_at')} - interval '1 year'
                  AND other.started_at < ${ref('strength_workout.started_at')} + interval '1 year'
                  AND ${localYear(sql.ref('other.started_at'), sql.ref('other.timezone_offset_minutes'))}
                    = ${localYear(ref('strength_workout.started_at'), ref('strength_workout.timezone_offset_minutes'))}
                  AND other_block.exercise_id = lift.exercise_id
                  AND other_set.completed_at IS NOT NULL
                  AND other_set.kind = 'working'
                  AND NOT other_set.failed
                  AND other_set.weight_kg > 0
                  AND other_set.reps > 0
                GROUP BY other.id
              ) tops
            ) ranked
            WHERE ranked.id = ${ref('strength_workout.id')}
          ) standing ON true
        ), '[]'::jsonb)
      ) || coalesce((
        -- A workout logged in pounds reads in pounds afterwards, whatever the viewer's own units. With
        -- sets in both units there is no one unit, and the key is left out.
        SELECT jsonb_build_object('weightUnit', min(unit_set.entered_unit))
        FROM strength_block unit_block
        JOIN strength_set unit_set ON unit_set.block_id = unit_block.id
        WHERE unit_block.workout_id = ${ref('strength_workout.id')}
          AND unit_set.completed_at IS NOT NULL
          AND unit_set.weight_kg > 0
        HAVING count(DISTINCT unit_set.entered_unit) = 1
      ), '{}'::jsonb)
    `.as('strength'),
    )
    .whereRef('strength_workout.activity_id', '=', 'activity.id')
    .as('strength');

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
    const created = sql<string>`(SELECT id FROM created)`;
    const efforts = input.metrics ? bestEffortRows(input.activity.sport, input.streams, input.metrics) : [];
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
    ];
    if (input.streams.length > 0) {
      statements.push(
        sql`streams AS (${executor.insertInto('activity_stream').values(
          input.streams.map((stream) => ({
            activity_id: created,
            type: stream.type,
            data: numberArray(stream.data),
          })),
        )})`,
      );
    }
    if (input.laps.length > 0) {
      statements.push(
        sql`laps AS (${executor
          .insertInto('lap')
          .values(input.laps.map((lap) => ({ id: crypto.randomUUID(), ...lap, activity_id: created })))})`,
      );
    }
    if (input.metrics) {
      statements.push(
        sql`metrics AS (${executor.insertInto('activity_metric').values({ activity_id: created, ...input.metrics })})`,
      );
    }
    if (efforts.length > 0) {
      statements.push(
        sql`efforts AS (${executor
          .insertInto('activity_best_effort')
          .values(efforts.map((effort) => ({ activity_id: created, ...effort })))})`,
      );
    }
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

  getById(id: string, userId?: string, executor: KondisExecutor = this.db) {
    return this.selectActivities(executor)
      .where('activity.id', '=', id)
      .$if(!!userId, (qb) => qb.where('activity.user_id', '=', userId!))
      .executeTakeFirst();
  }

  /**
  The activities with these ids that exist, in no particular order.
  */
  getByIds(ids: readonly string[]) {
    return this.selectActivities(this.db)
      .where('activity.id', '=', sql<string>`ANY(${sql.val(ids)}::uuid[])`)
      .execute();
  }

  private selectActivities(executor: KondisExecutor) {
    return executor
      .selectFrom('activity')
      .select(ACTIVITY_COLUMNS)
      .select(selectLocation)
      .select(selectStrengthSummary)
      .select((eb) =>
        jsonObjectFrom(
          eb
            .selectFrom('activity_metric')
            .select(METRIC_COLUMNS)
            .whereRef('activity_metric.activity_id', '=', 'activity.id'),
        ).as('metrics'),
      );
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

  getDetailById(id: string, userId?: string) {
    return this.db
      .selectFrom('activity')
      .select(ACTIVITY_COLUMNS)
      .select(selectLocation)
      .select(selectStrengthSummary)
      .select((eb) =>
        jsonObjectFrom(
          eb
            .selectFrom('activity_metric')
            .select(METRIC_COLUMNS)
            .whereRef('activity_metric.activity_id', '=', 'activity.id'),
        ).as('metrics'),
      )
      .select(sql<string | null>`ST_AsGeoJSON(track)`.as('track_geojson'))
      .select(sql<string | null>`ST_AsGeoJSON(detail_track)`.as('detail_track_geojson'))
      .select((eb) =>
        eb
          .selectFrom('activity_route_match')
          .select(({ fn }) => fn.countAll<number>().as('count'))
          .whereRef('activity_route_match.activity_id', '=', 'activity.id')
          .as('matched_route_count'),
      )
      .where('activity.id', '=', id)
      .$if(!!userId, (qb) => qb.where('activity.user_id', '=', userId!))
      .executeTakeFirst();
  }

  /**
  The pairs of activities on the same route, for each of the given activities: which one, and which activity it
  matches. An activity matches itself. One that is left out of rankings, or has no track, matches nothing.
  */
  private async computeRouteMatches(
    activityIds: readonly string[],
    executor: KondisExecutor,
  ): Promise<{ source_id: string; id: string }[]> {
    // Everything a match needs is stored beside the track: where it starts and ends, its length and its shape.
    // The candidates are the activities that start where this one does, found through the index on route_start,
    // so the cost follows how often this route was run, not how many activities there are.
    const { rows } = await sql<{ source_id: string; id: string }>`
      WITH source AS MATERIALIZED (
        SELECT id, sport, route_start, route_end, route_length, route_shape, route_embedding
        FROM activity
        WHERE id = ANY(${sql.val(activityIds)}::uuid[])
          AND exclude_from_rankings = false
          AND route_shape IS NOT NULL
          AND route_embedding IS NOT NULL
      )
      SELECT source.id AS source_id, candidate.id
      FROM source
      CROSS JOIN LATERAL (
        SELECT candidate.id, candidate.route_shape
        FROM activity AS candidate
        WHERE ST_DWithin(candidate.route_start, source.route_start, ${ROUTE_ENDPOINT_TOLERANCE_METERS})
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
      WHERE candidate.id = source.id
         OR ST_FrechetDistance(candidate.route_shape, source.route_shape) <= ${ROUTE_FRECHET_TOLERANCE_METERS}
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

  listRecentPage({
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
  }) {
    let query = this.db
      .selectFrom('activity')
      .select(ACTIVITY_COLUMNS)
      .select(selectLocation)
      .select(selectStrengthSummary)
      .select((eb) =>
        jsonObjectFrom(
          eb
            .selectFrom('activity_metric')
            .select(METRIC_COLUMNS)
            .whereRef('activity_metric.activity_id', '=', 'activity.id'),
        ).as('metrics'),
      )
      .select((eb) =>
        (includeTrack ? eb.fn<string | null>('ST_AsGeoJSON', ['track']) : eb.val(null)).as('track_geojson'),
      );
    if (userId) {
      query = query.where('activity.user_id', '=', userId);
    }
    if (feedUserId) {
      query = query
        .where(({ or, eb, exists, selectFrom }) =>
          or([
            eb('activity.user_id', '=', feedUserId),
            exists(
              selectFrom('user_follow')
                .select('follower_id')
                .where('follower_id', '=', feedUserId)
                .whereRef('followee_id', '=', 'activity.user_id'),
            ),
          ]),
        )
        .where(
          sql<boolean>`NOT EXISTS (SELECT 1 FROM user_block b WHERE (b.blocker_id = ${feedUserId}::uuid AND b.blocked_id = activity.user_id) OR (b.blocker_id = activity.user_id AND b.blocked_id = ${feedUserId}::uuid))`,
        );
    }

    if (search) {
      const pattern = `%${search}%`;
      query = query.where(({ or, eb }) =>
        or(
          searchFields === 'name-description'
            ? [eb('activity.name', 'ilike', pattern), eb('activity.description', 'ilike', pattern)]
            : [
                eb('activity.name', 'ilike', pattern),
                eb('activity.description', 'ilike', pattern),
                sql<boolean>`activity.sport ILIKE ${pattern}`,
                sql<boolean>`activity.tags::text ILIKE ${pattern}`,
              ],
        ),
      );
    }

    if (tags?.length) {
      query = query.where((eb) => eb('activity.tags', tagMatch === 'all' ? '@>' : '&&', eb.val(tags)));
    }

    if (cursor) {
      query = query.where(({ and, eb, or }) =>
        or([
          eb('activity.started_at', '<', cursor.startedAt),
          and([eb('activity.started_at', '=', cursor.startedAt), eb('activity.id', '<', cursor.id)]),
        ]),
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

    return query.orderBy('activity.started_at', 'desc').orderBy('activity.id', 'desc').limit(limit).execute();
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
    return this.readWithTimeout((trx) =>
      trx
        .with('time_indices', (db) =>
          db
            .selectFrom('activity_stream')
            .innerJoin('activity', 'activity.id', 'activity_stream.activity_id')
            .select('activity_stream.data')
            .select((eb) => eb.fn<number>('generate_subscripts', [eb.ref('activity_stream.data'), eb.val(1)]).as('i'))
            .where('activity.id', '=', id)
            .where('activity.user_id', '=', userId)
            .where('activity_stream.type', '=', StreamType.Time),
        )
        .with('times', (db) =>
          db
            .selectFrom('time_indices')
            .select('i')
            // Kysely has no PostgreSQL array-subscript builder; only these expressions use SQL.
            .select(sql<number>`data[i]`.as('value'))
            .select((eb) => [
              eb.fn
                .agg<number>('row_number', [])
                .over((window) => window.orderBy('i'))
                .as('n'),
              eb.fn.countAll<number>().over().as('total'),
            ])
            .where(sql<number>`data[i]`, '>=', from)
            .$if(to !== undefined, (qb) => qb.where(sql<number>`data[i]`, '<=', to!)),
        )
        .with('sampled', (db) =>
          db
            .selectFrom('times')
            .selectAll()
            .where((eb) =>
              eb(
                eb(
                  eb.parens(eb(eb.ref('n'), '-', eb.val(1))),
                  '%',
                  eb.fn<number>('greatest', [
                    eb.val(1),
                    eb.cast(eb.fn('ceil', [eb(eb.cast(eb.ref('total'), 'numeric'), '/', eb.val(maxPoints))]), 'bigint'),
                  ]),
                ),
                '=',
                eb.val(0),
              ),
            ),
        )
        .selectFrom('sampled as t')
        .innerJoin('activity_stream as s', (join) => join.on('s.activity_id', '=', id))
        .where('s.type', 'in', types)
        .select('s.type')
        .select((eb) => [
          eb.fn
            .agg<(number | null)[]>('array_agg', [sql<number | null>`s.data[t.i]`])
            .orderBy('t.i')
            .as('values'),
          eb.fn.agg<number[]>('array_agg', ['t.value']).orderBy('t.i').as('times'),
          eb.cast<number>(eb.fn.max('t.total'), 'integer').as('originalPointCount'),
          eb.val('uniform-index').as('downsampling'),
        ])
        .groupBy('s.type')
        .orderBy('s.type')
        .execute(),
    );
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
      query = query
        .where(({ or, eb, exists, selectFrom }) =>
          or([
            eb('activity.user_id', '=', feedUserId),
            exists(
              selectFrom('user_follow')
                .select('follower_id')
                .where('follower_id', '=', feedUserId)
                .whereRef('followee_id', '=', 'activity.user_id'),
            ),
          ]),
        )
        .where(
          sql<boolean>`NOT EXISTS (SELECT 1 FROM user_block b WHERE (b.blocker_id = ${feedUserId}::uuid AND b.blocked_id = activity.user_id) OR (b.blocker_id = activity.user_id AND b.blocked_id = ${feedUserId}::uuid))`,
        );
    }
    if (search) {
      const pattern = `%${search}%`;
      query = query.where(({ or, eb }) =>
        or([
          eb('activity.name', 'ilike', pattern),
          eb('activity.description', 'ilike', pattern),
          sql<boolean>`activity.sport ILIKE ${pattern}`,
          sql<boolean>`activity.tags::text ILIKE ${pattern}`,
        ]),
      );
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

  getStreams(activityId: string): Promise<ActivityStream[]> {
    return this.db.selectFrom('activity_stream').selectAll().where('activity_id', '=', activityId).execute();
  }

  getBestEfforts(activityId: string) {
    return this.getBestEffortsOf([activityId]);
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

  countTopBestEfforts(activityIds: string[]) {
    return this.db
      .selectFrom('activity_best_effort')
      .innerJoin('activity', 'activity.id', 'activity_best_effort.activity_id')
      .select(['activity_best_effort.activity_id', sql<number>`count(*)::int`.as('achievement_count')])
      .where('activity_best_effort.activity_id', 'in', activityIds)
      .where('activity.exclude_from_rankings', '=', false)
      .where((eb) =>
        eb.or([eb('activity_best_effort.overall_rank', '<=', 3), eb('activity_best_effort.year_rank', '<=', 3)]),
      )
      .groupBy('activity_best_effort.activity_id')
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

  listAvailableBestEffortTypes(sports: ActivityType[], userId?: string) {
    return this.db
      .selectFrom('activity_best_effort')
      .innerJoin('activity', 'activity.id', 'activity_best_effort.activity_id')
      .select('activity_best_effort.type')
      .distinct()
      .where('activity.sport', 'in', sports)
      .$if(!!userId, (qb) => qb.where('activity.user_id', '=', userId!))
      .where('activity.exclude_from_rankings', '=', false)
      .execute();
  }

  async update(id: string, input: UpdateActivityInput, userId?: string, transaction?: KondisTransaction) {
    const updateWithTransaction = async (trx: KondisTransaction) => {
      let update = trx.updateTable('activity').set(input).where('id', '=', id);
      if (userId) {
        update = update.where('user_id', '=', userId);
      }
      const row = await update.returning('id').executeTakeFirst();
      if (!row) {
        return row;
      }

      const invalidatesRoutes = input.sport !== undefined || input.exclude_from_rankings !== undefined;
      const invalidatesBestEfforts =
        input.sport !== undefined || input.tags !== undefined || input.exclude_from_rankings !== undefined;
      if (invalidatesRoutes) {
        await trx.deleteFrom('activity_route_match').where('activity_id', '=', id).execute();
        await trx.deleteFrom('activity_route_match').where('matched_activity_id', '=', id).execute();
        await trx.updateTable('activity').set({ route_matches_computed_at: null }).where('id', '=', id).execute();
      }

      if (invalidatesBestEfforts) {
        await trx.deleteFrom('activity_best_effort').where('activity_id', '=', id).execute();
        await trx.updateTable('activity').set({ best_efforts_computed_at: null }).where('id', '=', id).execute();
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
  */
  async recomputeBestEfforts(activityId: string): Promise<'missing' | 'pending' | { userId: string }> {
    return this.db.transaction().execute(async (trx) => {
      const activity = await trx
        .selectFrom('activity')
        .select(['sport', 'user_id'])
        .where('id', '=', activityId)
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
  */
  async refreshBestEffortRankings(userIds?: readonly string[], executor?: KondisExecutor): Promise<void> {
    if (userIds?.length === 0) {
      return;
    }
    if (!executor) {
      return this.db.transaction().execute((trx) => this.refreshBestEffortRankings(userIds, trx));
    }

    await sql`SELECT pg_advisory_xact_lock(hashtext('kondis:best-effort-rankings'))`.execute(executor);
    const year = localYear(sql.ref('activity.started_at'), sql.ref('activity.timezone_offset_minutes'));
    await sql`
      WITH effort AS (
        SELECT
          activity_best_effort.activity_id,
          activity_best_effort.type,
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
        ${userIds ? sql`WHERE activity.user_id = ANY(${sql.val(userIds)}::uuid[])` : sql``}
      ), ranked AS (
        SELECT
          activity_id,
          type,
          year,
          CASE WHEN excluded THEN ${UNRANKED} ELSE row_number() OVER (
            PARTITION BY excluded, user_id, running, type ORDER BY score, activity_id
          ) END::integer AS overall_rank,
          CASE WHEN excluded THEN ${UNRANKED} ELSE row_number() OVER (
            PARTITION BY excluded, user_id, running, type, year ORDER BY score, activity_id
          ) END::integer AS year_rank
        FROM effort
      )
      UPDATE activity_best_effort AS stored
      SET year = ranked.year, overall_rank = ranked.overall_rank, year_rank = ranked.year_rank
      FROM ranked
      WHERE stored.activity_id = ranked.activity_id
        AND stored.type = ranked.type
        AND (stored.year, stored.overall_rank, stored.year_rank)
          IS DISTINCT FROM (ranked.year, ranked.overall_rank, ranked.year_rank)
    `.execute(executor);
  }

  async delete(id: string, executor: KondisExecutor = this.db): Promise<void> {
    await executor.deleteFrom('activity').where('id', '=', id).execute();
  }
}
