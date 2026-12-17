import { BlobWriter, TextReader, Uint8ArrayReader, ZipWriter } from '@zip.js/zip.js';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import { TakeoutSource } from 'src/enum';
import { parseStrengthTakeout } from 'src/strength/kondis-import';
import { readStrengthTakeout } from 'src/takeout/kondis-archive';
import { KONDIS_TAKEOUT_AT_STRAVA, NOT_A_KONDIS_TAKEOUT, scanArchive } from 'src/takeout/scan';
import { openArchive } from 'src/takeout/strava-archive';

type Contents = Record<string, string | Uint8Array>;

const zipOf = async (files: Contents) => {
  const writer = new ZipWriter(new BlobWriter('application/zip'), { useWebWorkers: false });
  for (const [name, contents] of Object.entries(files)) {
    await writer.add(name, typeof contents === 'string' ? new TextReader(contents) : new Uint8ArrayReader(contents));
  }
  const blob = await writer.close();
  return openArchive(new Uint8ArrayReader(new Uint8Array(await blob.arrayBuffer())));
};

const scan = async (files: Contents, source = TakeoutSource.Kondis) => {
  const zip = await zipOf(files);
  try {
    const scanned = await scanArchive(zip, source);
    return { scanned, strength: scanned.strength ? await readStrengthTakeout(scanned.strength) : undefined };
  } finally {
    await zip.close();
  }
};

const RUN = 'kondis-takeout/activities/2026/2026-06-01_0700_run_aaaaaaaa';
const SWIM = 'kondis-takeout/activities/2026/2026-06-02_1200_swim_bbbbbbbb';
const LIFT = 'kondis-takeout/activities/2026/2026-06-03_1800_legs_cccccccc';

const activity = (values: Record<string, unknown>) =>
  JSON.stringify({ name: null, description: null, tags: [], photos: [], original_file: null, ...values });

describe('Kondis takeouts', () => {
  it('reads activity folders, manual activities, the profile and the strength files', async () => {
    const { scanned, strength } = await scan({
      'kondis-takeout/manifest.json': '{"format":"kondis-takeout"}',
      'kondis-takeout/profile.json': JSON.stringify({ first_name: 'Ada', last_name: 'Runner', avatar: 'avatar.webp' }),
      'kondis-takeout/avatar.webp': 'webp bytes',
      // The takeout's own index looks like Strava's manifest, and must not be read as one.
      'kondis-takeout/activities.csv': 'id,name\n',
      [`${RUN}/activity.json`]: activity({
        id: 'run-id',
        sport: 'trail_run',
        name: 'Hills',
        tags: ['commute', 'not-a-tag'],
        original_file: { path: 'original.fit.gz', name: 'Garmin export.fit.gz' },
        photos: [
          { path: 'photos/01-top.jpg', caption: 'Top' },
          { path: 'photos/02-gone.jpg', caption: null },
        ],
      }),
      [`${RUN}/original.fit.gz`]: gzipSync(Buffer.from('fit bytes')),
      [`${RUN}/photos/01-top.jpg`]: 'jpeg bytes',
      [`${SWIM}/activity.json`]: activity({
        id: 'swim-id',
        sport: 'swim',
        name: 'Lake',
        started_at: '2026-06-02T12:00:00.000Z',
        metrics: { elapsed_time_s: 1800.4, moving_time_s: 1700, distance_m: 1500, avg_hr_bpm: null },
      }),
      [`${LIFT}/activity.json`]: activity({ id: 'lift-id', sport: 'weight_training', strength_workout_id: 'w1' }),
      'kondis-takeout/activities/2026/2026-06-04_0000_broken_dddddddd/activity.json': '{"name": "no id"}',
      'kondis-takeout/strength/workouts.jsonl': '{"id":"w1"}\n',
      'kondis-takeout/strength/exercises.json': '[]',
    });

    expect(scanned.items).toEqual([
      {
        kind: 'activity',
        itemKey: `activity:${RUN}/original.fit.gz`,
        entryName: `${RUN}/original.fit.gz`,
        gzip: true,
        originalName: 'Garmin export.fit',
        name: 'Hills',
        description: null,
        sport: 'trail_run',
        tags: ['commute'],
        photos: [{ entryName: `${RUN}/photos/01-top.jpg`, caption: 'Top', sortOrder: 0 }],
      },
      expect.objectContaining({
        kind: 'manual',
        itemKey: 'manual:kondis:swim-id',
        sourceId: 'kondis:swim-id',
        sport: 'swim',
        startedAt: '2026-06-02T12:00:00.000Z',
        elapsedTime: 1800,
        movingTime: 1700,
        distance: 1500,
        avgHr: null,
      }),
    ]);
    // The broken folder and the photo missing from the archive.
    expect(scanned.extractionErrors).toBe(2);
    expect(scanned.profile).toMatchObject({ firstName: 'Ada', lastName: 'Runner' });
    expect(scanned.profile.avatar?.filename).toBe('kondis-takeout/avatar.webp');
    expect(strength).toEqual({ workouts: '{"id":"w1"}\n', exercises: [], routines: null, preferences: null });
  });

  it('imports a later part of a split takeout on its own', async () => {
    const { scanned, strength } = await scan({
      [`${SWIM}/activity.json`]: activity({
        id: 'swim-id',
        sport: 'swim',
        started_at: '2026-06-02T12:00:00.000Z',
        metrics: { elapsed_time_s: 60 },
      }),
    });
    expect(scanned.items).toEqual([expect.objectContaining({ kind: 'manual', sourceId: 'kondis:swim-id' })]);
    expect(scanned.profile).toEqual({});
    expect(strength).toEqual({ workouts: null, exercises: null, routines: null, preferences: null });
  });

  it('reads a Strava takeout sent as one', async () => {
    const { scanned } = await scan({ 'export/activities.csv': 'Activity ID,Filename\n' }, TakeoutSource.Strava);
    expect(scanned.items).toEqual([]);
    expect(scanned.strength).toBeUndefined();
  });

  it('refuses a Strava takeout sent as a Kondis takeout', async () => {
    await expect(scan({ 'export/activities.csv': 'Activity ID,Filename\n' })).rejects.toThrow(NOT_A_KONDIS_TAKEOUT);
  });

  it('refuses a Kondis takeout sent as a Strava takeout', async () => {
    await expect(
      scan({ 'kondis-takeout/manifest.json': '{"format":"kondis-takeout"}' }, TakeoutSource.Strava),
    ).rejects.toThrow(KONDIS_TAKEOUT_AT_STRAVA);
  });
});

