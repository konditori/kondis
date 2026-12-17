import { Effect, Exit } from 'effect';
import { describe, expect, it } from 'vitest';

import type { DirectActivityCreateDto } from 'src/dtos/activity.dto';
import { ActivityType } from 'src/enum';
import { BadRequestError } from 'src/errors';
import type { ActivityRecord } from 'src/types';
import { directActivityRows, toActivityDto, validateActivityTags } from 'src/utils/direct-activity';

const input: DirectActivityCreateDto = {
  sport: ActivityType.WeightTraining,
  name: 'Legs',
  description: null,
  tags: [],
  startedAt: '2026-12-07T10:00:00.000Z',
  timezoneOffsetMinutes: 60,
  metrics: {
    elapsedTime: 3600,
    movingTime: 3000,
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
};

describe(validateActivityTags.name, () => {
  it('allows Long Run on runs', () => {
    expect(Exit.isSuccess(Effect.runSyncExit(validateActivityTags(ActivityType.TrailRun, ['long_run'])))).toBe(true);
  });

  it('rejects Long Run on other sports', () => {
    const error = Effect.runSync(Effect.flip(validateActivityTags(ActivityType.Ride, ['long_run'])));
    expect(error).toBeInstanceOf(BadRequestError);
  });
});

describe(directActivityRows.name, () => {
  it('links the upload, activity and metrics rows', () => {
    const rows = directActivityRows(
      'user-1',
      input,
      { uploadId: 'upload-1', activityId: 'activity-1' },
      { originalName: 'Strength workout', checksumPrefix: 'strength' },
    );

    expect(rows.upload).toMatchObject({
      id: 'upload-1',
      checksum: 'strength:upload-1',
      original_name: 'Strength workout',
      user_id: 'user-1',
      status: 'parsed',
    });
    expect(rows.activity.activity).toMatchObject({
      id: 'activity-1',
      upload_id: 'upload-1',
      user_id: 'user-1',
      sport: ActivityType.WeightTraining,
      started_at: new Date('2026-12-07T10:00:00.000Z'),
      timezone_offset_minutes: 60,
    });
    expect(rows.metrics).toMatchObject({ elapsed_time: 3600, moving_time: 3000, distance: null });
  });

  it('defaults to a direct upload', () => {
    const { upload } = directActivityRows('user-1', input, { uploadId: 'u', activityId: 'a' });
    expect(upload).toMatchObject({ checksum: 'direct:u', original_name: 'Direct activity data' });
  });
});

describe(toActivityDto.name, () => {
  const record: ActivityRecord = {
    id: '00000000-0000-4000-8000-000000000001',
    upload_id: '00000000-0000-4000-8000-000000000002',
    user_id: '00000000-0000-4000-8000-000000000003',
    sport: ActivityType.WeightTraining,
    name: 'Legs',
    description: null,
    exclude_from_rankings: false,
    map_type: null,
    tags: [],
    revision: 1,
    started_at: new Date('2026-12-07T10:00:00.000Z'),
    timezone_offset_minutes: 60,
    location: { latitude: 59.3293, longitude: 18.0686 },
    metrics_computed_at: null,
    best_efforts_computed_at: null,
    route_matches_computed_at: null,
    metrics: null,
    created_at: new Date('2026-12-07T11:00:00.000Z'),
    updated_at: new Date('2026-12-07T11:00:00.000Z'),
  };

  it('gives where the activity took place', () => {
    expect(toActivityDto(record).location).toEqual({ latitude: 59.3293, longitude: 18.0686 });
  });

  it('gives a null location for an activity without one', () => {
    expect(toActivityDto({ ...record, location: null }).location).toBeNull();
  });
});
