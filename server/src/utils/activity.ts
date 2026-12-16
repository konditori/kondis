import { ACTIVITY_TYPES } from 'src/constants';
import { ActivityType } from 'src/enum';
import type { ActivityTypeSettings } from 'src/types';

const ACTIVITY_TYPE_BY_ID = new Map<ActivityType, ActivityTypeSettings>(
  ACTIVITY_TYPES.map((settings) => [settings.type, settings]),
);
const ACTIVITY_TYPE_BY_NAME = new Map<string, ActivityType>(
  ACTIVITY_TYPES.flatMap(({ type, aliases }) =>
    [type, ...aliases].map((name) => [name, type] as [string, ActivityType]),
  ),
);

export const getActivityTypeSettings = (type: ActivityType): ActivityTypeSettings => {
  const settings = ACTIVITY_TYPE_BY_ID.get(type);
  if (!settings) {
    throw new Error(`Missing settings for activity type ${type}`);
  }
  return settings;
};

/**
Sports done in a virtual world, such as Zwift. Their coordinates place the rider in a game world, so they
never go on a real map or into anything that compares places.
*/
export const VIRTUAL_ACTIVITY_TYPES: readonly ActivityType[] = ACTIVITY_TYPES.filter(({ virtual }) => virtual).map(
  ({ type }) => type,
);

export const isVirtualActivity = (type: ActivityType): boolean => getActivityTypeSettings(type).virtual;

const normalizeActivityType = (value: string | null | undefined): string =>
  (value ?? '')
    .trim()
    .replaceAll(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replaceAll(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '_')
    .replaceAll(/^_+|_+$/g, '');

// Zwift records only rides and runs in its own worlds, so its files are virtual whatever sub-sport they carry.
const VIRTUAL_WORLD_MANUFACTURERS = new Set(['zwift']);

/**
Maps a sport name, and for FIT files its sub-sport and manufacturer, to an activity type.

Only FIT's virtual_activity sub-sport, or a file from a virtual-world app, makes an activity virtual.
indoor_cycling, treadmill and indoor_rowing stay ride, run and rowing: they say where the equipment
stood, not that the activity happened in a game world, and any coordinates they carry are real.
*/
export const toActivityType = (
  sport?: string | null,
  subSport?: string | null,
  manufacturer?: string | null,
): ActivityType => {
  const normalizedSport = normalizeActivityType(sport);
  const normalizedSubSport = normalizeActivityType(subSport);

  if (
    normalizedSubSport === 'virtual_activity' ||
    VIRTUAL_WORLD_MANUFACTURERS.has(normalizeActivityType(manufacturer))
  ) {
    if (['cycling', 'ride', 'biking', 'bike'].includes(normalizedSport)) {
      return ActivityType.VirtualRide;
    }
    if (['running', 'run'].includes(normalizedSport)) {
      return ActivityType.VirtualRun;
    }
    if (['rowing', 'row'].includes(normalizedSport)) {
      return ActivityType.VirtualRow;
    }
  }

  if (
    normalizedSport === 'trail_run' ||
    normalizedSport === 'trail_running' ||
    (['run', 'running'].includes(normalizedSport) && normalizedSubSport.includes('trail'))
  ) {
    return ActivityType.TrailRun;
  }

  return ACTIVITY_TYPE_BY_NAME.get(normalizedSport) ?? ActivityType.Other;
};