describe(parseStrengthTakeout.name, () => {
  const workout = {
    id: 'w1',
    name: 'Legs',
    status: 'finished',
    started_at: '2026-06-03T18:00:00.000Z',
    ended_at: '2026-06-03T19:00:00.000Z',
    exercises: [
      {
        position: 1,
        exercise_id: 'e1',
        exercise_name: 'Squat',
        sets: [{ position: 1, kind: 'working', weight_kg: 100, reps: 5, completed_at: '2026-06-03T18:10:00.000Z' }],
      },
    ],
  };

  it('skips rows it cannot read and keeps the settings it can', () => {
    const parsed = parseStrengthTakeout({
      workouts: [JSON.stringify(workout), 'not json', JSON.stringify({ ...workout, started_at: 'yesterday' }), ''].join(
        '\n',
      ),
      exercises: [{ id: 'e1', custom: true, name: 'Squat', equipment: 'barbell', measure: 'nope', category: 'legs' }],
      routines: 'not a list',
      preferences: {
        general: { default_rest_s: 150, gyms: [], e1rm_formula: 'unknown', rest_timer: true },
        exercises: [{ exercise_id: 'e1', sticky_note: 'Brace' }],
      },
    });

    expect(parsed.workouts).toHaveLength(1);
    expect(parsed.workouts[0]).toMatchObject({ name: 'Legs', paused_s: 0, location: null });
    expect(parsed.workouts[0]!.exercises[0]!.sets[0]).toMatchObject({ entered_unit: 'kg', failed: false, rpe: null });
    expect(parsed.exercises).toEqual([]);
    expect(parsed.routines).toEqual([]);
    // An empty gym list means the defaults, and an unknown formula is left out.
    expect(parsed.general).toEqual({ defaultRestSeconds: 150, restTimer: true });
    expect(parsed.exercisePreferences).toEqual([expect.objectContaining({ exercise_id: 'e1', sticky_note: 'Brace' })]);
    expect(parsed.invalid).toBe(3);
  });
});
