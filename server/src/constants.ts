import { ActivityMapType, ActivityType, AverageMetric, BestEffortGroup } from 'src/enum';
import type { ActivityTagSettings, ActivityTypeSettings, BestEffortType } from 'src/types';

export const JOB_SCHEMA = 'kondis_jobs';

export const IMAGE_SUPPORTED_FORMATS = new Set(['jpeg', 'png', 'webp', 'heif', 'avif']);
export const IMAGE_MIME_TYPES: Record<string, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heif: 'image/heif',
  avif: 'image/avif',
};
export const IMAGE_THUMBNAIL_SIZE = 250;
export const IMAGE_PREVIEW_SIZE = 1440;

export const TRACK_SIMPLIFY_TOLERANCE_DEG = 0.00002;
export const EARTH_RADIUS_M = 6_371_000;
export const FIT_SEMICIRCLES_PER_DEGREE = 2 ** 31 / 180;
export const ROUTE_CANDIDATE_LIMIT = 250;
export const ROUTE_ENDPOINT_TOLERANCE_METERS = 120;
export const ROUTE_MIN_LENGTH_RATIO = 0.88;
export const ROUTE_MAX_LENGTH_RATIO = 1.14;
export const ROUTE_FRECHET_TOLERANCE_METERS = 200;
export const UNRANKED = 2_147_483_647;

export const ACTIVITY_TAG_IDS = [
  'race',
  'long_run',
  'commute',
  'workout',
  'competition',
  'recovery',
  'with_pet',
  'with_kid',
  'for_a_cause',
] as const;

export const ACTIVITY_TAGS: readonly ActivityTagSettings[] = [
  { tag: 'race', label: 'Race', sports: 'all' },
  {
    tag: 'long_run',
    label: 'Long Run',
    sports: ['run', 'trail_run', 'virtual_run'],
  },
  { tag: 'commute', label: 'Commute', sports: 'all' },
  { tag: 'workout', label: 'Workout', sports: 'all' },
  { tag: 'competition', label: 'Competition', sports: 'all' },
  { tag: 'recovery', label: 'Recovery', sports: 'all' },
  { tag: 'with_pet', label: 'With Pet', sports: 'all' },
  { tag: 'with_kid', label: 'With Kid', sports: 'all' },
  { tag: 'for_a_cause', label: 'For a Cause', sports: 'all' },
];

const defineActivityType = (
  type: string,
  settings: Pick<ActivityTypeSettings, 'averageMetric'> & Partial<Omit<ActivityTypeSettings, 'type'>>,
): ActivityTypeSettings => ({
  type: type as ActivityType,
  aliases: [],
  showAveragePower: false,
  bestEffortGroup: BestEffortGroup.None,
  mapType: ActivityMapType.Route,
  ...settings,
});

