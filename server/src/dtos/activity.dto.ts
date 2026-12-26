import { z } from '@hono/zod-openapi';

import { ACTIVITY_TAG_IDS, BEST_EFFORT_TYPES } from 'src/constants';
import { ActivityImageSchema } from 'src/dtos/activity-image.dto';
import { GeoPointSchema } from 'src/dtos/geo.dto';
import { SocialUserSchema } from 'src/dtos/social.dto';
import {
  ExerciseEquipmentSchema,
  RecordKindSchema,
  StrengthBestsSchema,
  WeightUnitSchema,
  WorkoutSummarySchema,
} from 'src/dtos/strength.dto';
import {
  ActivityMapType,
  ActivityType,
  AverageMetric,
  BestEffortGroup,
  BestEffortValueKind,
  StreamType,
} from 'src/enum';

export const ActivityTypeSchema = z.enum(ActivityType).describe('Activity sport type').meta({ id: 'ActivityType' });
export const ActivityMapTypeSchema = z
  .enum(ActivityMapType)
  .describe("How the activity's GPS track is drawn: as a route line or as a heatmap of where time was spent")
  .meta({ id: 'ActivityMapType' });
export const ActivityTypeSettingsSchema = z
  .object({
    type: ActivityTypeSchema,
    averageMetric: z.enum(AverageMetric),
    showAveragePower: z.boolean(),
    bestEffortGroup: z.enum(BestEffortGroup),
    mapType: ActivityMapTypeSchema,
  })
  .meta({ id: 'ActivityTypeSettings' });
export const ActivityTypeListResponseSchema = z.array(ActivityTypeSettingsSchema);
export const ActivityTagSchema = z.enum(ACTIVITY_TAG_IDS).meta({ id: 'ActivityTag' });
const BestEffortTypeSchema = z.enum(BEST_EFFORT_TYPES).meta({ id: 'BestEffortType' });
const BestEffortValueKindSchema = z.enum(BestEffortValueKind).meta({ id: 'BestEffortValueKind' });
const BestEffortSportSchema = z.enum(['run', 'ride']).meta({ id: 'BestEffortSport' });

export const BestEffortListParamSchema = z.object({
  sport: BestEffortSportSchema.describe('Best effort sport category'),
  type: BestEffortTypeSchema.describe('Best effort type'),
});

export const ActivityIdParamSchema = z.object({
  id: z.string().uuid().describe('Activity id'),
});

// A value this server does not know, from a newer app, gives the whole activity, as an older server does.
const wholeUnless = <Value extends string>(...values: Value[]) =>
  z.enum(values).optional().catch(undefined).openapi({ type: 'string', enum: values });

export const ActivityDetailQuerySchema = z.object({
  track: wholeUnless('simplified').describe(
    'Pass simplified for a track with only the points that show on a map of the whole route',
  ),
  analysis: wholeUnless('none', 'splits', 'profile').describe(
    'Pass how much of the analysis to send when it is not all of it: none, the splits, or the splits and the profile. The timed route points of a heatmap are then left out, in the analysis and in heatmapRoute',
  ),
});

export const ActivityListQuerySchema = z.object({
  cursor: z.string().min(1).optional().describe('Opaque cursor returned by the previous page'),
  limit: z.coerce.number().int().min(1).max(100).default(50).describe('Maximum activities to return'),
  search: z.string().trim().max(200).optional().describe('Text to search in activity name, description, or sport'),
  tags: z.string().trim().optional().describe('Comma-separated activity tags to include'),
  tagMatch: z.enum(['any', 'all']).default('any').describe('Whether any or all requested tags must match'),
});

export const ProfileActivityListQuerySchema = ActivityListQuerySchema.extend({
  track: z.enum(['none']).optional().describe('Pass none to leave out the route tracks, for a list that draws no maps'),
});

export const ActivityMetricSchema = z
  .object({
    elapsedTime: z.number().int().describe('Elapsed duration in seconds'),
    movingTime: z.number().int().nullable().describe('Moving duration in seconds'),
    distance: z.number().nullable().describe('Distance in meters'),
    elevationGain: z.number().nullable().describe('Total elevation gain in meters'),
    elevationLoss: z.number().nullable().describe('Total elevation loss in meters'),
    avgSpeed: z.number().nullable().describe('Average speed in meters per second'),
    maxSpeed: z.number().nullable().describe('Peak speed in meters per second'),
    avgHr: z.number().int().nullable().describe('Average heart rate in bpm'),
    maxHr: z.number().int().nullable().describe('Maximum heart rate in bpm'),
    avgCadence: z.number().int().nullable().describe('Average cadence in rpm'),
    maxCadence: z.number().int().nullable().describe('Maximum cadence in rpm'),
    avgPower: z.number().int().nullable().describe('Average power in watts'),
    maxPower: z.number().int().nullable().describe('Maximum power in watts'),
    normalizedPower: z.number().int().nullable().describe('Normalized power in watts'),
    calories: z.number().int().nullable().describe('Calories in kcal'),
  })
  .meta({ id: 'ActivityMetricDto' });

