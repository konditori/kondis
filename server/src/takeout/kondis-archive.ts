import type { FileEntry } from '@zip.js/zip.js';
import { z } from 'zod';

import { ACTIVITY_FILE_EXTENSIONS, IMAGE_FILE_EXTENSIONS, VIDEO_FILE_EXTENSIONS } from 'src/config/upload-formats';
import { ActivityTagSchema } from 'src/dtos/activity.dto';
import type { StagedStrengthTakeout } from 'src/strength/kondis-import';
import {
  type ScannedTakeout,
  type TakeoutActivityItem,
  type TakeoutItem,
  type TakeoutLimits,
  type TakeoutManualItem,
  type TakeoutPhotoItem,
  type TakeoutProfile,
  TAKEOUT_LIMITS,
  activityType,
  extension,
  isSafePath,
  readEntry,
} from 'src/takeout/strava-archive';

/**
Reading a takeout Kondis wrote (see src/export/user-takeout.ts) back in. Every part of a split takeout is a
standalone zip under the same root folder, so each part imports on its own: the activity folders it holds, and the
profile and strength training when it is the part that has them.
*/
export const KONDIS_TAKEOUT_ROOT = 'kondis-takeout/';

const ACTIVITY_JSON = /^kondis-takeout\/activities\/\d{4}\/[^/]+\/activity\.json$/;

// The strength files a takeout part may hold, by name under strength/.
export type KondisStrengthEntries = Partial<Record<'workouts' | 'exercises' | 'routines' | 'preferences', FileEntry>>;

const nullableNumber = z.number().finite().nullable().optional().catch(null);

// What the import uses of activity.json. Everything is optional: a folder whose file is unusable is counted as an
// extraction error rather than failing the takeout.
const ActivityJsonSchema = z.object({
  id: z.string().min(1).max(100),
  sport: z.string().max(100).nullable().optional(),
  name: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  tags: z.array(z.unknown()).max(100).optional(),
  started_at: z.string().nullable().optional(),
  strength_workout_id: z.string().nullable().optional(),
  metrics: z
    .object({
      elapsed_time_s: nullableNumber,
      moving_time_s: nullableNumber,
      distance_m: nullableNumber,
      elevation_gain_m: nullableNumber,
      elevation_loss_m: nullableNumber,
      avg_speed_mps: nullableNumber,
      max_speed_mps: nullableNumber,
      avg_hr_bpm: nullableNumber,
      max_hr_bpm: nullableNumber,
      calories_kcal: nullableNumber,
    })
    .partial()
    .nullable()
    .optional(),
  original_file: z
    .object({ path: z.string().nullable().optional(), name: z.string().nullable().optional() })
    .nullable()
    .optional(),
  photos: z
    .array(
      z.object({
        path: z.string(),
        caption: z.string().nullable().optional(),
        kind: z.enum(['image', 'video']).optional(),
      }),
    )
    .max(1000)
    .optional(),
});
type ActivityJson = z.output<typeof ActivityJsonSchema>;

const ProfileJsonSchema = z.object({
  first_name: z.string().nullable().optional(),
  last_name: z.string().nullable().optional(),
  avatar: z.string().nullable().optional(),
});

export const isKondisTakeout = (files: readonly FileEntry[]): boolean =>
  files.some(
    (entry) =>
      entry.filename === `${KONDIS_TAKEOUT_ROOT}manifest.json` ||
      entry.filename === `${KONDIS_TAKEOUT_ROOT}profile.json` ||
      ACTIVITY_JSON.test(entry.filename),
  );

export async function scanKondisTakeout(
  files: readonly FileEntry[],
  entries: Map<string, FileEntry>,
  limits: TakeoutLimits,
): Promise<ScannedTakeout & { strength: KondisStrengthEntries }> {
  const items: TakeoutItem[] = [];
  let extractionErrors = 0;
  const folders = files.filter((entry) => ACTIVITY_JSON.test(entry.filename));
  if (folders.length > limits.manifestRows) {
    throw new Error('The takeout contains too many activities');
  }
  for (const entry of folders) {
    const folder = entry.filename.slice(0, -'/activity.json'.length);
    const parsed = ActivityJsonSchema.safeParse(await readJson(entry, limits));
    if (!parsed.success) {
      extractionErrors += 1;
      continue;
    }
    const activity = parsed.data;
    // The strength import rebuilds a workout's activity from strength/workouts.jsonl.
    if (activity.strength_workout_id) {
      continue;
    }
    const item = toItem(activity, folder, entries);
    if (item) {
      items.push(item.item);
      extractionErrors += item.errors;
    } else {
      extractionErrors += 1;
    }
  }
  const strength: KondisStrengthEntries = {};
  for (const [key, name] of [
    ['workouts', 'workouts.jsonl'],
    ['exercises', 'exercises.json'],
    ['routines', 'routines.json'],
    ['preferences', 'preferences.json'],
  ] as const) {
    const found = entries.get(`${KONDIS_TAKEOUT_ROOT}strength/${name}`);
    if (found) {
      strength[key] = found;
    }
  }
  return {
    items,
    extractionErrors,
    skippedVideos: 0,
    entries,
    profile: await readProfile(entries, limits),
    strength,
  };
}