// All supported activity types with their individual quirks
export const ACTIVITY_TYPES = [
  defineActivityType('alpine_ski', {
    aliases: ['alpine_skiing', 'downhill_skiing'],
    averageMetric: AverageMetric.Speed,
  }),
  defineActivityType('backcountry_ski', { averageMetric: AverageMetric.Speed }),
  defineActivityType('badminton', { averageMetric: AverageMetric.None }),
  defineActivityType('basketball', { averageMetric: AverageMetric.None }),
  defineActivityType('canoeing', {
    aliases: ['canoe'],
    averageMetric: AverageMetric.Speed,
  }),
  defineActivityType('cricket', { averageMetric: AverageMetric.None }),
  defineActivityType('cross_country_ski', {
    aliases: ['cross_country_skiing', 'nordic_ski', 'nordic_skiing'],
    averageMetric: AverageMetric.Speed,
  }),
  defineActivityType('crossfit', { averageMetric: AverageMetric.None }),
  defineActivityType('dance', { averageMetric: AverageMetric.None }),
  defineActivityType('e_bike_ride', {
    aliases: ['e_biking'],
    averageMetric: AverageMetric.Speed,
  }),
  defineActivityType('elliptical', { averageMetric: AverageMetric.None }),
  defineActivityType('e_mountain_bike_ride', {
    aliases: ['e_mountain_biking'],
    averageMetric: AverageMetric.Speed,
  }),
  defineActivityType('golf', {
    averageMetric: AverageMetric.None,
    mapType: ActivityMapType.Heatmap,
  }),
  defineActivityType('gravel_ride', {
    aliases: ['gravel_cycling'],
    averageMetric: AverageMetric.Speed,
    showAveragePower: true,
    bestEffortGroup: BestEffortGroup.Ride,
  }),
  defineActivityType('handcycle', {
    averageMetric: AverageMetric.Speed,
    showAveragePower: true,
  }),
  defineActivityType('high_intensity_interval_training', {
    aliases: ['hiit'],
    averageMetric: AverageMetric.None,
  }),
  defineActivityType('hike', {
    aliases: ['hiking'],
    averageMetric: AverageMetric.Pace,
  }),
  defineActivityType('ice_skate', {
    aliases: ['ice_skating'],
    averageMetric: AverageMetric.None,
  }),
  defineActivityType('inline_skate', { averageMetric: AverageMetric.Speed }),
  defineActivityType('kayaking', {
    aliases: ['kayak'],
    averageMetric: AverageMetric.Speed,
  }),
  defineActivityType('kitesurf', { averageMetric: AverageMetric.Speed }),
  defineActivityType('mountain_bike_ride', {
    aliases: ['mountain_biking'],
    averageMetric: AverageMetric.Speed,
    showAveragePower: true,
    bestEffortGroup: BestEffortGroup.Ride,
  }),
  defineActivityType('padel', { averageMetric: AverageMetric.None }),
  defineActivityType('physical_therapy', { averageMetric: AverageMetric.None }),
  defineActivityType('pickleball', { averageMetric: AverageMetric.None }),
  defineActivityType('pilates', { averageMetric: AverageMetric.None }),
  defineActivityType('racquetball', { averageMetric: AverageMetric.None }),
  defineActivityType('ride', {
    aliases: ['cycling', 'biking', 'bike'],
    averageMetric: AverageMetric.Speed,
    showAveragePower: true,
    bestEffortGroup: BestEffortGroup.Ride,
  }),
  defineActivityType('rock_climbing', {
    aliases: ['rock_climb'],
    averageMetric: AverageMetric.None,
  }),
  defineActivityType('roller_ski', {
    aliases: ['roller_skiing'],
    averageMetric: AverageMetric.Pace,
  }),
  defineActivityType('rowing', {
    aliases: ['row'],
    averageMetric: AverageMetric.Speed,
  }),
  defineActivityType('run', {
    aliases: ['running'],
    averageMetric: AverageMetric.Pace,
    bestEffortGroup: BestEffortGroup.Run,
  }),
  defineActivityType('sail', {
    aliases: ['sailing'],
    averageMetric: AverageMetric.Speed,
    mapType: ActivityMapType.Heatmap,
  }),
  defineActivityType('skateboard', {
    aliases: ['skateboarding'],
    averageMetric: AverageMetric.Speed,
    mapType: ActivityMapType.Heatmap,
  }),
  defineActivityType('snowboard', {
    aliases: ['snowboarding'],
    averageMetric: AverageMetric.Speed,
  }),
  defineActivityType('snowshoe', {
    aliases: ['snowshoeing'],
    averageMetric: AverageMetric.Pace,
  }),
  defineActivityType('soccer', {
    aliases: ['football'],
    averageMetric: AverageMetric.None,
    mapType: ActivityMapType.Heatmap,
  }),
  defineActivityType('squash', { averageMetric: AverageMetric.None }),
  defineActivityType('stair_stepper', { averageMetric: AverageMetric.None }),
  defineActivityType('stand_up_paddling', {
    aliases: ['stand_up_paddleboarding', 'standup_paddling'],
    averageMetric: AverageMetric.Speed,
  }),
  defineActivityType('surfing', {
    aliases: ['surf'],
    averageMetric: AverageMetric.Speed,
    mapType: ActivityMapType.Heatmap,
  }),
  defineActivityType('swim', {
    aliases: ['swimming'],
    averageMetric: AverageMetric.SwimPace,
  }),
  defineActivityType('table_tennis', { averageMetric: AverageMetric.None }),
  defineActivityType('tennis', { averageMetric: AverageMetric.None }),
  defineActivityType('trail_run', {
    aliases: ['trail_running'],
    averageMetric: AverageMetric.Pace,
    bestEffortGroup: BestEffortGroup.Run,
  }),
  defineActivityType('velomobile', {
    averageMetric: AverageMetric.Speed,
    showAveragePower: true,
  }),
  defineActivityType('virtual_ride', {
    aliases: ['virtual_cycling'],
    averageMetric: AverageMetric.Speed,
    showAveragePower: true,
    bestEffortGroup: BestEffortGroup.Ride,
  }),
  defineActivityType('virtual_row', {
    aliases: ['virtual_rowing'],
    averageMetric: AverageMetric.Speed,
  }),
  defineActivityType('virtual_run', {
    aliases: ['virtual_running'],
    averageMetric: AverageMetric.Pace,
    bestEffortGroup: BestEffortGroup.Run,
  }),
  defineActivityType('volleyball', { averageMetric: AverageMetric.None }),
  defineActivityType('walk', {
    aliases: ['walking'],
    averageMetric: AverageMetric.Pace,
  }),
  defineActivityType('weight_training', {
    aliases: ['weight_lifting', 'weightlifting'],
    averageMetric: AverageMetric.None,
  }),
  defineActivityType('wheelchair', { averageMetric: AverageMetric.Pace }),
  defineActivityType('windsurf', {
    aliases: ['windsurfing'],
    averageMetric: AverageMetric.Speed,
  }),
  defineActivityType('workout', { averageMetric: AverageMetric.None }),
  defineActivityType('yoga', { averageMetric: AverageMetric.None }),
  defineActivityType('other', { averageMetric: AverageMetric.Speed }),
] as const satisfies readonly ActivityTypeSettings[];

