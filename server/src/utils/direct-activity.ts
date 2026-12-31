import { Effect } from 'effect';
import type { NewUpload } from 'src/db/schema';
import { ActivitySchema, type ActivityDto, type DirectActivityCreateDto } from 'src/dtos/activity.dto';
import { ActivityType } from 'src/enum';
import { BadRequestError } from 'src/errors';
import type { Timestamp } from 'src/schema/decorators';
import type { ActivityMetrics, ActivityRecord, CreateActivityInput } from 'src/types';

/**
Pure activity rules shared by the services that write activities, so none of them has to call another service.
*/

export const validateActivityTags = (
  sport: ActivityType,
  tags: readonly string[],
): Effect.Effect<void, BadRequestError> =>
  tags.includes('long_run') && ![ActivityType.Run, ActivityType.TrailRun, ActivityType.VirtualRun].includes(sport)
    ? Effect.fail(new BadRequestError({ message: 'Long Run is only available for run activities' }))
    : Effect.void;

export type DirectActivitySource = { originalName?: string; checksumPrefix?: string };

export type DirectActivityRows = {
  upload: NewUpload;
  activity: CreateActivityInput;
  metrics: ActivityMetrics;
};

/**
The upload, activity and metric rows for an activity that arrives as data rather than as a file.
The caller writes them in one transaction, in that order.
*/
export const directActivityRows = (
  userId: string,
  input: DirectActivityCreateDto,
  ids: { uploadId: string; activityId: string },
  source: DirectActivitySource = {},
): DirectActivityRows => ({
  upload: {
    id: ids.uploadId,
    checksum: `${source.checksumPrefix ?? 'direct'}:${ids.uploadId}`,
    original_name: source.originalName ?? 'Direct activity data',
    byte_size: 0,
    storage_path: '',
    user_id: userId,
    status: 'parsed',
  },
  activity: {
    activity: {
      id: ids.activityId,
      upload_id: ids.uploadId,
      user_id: userId,
      sport: input.sport,
      name: input.name,
      description: input.description,
      tags: input.tags,
      started_at: new Date(input.startedAt),
      timezone_offset_minutes: input.timezoneOffsetMinutes,
    },
    streams: input.streams,
    laps: input.laps.map((lap) => ({
      lap_index: lap.lapIndex,
      started_at: lap.startedAt ? new Date(lap.startedAt) : null,
      elapsed_time: lap.elapsedTime,
      moving_time: lap.movingTime,
      distance: lap.distance,
      avg_hr: lap.avgHr,
      max_hr: lap.maxHr,
      avg_power: lap.avgPower,
      avg_speed_mps: lap.avgSpeedMps,
    })),
  },
  metrics: {
    elapsed_time: input.metrics.elapsedTime,
    moving_time: input.metrics.movingTime,
    distance: input.metrics.distance,
    elevation_gain: input.metrics.elevationGain,
    elevation_loss: input.metrics.elevationLoss,
    avg_speed: input.metrics.avgSpeed,
    max_speed: input.metrics.maxSpeed,
    avg_hr: input.metrics.avgHr,
    max_hr: input.metrics.maxHr,
    avg_cadence: input.metrics.avgCadence,
    max_cadence: input.metrics.maxCadence,
    avg_power: input.metrics.avgPower,
    max_power: input.metrics.maxPower,
    normalized_power: input.metrics.normalizedPower,
    calories: input.metrics.calories,
  },
});

// The keys are the names of our own columns, never something a client sent, so this grows no larger than the schema.
const camelCaseNames = new Map<string, string>();
const camelCaseKey = (key: string) => {
  let name = camelCaseNames.get(key);
  if (name === undefined) {
    name = key.replaceAll(/_([a-z0-9])/g, (_, character: string) => character.toUpperCase());
    camelCaseNames.set(key, name);
  }
  return name;
};
const camelCaseKeys = (row: object) =>
  Object.fromEntries(Object.entries(row).map(([key, value]) => [camelCaseKey(key), value]));
export const isoString = (value: Timestamp) => (value instanceof Date ? value : new Date(value)).toISOString();

export const toActivityDto = (activity: ActivityRecord, uploadFileName?: string): ActivityDto => {
  const {
    metrics,
    strength,
    metrics_computed_at: metricsComputedAt,
    best_efforts_computed_at: _bestEffortsComputedAt,
    route_matches_computed_at: _routeMatchesComputedAt,
    ...core
  } = activity;
  return ActivitySchema.parse({
    ...camelCaseKeys(core),
    ...(strength && { strength }),
    ...(uploadFileName && { uploadFileName }),
    metrics: metricsComputedAt === null || !metrics ? null : camelCaseKeys(metrics),
    startedAt: isoString(activity.started_at),
    createdAt: isoString(activity.created_at),
    updatedAt: isoString(activity.updated_at),
  });
};