function toItem(
  activity: ActivityJson,
  folder: string,
  entries: ReadonlyMap<string, FileEntry>,
): { item: TakeoutItem; errors: number } | undefined {
  const name = clip(activity.name ?? '', 200) || null;
  const description = clip(activity.description ?? '', 10_000) || null;
  const sport = activity.sport ? activityType(activity.sport) : undefined;
  const tags = (activity.tags ?? []).flatMap((tag) => {
    const parsed = ActivityTagSchema.safeParse(tag);
    return parsed.success ? [parsed.data] : [];
  });
  const uniqueTags = [...new Set(tags)].slice(0, 20);

  let errors = 0;
  const photos: TakeoutPhotoItem[] = [];
  for (const photo of activity.photos ?? []) {
    const entryName = `${folder}/${photo.path}`;
    const video = photo.kind === 'video' && VIDEO_FILE_EXTENSIONS.has(extension(photo.path));
    if (!video && !IMAGE_FILE_EXTENSIONS.has(extension(photo.path))) {
      continue;
    }
    if (!isSafePath(photo.path) || !entries.has(entryName) || photos.length >= 100) {
      errors += 1;
      continue;
    }
    photos.push({
      entryName,
      caption: clip(photo.caption ?? '', 10_000),
      sortOrder: photos.length,
      ...(video && { kind: 'video' as const }),
    });
  }

  const path = activity.original_file?.path;
  if (path) {
    const entryName = `${folder}/${path}`;
    if (!isSafePath(path) || !entries.has(entryName)) {
      return undefined;
    }
    const gzip = path.toLowerCase().endsWith('.gz');
    const fromPath = path.replace(/\.gz$/i, '');
    const fromName = (activity.original_file?.name ?? '').split('/').at(-1)!.replace(/\.gz$/i, '');
    // The name the file was uploaded under, when its extension still says what the bytes are.
    const originalName = clip(fromName && extension(fromName) === extension(fromPath) ? fromName : fromPath, 512);
    if (!ACTIVITY_FILE_EXTENSIONS.has(extension(originalName))) {
      return undefined;
    }
    const item: TakeoutActivityItem = {
      photos,
      itemKey: `activity:${entryName}`,
      kind: 'activity',
      originalName,
      name,
      description,
      sport: sport as TakeoutActivityItem['sport'],
      tags: uniqueTags as TakeoutActivityItem['tags'],
      entryName,
      gzip,
    };
    return { item, errors };
  }

  // No original file: a manual activity, made again from its metrics.
  const startedAt = new Date(activity.started_at ?? '');
  const metrics = activity.metrics ?? {};
  const elapsedTime = metrics.elapsed_time_s;
  if (Number.isNaN(startedAt.valueOf()) || elapsedTime === null || elapsedTime === undefined || elapsedTime < 0) {
    return undefined;
  }
  const movingTime = metrics.moving_time_s ?? null;
  const sourceId = `kondis:${clip(activity.id, 100)}`;
  const item: TakeoutManualItem = {
    photos,
    itemKey: `manual:${sourceId}`,
    kind: 'manual',
    sourceId,
    name,
    description,
    sport: (sport ?? 'other') as TakeoutManualItem['sport'],
    tags: uniqueTags as TakeoutManualItem['tags'],
    startedAt: startedAt.toISOString(),
    elapsedTime: Math.round(elapsedTime),
    movingTime: movingTime === null || movingTime < 0 ? null : Math.round(movingTime),
    distance: metrics.distance_m ?? null,
    elevationGain: metrics.elevation_gain_m ?? null,
    elevationLoss: metrics.elevation_loss_m ?? null,
    avgSpeed: metrics.avg_speed_mps ?? null,
    maxSpeed: metrics.max_speed_mps ?? null,
    avgHr: metrics.avg_hr_bpm ?? null,
    maxHr: metrics.max_hr_bpm ?? null,
    calories: metrics.calories_kcal ?? null,
  };
  return { item, errors };
}

async function readProfile(entries: Map<string, FileEntry>, limits: TakeoutLimits): Promise<TakeoutProfile> {
  const entry = entries.get(`${KONDIS_TAKEOUT_ROOT}profile.json`);
  if (!entry) {
    return {};
  }
  const parsed = ProfileJsonSchema.safeParse(await readJson(entry, limits));
  if (!parsed.success) {
    return {};
  }
  const profile: TakeoutProfile = {};
  const firstName = parsed.data.first_name?.trim();
  const lastName = parsed.data.last_name?.trim();
  if (firstName && lastName) {
    profile.firstName = firstName;
    profile.lastName = lastName;
  }
  const avatar = parsed.data.avatar;
  if (avatar && isSafePath(avatar) && IMAGE_FILE_EXTENSIONS.has(extension(avatar))) {
    profile.avatar = entries.get(`${KONDIS_TAKEOUT_ROOT}${avatar}`);
  }
  return profile;
}

/**
The strength files of a takeout part, read for the strength import job: workouts.jsonl as text, the rest parsed.
*/
export async function readStrengthTakeout(
  strength: KondisStrengthEntries,
  limits: TakeoutLimits = TAKEOUT_LIMITS,
): Promise<StagedStrengthTakeout> {
  const { workouts, exercises, routines, preferences } = strength;
  return {
    // Years of workouts with every set outgrow a manifest, so they get an activity file's room.
    workouts: workouts ? new TextDecoder().decode(await readEntry(workouts, limits.activityBytes, limits)) : null,
    exercises: exercises ? await readJson(exercises, limits) : null,
    routines: routines ? await readJson(routines, limits) : null,
    preferences: preferences ? await readJson(preferences, limits) : null,
  };
}

export async function readJson(entry: FileEntry, limits: TakeoutLimits): Promise<unknown> {
  const bytes = await readEntry(entry, limits.manifestBytes, limits);
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    return undefined;
  }
}

const clip = (value: string, length: number): string => (value.length > length ? value.slice(0, length) : value);