export const RUNNING_BEST_EFFORTS = [
  { type: '400m', distance: 400, valueKind: 'duration' },
  { type: '1k', distance: 1000, valueKind: 'duration' },
  { type: 'half_mile', distance: 804.672, valueKind: 'duration' },
  { type: '1_mile', distance: 1609.344, valueKind: 'duration' },
  { type: '2_miles', distance: 3218.688, valueKind: 'duration' },
  { type: '5k', distance: 5000, valueKind: 'duration' },
  { type: '10k', distance: 10_000, valueKind: 'duration' },
  { type: '15k', distance: 15_000, valueKind: 'duration' },
  { type: '10_miles', distance: 16_093.44, valueKind: 'duration' },
  { type: '20k', distance: 20_000, valueKind: 'duration' },
  { type: 'half_marathon', distance: 21_097.5, valueKind: 'duration' },
  { type: '30k', distance: 30_000, valueKind: 'duration' },
  { type: 'marathon', distance: 42_195, valueKind: 'duration' },
  { type: '50k', distance: 50_000, valueKind: 'duration' },
] as const;

export const CYCLING_BEST_EFFORTS = [
  { type: 'longest_ride', valueKind: 'distance' },
  { type: 'biggest_climb', valueKind: 'elevation' },
  { type: 'elevation_gain', valueKind: 'elevation' },
  { type: '5_miles', distance: 8046.72, valueKind: 'duration' },
  { type: '10k', distance: 10_000, valueKind: 'duration' },
  { type: '10_miles', distance: 16_093.44, valueKind: 'duration' },
  { type: '20k', distance: 20_000, valueKind: 'duration' },
  { type: '30k', distance: 30_000, valueKind: 'duration' },
  { type: '40k', distance: 40_000, valueKind: 'duration' },
  { type: '50k', distance: 50_000, valueKind: 'duration' },
  { type: '80k', distance: 80_000, valueKind: 'duration' },
  { type: '50_miles', distance: 80_467.2, valueKind: 'duration' },
  { type: '90k', distance: 90_000, valueKind: 'duration' },
  { type: '100k', distance: 100_000, valueKind: 'duration' },
  { type: '100_miles', distance: 160_934.4, valueKind: 'duration' },
  { type: '180k', distance: 180_000, valueKind: 'duration' },
  { type: 'power_5s', duration: 5, valueKind: 'power' },
  { type: 'power_15s', duration: 15, valueKind: 'power' },
  { type: 'power_30s', duration: 30, valueKind: 'power' },
  { type: 'power_1m', duration: 60, valueKind: 'power' },
  { type: 'power_2m', duration: 120, valueKind: 'power' },
  { type: 'power_3m', duration: 180, valueKind: 'power' },
  { type: 'power_5m', duration: 300, valueKind: 'power' },
  { type: 'power_8m', duration: 480, valueKind: 'power' },
  { type: 'power_10m', duration: 600, valueKind: 'power' },
  { type: 'power_15m', duration: 900, valueKind: 'power' },
  { type: 'power_20m', duration: 1200, valueKind: 'power' },
  { type: 'power_30m', duration: 1800, valueKind: 'power' },
  { type: 'power_45m', duration: 2700, valueKind: 'power' },
  { type: 'power_1h', duration: 3600, valueKind: 'power' },
  { type: 'power_2h', duration: 7200, valueKind: 'power' },
] as const;

export const BEST_EFFORT_TYPES = [
  ...new Set([...RUNNING_BEST_EFFORTS.map(({ type }) => type), ...CYCLING_BEST_EFFORTS.map(({ type }) => type)]),
] as [BestEffortType, ...BestEffortType[]];