const ActivityStreamTypeSchema = z.enum(StreamType);
const DirectActivityLapSchema = z.object({
  lapIndex: z.number().int().nonnegative(),
  startedAt: z.string().datetime().nullable(),
  elapsedTime: z.number().int().nonnegative().nullable(),
  movingTime: z.number().int().nonnegative().nullable(),
  distance: z.number().nonnegative().nullable(),
  avgHr: z.number().int().nonnegative().nullable(),
  maxHr: z.number().int().nonnegative().nullable(),
  avgPower: z.number().int().nonnegative().nullable(),
  avgSpeedMps: z.number().nonnegative().nullable(),
});
export const DirectActivityCreateSchema = z.object({
  sport: ActivityTypeSchema,
  name: z.string().max(200).nullable(),
  description: z.string().max(10_000).nullable(),
  tags: z.array(ActivityTagSchema).max(20),
  startedAt: z.string().datetime(),
  timezoneOffsetMinutes: z.number().int().nullable(),
  metrics: ActivityMetricSchema,
  streams: z.array(z.object({ type: ActivityStreamTypeSchema, data: z.array(z.number().finite()) })),
  laps: z.array(DirectActivityLapSchema),
});
export type DirectActivityCreateDto = z.output<typeof DirectActivityCreateSchema>;

export const ActivitySchema = z.object({
  id: z.string().uuid().describe('Activity id'),
  uploadFileName: z.string().optional().describe('Original uploaded activity filename'),
  userId: z.string().uuid().nullable().optional().describe('Activity owner id'),
  athlete: SocialUserSchema.optional(),
  likeCount: z.number().int().nonnegative().optional(),
  commentCount: z.number().int().nonnegative().optional(),
  viewerLiked: z.boolean().optional(),
  sport: ActivityTypeSchema,
  name: z.string().nullable().describe('Activity name'),
  description: z.string().nullable().describe('Activity description'),
  excludeFromRankings: z.boolean().describe('Exclude from rankings'),
  mapType: ActivityMapTypeSchema.nullable().describe("Map type, or null to use the sport's default"),
  tags: z.array(ActivityTagSchema).describe('Activity tags'),
  startedAt: z.string().datetime().describe('Start time in ISO-8601 format'),
  timezoneOffsetMinutes: z.number().int().nullable().describe('Minutes east of UTC'),
  location: GeoPointSchema.nullable().describe(
    'Where the activity took place: the first GPS fix of a recording, or where a strength workout was done',
  ),
  metrics: ActivityMetricSchema.nullable().describe('Derived metrics, or null while computation is pending'),
  strength: WorkoutSummarySchema.extend({
    workoutId: z.uuid(),
    records: z
      .array(
        z.object({
          exerciseId: z.uuid(),
          exerciseName: z.string(),
          kind: RecordKindSchema,
          value: z.number(),
          previousValue: z.number(),
          weightKg: z.number(),
          reps: z.number().int(),
        }),
      )
      .describe('Records the workout beat. The first time an exercise is done sets none'),
    exercises: z
      .array(
        z.object({
          exerciseId: z.uuid(),
          exerciseName: z.string(),
          equipment: ExerciseEquipmentSchema,
          barKg: z.number().nullable().describe('The bar the lifter loads for a barbell lift, else null'),
          sets: z
            .array(z.object({ weightKg: z.number().nullable(), reps: z.number().int() }))
            .describe(
              'Completed sets apart from warm-ups and failed sets, in the order they were done. A lift with only warm-ups or failed sets gives all of them',
            ),
          yearRank: z
            .number()
            .int()
            .min(1)
            .max(3)
            .nullable()
            .describe(
              "Rank of the workout's heaviest set among the lifter's workouts with this lift that year, if in the top three",
            ),
        }),
      )
      .describe('Each lift in the workout, in the order it was first done'),
    year: z.number().int().describe('Calendar year of the workout in its own time zone'),
    weightUnit: WeightUnitSchema.optional().describe(
      'The unit every weighted set was entered in; left out when they differ or no set had a weight',
    ),
  }).optional(),
  createdAt: z.string().datetime().describe('Creation timestamp in ISO-8601 format'),
  updatedAt: z.string().datetime().describe('Last update timestamp in ISO-8601 format'),
});

const ActivityTrackSchema = z.object({
  type: z.literal('LineString'),
  coordinates: z.array(z.tuple([z.number(), z.number()])),
});

const ActivitySplitSchema = z.object({
  distance: z.number().positive().describe('Split distance in meters'),
  elapsedTime: z.number().positive().describe('Split duration in seconds'),
  startTime: z.number().nonnegative().describe('Start offset from activity start in seconds'),
  endTime: z.number().positive().describe('End offset from activity start in seconds'),
  avgHr: z.number().int().positive().nullable().describe('Average heart rate during the split'),
  elevationChange: z.number().nullable().describe('Net elevation change during the split in meters'),
});

const ActivityRoutePointSchema = z.object({
  time: z.number().nonnegative(),
  coordinate: z.tuple([z.number(), z.number()]),
});

const ActivityAnalysisSchema = z.object({
  splits: z.array(ActivitySplitSchema).describe('Consecutive kilometre splits'),
  profile: z
    .array(
      z.object({
        distance: z.number().nonnegative(),
        time: z.number().nonnegative(),
        altitude: z.number(),
        heartRate: z.number().int().positive().nullable(),
      }),
    )
    .describe('Downsampled elevation profile points'),
  route: z.array(ActivityRoutePointSchema).describe('Downsampled route points aligned to elapsed time'),
});

export const ActivityListResponseSchema = z.object({
  activities: z.array(
    ActivitySchema.extend({
      topBestEfforts: z
        .array(
          z.object({
            type: BestEffortTypeSchema,
            value: z.number().nonnegative().describe('Best-effort value; watts for power efforts'),
            overallRank: z.number().int().min(1),
            yearRank: z.number().int().min(1).max(3),
          }),
        )
        .max(3)
        .nullable(),
      achievementCount: z.number().int().nonnegative().nullable(),
      track: ActivityTrackSchema.nullable().describe('Simplified GPS route as GeoJSON'),
      images: z.array(ActivityImageSchema),
    }),
  ),
  nextCursor: z.string().nullable().describe('Cursor for the next page, or null at the end'),
  total: z.number().int().nonnegative().describe('Total number of activities'),
});

export const BestEffortListResponseSchema = z.object({
  sport: BestEffortSportSchema,
  type: BestEffortTypeSchema,
  valueKind: BestEffortValueKindSchema,
  higherIsBetter: z.boolean(),
  distance: z.number().positive().nullable().describe('Selected distance in meters, when applicable'),
  duration: z.number().positive().nullable().describe('Selected duration in seconds, when applicable'),
  options: z.array(
    z.object({
      type: BestEffortTypeSchema,
      valueKind: BestEffortValueKindSchema,
    }),
  ),
  efforts: z.array(
    z.object({
      activityId: z.string().uuid(),
      activityName: z.string().nullable(),
      sport: ActivityTypeSchema,
      startedAt: z.string().datetime(),
      elapsedTime: z.number().positive(),
      value: z.number().positive(),
      overallRank: z.number().int().positive(),
      year: z.number().int(),
      yearRank: z.number().int().positive(),
    }),
  ),
});

export const BestEffortRecordListResponseSchema = z.object({
  efforts: z
    .array(
      z.object({
        sport: BestEffortSportSchema,
        type: BestEffortTypeSchema,
        valueKind: BestEffortValueKindSchema,
        value: z.number().positive().describe('Seconds, meters or watts, depending on the value kind'),
        activityId: z.string().uuid(),
        startedAt: z.string().datetime(),
      }),
    )
    .describe('The best effort of each type the user has one of, running first'),
});

export const ActivityDetailSchema = ActivitySchema.extend({
  images: z.array(ActivityImageSchema),
  track: ActivityTrackSchema.nullable().describe('GPS route as GeoJSON'),
  analysis: ActivityAnalysisSchema.nullable().describe('Split, profile, and route data for activity analysis'),
  heatmapRoute: z
    .array(ActivityRoutePointSchema)
    .nullable()
    .describe('Route points aligned to elapsed time for a heatmap, when analysis does not already carry them'),
  bestEfforts: z
    .array(
      z.object({
        type: BestEffortTypeSchema,
        value: z.number().nonnegative().describe('Best-effort value; watts for power efforts'),
        distance: z.number().positive().describe('Standard effort distance in meters'),
        elapsedTime: z.number().positive().describe('Effort duration in seconds'),
        startTime: z.number().nonnegative().describe('Start offset from activity start in seconds'),
        endTime: z.number().positive().describe('End offset from activity start in seconds'),
        avgHr: z.number().int().positive().nullable().describe('Average heart rate during the effort'),
        elevationChange: z.number().nullable().describe('Net elevation change during the effort in meters'),
        overallRank: z.number().int().positive().describe('Rank among all matching efforts'),
        year: z.number().int().describe('Local calendar year of the activity'),
        yearRank: z.number().int().positive().describe('Rank among matching efforts in that calendar year'),
      }),
    )
    .nullable(),
  matchedRouteCount: z
    .number()
    .int()
    .nonnegative()
    .nullable()
    .describe('Activities matched to the same GPS route, or null while matching is pending'),
});

export const MatchedRouteListResponseSchema = z.object({
  sourceActivityId: z.string().uuid(),
  activities: z.array(ActivitySchema).nullable(),
});

export const ActivityTagListResponseSchema = z.array(
  z.object({
    tag: ActivityTagSchema,
    label: z.string(),
    sports: z.union([z.literal('all'), z.array(ActivityTypeSchema)]),
  }),
);

export const ActivityUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(200).nullable().optional().describe('Display name for the activity'),
    description: z.string().trim().max(10_000).nullable().optional().describe('Description for the activity'),
    excludeFromRankings: z.boolean().optional().describe('Exclude from rankings'),
    mapType: ActivityMapTypeSchema.nullable().optional().describe("Map type, or null to use the sport's default"),
    tags: z.array(ActivityTagSchema).optional().describe('Replace the activity tags'),
    sport: ActivityTypeSchema.optional(),
    startedAt: z.string().datetime().optional().describe('Updated start time in ISO-8601 format'),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one field is required',
  });

const isTimeZone = (value: string) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

export const ActivityTotalsQuerySchema = z.object({
  timeZone: z
    .string()
    .max(64)
    .refine(isTimeZone, 'Unknown time zone')
    .default('UTC')
    .describe('IANA time zone for activities saved without a UTC offset'),
});

export const ActivityTotalsSchema = z.object({
  months: z
    .array(
      z.object({
        month: z
          .string()
          .regex(/^\d{4}-\d{2}$/)
          .describe('Local calendar month, YYYY-MM'),
        sport: ActivityTypeSchema,
        count: z.number().int().nonnegative(),
        distance: z.number().nonnegative().describe('Distance in meters'),
        movingTime: z.number().int().nonnegative().describe('Moving time in seconds, or elapsed time when unknown'),
        volumeKg: z.number().nonnegative().describe('Strength volume in kilograms'),
      }),
    )
    .describe('Totals per local month and sport, newest month first'),
});

const ProfileEffortSchema = z.object({
  activityId: z.uuid(),
  activityName: z.string().nullable(),
  startedAt: z.string().datetime(),
  value: z.number().describe('Seconds for a time, meters for a distance'),
});

export const ProfileRecordsSchema = z.object({
  run5k: ProfileEffortSchema.nullable().describe('Fastest 5 km'),
  longestRide: ProfileEffortSchema.nullable().describe('Longest ride'),
  lifts: StrengthBestsSchema.describe('The lifts with the highest estimated one-rep max, best first'),
});

export type ActivityIdParamDto = z.output<typeof ActivityIdParamSchema>;
export type ActivityDetailQueryDto = z.output<typeof ActivityDetailQuerySchema>;
export type ActivityListQueryDto = z.output<typeof ActivityListQuerySchema>;
export type ActivityDto = z.output<typeof ActivitySchema>;
export type ActivityDetailDto = z.output<typeof ActivityDetailSchema>;
export type MatchedRouteListResponseDto = z.output<typeof MatchedRouteListResponseSchema>;
export type ActivityListResponseDto = z.output<typeof ActivityListResponseSchema>;
export type ActivityTypeListResponseDto = z.output<typeof ActivityTypeListResponseSchema>;
export type ActivityTagListResponseDto = z.output<typeof ActivityTagListResponseSchema>;
export type BestEffortListParamDto = z.output<typeof BestEffortListParamSchema>;
export type BestEffortListResponseDto = z.output<typeof BestEffortListResponseSchema>;
export type ActivityUpdateDto = z.output<typeof ActivityUpdateSchema>;
export type ActivityTotalsQueryDto = z.output<typeof ActivityTotalsQuerySchema>;
export type ActivityTotalsDto = z.output<typeof ActivityTotalsSchema>;
export type ProfileRecordsDto = z.output<typeof ProfileRecordsSchema>;
