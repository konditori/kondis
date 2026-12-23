import type { ExportPartSequence } from 'src/export/archive';
import {
  activityFolder,
  csvEntry,
  isoOrNull,
  jsonEntry,
  jsonlEntry,
  localTime,
  sampleTimestamps,
  slug,
  textEntry,
  toCsv,
  toDate,
  toGpx,
  type GpxStreams,
} from 'src/export/format';
import { userTakeoutReadme } from 'src/export/readme';
import type { ExportCursor, ExportEntry, ExportProgress } from 'src/export/types';
import type { ExportRepository } from 'src/repositories/export.repository';

// Activities read per query. Each becomes one group, so a page never has to fit in one part.
const ACTIVITY_PAGE = 20;

export type ExportFileSource = {
  // A stored file's bytes, or undefined when storage no longer holds it.
  read: (path: string) => Promise<Uint8Array | undefined>;
  // The same as a stream, for files too large to hold in memory.
  stream?: (path: string) => Promise<ReadableStream<Uint8Array> | undefined>;
};

// Files larger than this are streamed into an export rather than read whole.
export const STREAMED_EXPORT_FILE_BYTES = 32 * 1024 * 1024;

// How an export reads a stored file of `size` bytes.
export const exportFileData =
  (files: ExportFileSource, path: string, size: number) =>
  (): Promise<Uint8Array | ReadableStream<Uint8Array> | undefined> =>
    files.stream && size > STREAMED_EXPORT_FILE_BYTES ? files.stream(path) : files.read(path);

type Repository = Pick<
  ExportRepository,
  | 'getUser'
  | 'getMcpPreference'
  | 'listActivitySummaries'
  | 'listActivityPage'
  | 'listLaps'
  | 'listStreams'
  | 'listBestEfforts'
  | 'listPhotos'
  | 'listCommentsOn'
  | 'listLikesOn'
  | 'listCommentsBy'
  | 'listLikesBy'
  | 'listConnections'
  | 'listWorkouts'
  | 'listBlocks'
  | 'listSets'
  | 'listRecords'
  | 'listRoutines'
  | 'listExercises'
  | 'getStrengthPreference'
  | 'listExercisePreferences'
>;

type ActivitySummary = Awaited<ReturnType<ExportRepository['listActivitySummaries']>>[number];

const name = (person: { first_name: string; last_name: string }): string =>
  `${person.first_name} ${person.last_name}`.trim();

// `.fit`, `.gpx.gz`: everything from the first dot of the stored file's name.
const storedExtension = (path: string): string => {
  const file = path.slice(path.lastIndexOf('/') + 1);
  const dot = file.indexOf('.');
  return dot === -1 ? '' : file.slice(dot).toLowerCase();
};

const PHOTO_EXTENSIONS: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'image/avif': '.avif',
  'image/gif': '.gif',
};

const metrics = (activity: ActivitySummary) => ({
  elapsed_time_s: activity.elapsed_time ?? null,
  moving_time_s: activity.moving_time ?? null,
  distance_m: activity.distance ?? null,
  elevation_gain_m: activity.elevation_gain ?? null,
  elevation_loss_m: activity.elevation_loss ?? null,
  avg_speed_mps: activity.avg_speed ?? null,
  max_speed_mps: activity.max_speed ?? null,
  avg_hr_bpm: activity.avg_hr ?? null,
  max_hr_bpm: activity.max_hr ?? null,
  avg_cadence_rpm: activity.avg_cadence ?? null,
  max_cadence_rpm: activity.max_cadence ?? null,
  avg_power_w: activity.avg_power ?? null,
  max_power_w: activity.max_power ?? null,
  normalized_power_w: activity.normalized_power ?? null,
  calories_kcal: activity.calories ?? null,
});

const originalPath = (activity: ActivitySummary): string | null =>
  activity.upload_storage_path ? `original${storedExtension(activity.upload_storage_path)}` : null;

// The fields activities.jsonl and activity.json share.
const activityCore = (activity: ActivitySummary) => ({
  id: activity.id,
  folder: activityFolder(activity),
  sport: activity.sport,
  name: activity.name,
  description: activity.description,
  tags: activity.tags,
  started_at: isoOrNull(activity.started_at),
  local_start: localTime(activity.started_at, activity.timezone_offset_minutes),
  timezone_offset_minutes: activity.timezone_offset_minutes,
  location:
    activity.latitude === null || activity.longitude === null
      ? null
      : { latitude: activity.latitude, longitude: activity.longitude },
  map_type: activity.map_type,
  exclude_from_rankings: activity.exclude_from_rankings,
  // A strength workout's activity: its sets are in strength/workouts.jsonl under this id.
  strength_workout_id: activity.strength_workout_id,
  metrics: metrics(activity),
  original_file: activity.upload_storage_path
    ? {
        path: originalPath(activity),
        name: activity.upload_original_name,
        sha256: activity.upload_checksum,
        source: activity.upload_source,
      }
    : null,
  created_at: isoOrNull(activity.created_at),
  updated_at: isoOrNull(activity.updated_at),
});

const STREAM_COLUMNS = [
  'time',
  'latitude',
  'longitude',
  'altitude',
  'distance',
  'speed',
  'heartrate',
  'cadence',
  'power',
  'temperature',
] as const;

// streams.csv headers carry their units, so a reader needs no other document to use them.
const STREAM_HEADERS: Record<(typeof STREAM_COLUMNS)[number], string> = {
  time: 'time_s',
  latitude: 'latitude',
  longitude: 'longitude',
  altitude: 'altitude_m',
  distance: 'distance_m',
  speed: 'speed_mps',
  heartrate: 'heartrate_bpm',
  cadence: 'cadence_rpm',
  power: 'power_w',
  temperature: 'temperature_c',
};

const streamsCsv = (timestamps: (string | undefined)[], streams: Map<string, number[]>): string | undefined => {
  const columns = STREAM_COLUMNS.filter((column) => streams.get(column)?.length);
  if (columns.length === 0) {
    return undefined;
  }
  const values = columns.map((column) => streams.get(column)!);
  const length = Math.max(...values.map((column) => column.length));
  let text = toCsv(['timestamp', ...columns.map((column) => STREAM_HEADERS[column])], []);
  // Numbers and timestamps never need quoting, and a long activity has tens of thousands of rows.
  for (let index = 0; index < length; index += 1) {
    text += timestamps[index] ?? '';
    for (const column of values) {
      text += `,${column[index] ?? ''}`;
    }
    text += '\r\n';
  }
  return text;
};

/**
One person's takeout: their profile, strength training and social connections first, then one folder per activity.
Each pass writes one part and returns the cursor of where the next should start.
*/
export class UserTakeoutWriter {
  constructor(
    private readonly repository: Repository,
    private readonly files: ExportFileSource,
    private readonly userId: string,
    // Activities created after the export was requested are left out, so the summary files and folders agree.
    private readonly createdBefore: Date,
    private readonly progress: ExportProgress,
  ) {}

  async pass(cursor: ExportCursor, parts: ExportPartSequence): Promise<ExportCursor> {
    let position = cursor;
    if (position.section === 'meta') {
      if (!(await parts.add(await this.metaEntries()))) {
        return position;
      }
      position = { section: 'activities' };
      parts.checkpoint(position);
    }
    while (position.section === 'activities') {
      const page = await this.repository.listActivityPage(
        this.userId,
        this.createdBefore,
        position.after,
        ACTIVITY_PAGE,
      );
      if (page.length === 0) {
        position = { section: 'done' };
        parts.checkpoint(position);
        break;
      }
      const details = await this.loadDetails(page.map((activity) => activity.id));
      for (const activity of page) {
        if (!(await parts.add(this.activityEntries(activity, details)))) {
          return position;
        }
        this.progress.activities = (this.progress.activities ?? 0) + 1;
        this.progress.photos = (this.progress.photos ?? 0) + (details.photos.get(activity.id)?.length ?? 0);
        position = {
          section: 'activities',
          after: { startedAt: toDate(activity.started_at).toISOString(), id: activity.id },
        };
        parts.checkpoint(position);
      }
    }
    return position;
  }

  private async metaEntries(): Promise<ExportEntry[]> {
    const userId = this.userId;
    const repository = this.repository;
    const [user, assistant, activities, connections, commentsBy, likesBy] = await Promise.all([
      repository.getUser(userId),
      repository.getMcpPreference(userId),
      repository.listActivitySummaries(userId, this.createdBefore),
      repository.listConnections(userId),
      repository.listCommentsBy(userId),
      repository.listLikesBy(userId),
    ]);
    if (!user) {
      throw new Error('The account no longer exists');
    }
    const entries: ExportEntry[] = [
      textEntry('README.md', userTakeoutReadme()),
      jsonEntry('profile.json', {
        id: user.id,
        email: user.email,
        first_name: user.first_name,
        last_name: user.last_name,
        role: user.role,
        unit_system: user.unit_system,
        assistant: assistant ? { timezone: assistant.timezone, units: assistant.units } : null,
        avatar: user.avatar_path ? 'avatar.webp' : null,
        created_at: isoOrNull(user.created_at),
        updated_at: isoOrNull(user.updated_at),
      }),
    ];
    if (user.avatar_path) {
      const avatarPath = user.avatar_path;
      entries.push({ path: 'avatar.webp', size: 0, compress: false, data: () => this.files.read(avatarPath) });
    }

    entries.push(
      jsonlEntry(
        'activities.jsonl',
        activities.map((activity) => activityCore(activity)),
      ),
      csvEntry(
        'activities.csv',
        [
          'id',
          'started_at',
          'local_start',
          'sport',
          'name',
          'elapsed_time_s',
          'moving_time_s',
          'distance_m',
          'elevation_gain_m',
          'avg_speed_mps',
          'avg_hr_bpm',
          'max_hr_bpm',
          'avg_power_w',
          'calories_kcal',
          'tags',
          'folder',
        ],
        activities.map((activity) => [
          activity.id,
          isoOrNull(activity.started_at),
          localTime(activity.started_at, activity.timezone_offset_minutes),
          activity.sport,
          activity.name,
          activity.elapsed_time,
          activity.moving_time,
          activity.distance,
          activity.elevation_gain,
          activity.avg_speed,
          activity.avg_hr,
          activity.max_hr,
          activity.avg_power,
          activity.calories,
          activity.tags.join(';'),
          activityFolder(activity),
        ]),
      ),
      ...(await this.strengthEntries()),
      csvEntry(
        'social/following.csv',
        ['user_id', 'name', 'since'],
        connections.following.map((person) => [person.id, name(person), isoOrNull(person.created_at)]),
      ),
      csvEntry(
        'social/followers.csv',
        ['user_id', 'name', 'since'],
        connections.followers.map((person) => [person.id, name(person), isoOrNull(person.created_at)]),
      ),
      csvEntry(
        'social/blocked.csv',
        ['user_id', 'name', 'since'],
        connections.blocked.map((person) => [person.id, name(person), isoOrNull(person.created_at)]),
      ),
      jsonlEntry(
        'social/comments.jsonl',
        commentsBy.map((comment) => ({
          id: comment.id,
          activity_id: comment.activity_id,
          activity_name: comment.activity_name,
          activity_started_at: isoOrNull(comment.activity_started_at),
          activity_owner: {
            user_id: comment.owner_id,
            name: name({ first_name: comment.owner_first_name, last_name: comment.owner_last_name }),
          },
          body: comment.body,
          created_at: isoOrNull(comment.created_at),
          updated_at: isoOrNull(comment.updated_at),
        })),
      ),
      csvEntry(
        'social/likes.csv',
        ['activity_id', 'activity_name', 'activity_started_at', 'owner_id', 'owner_name', 'liked_at'],
        likesBy.map((like) => [
          like.activity_id,
          like.activity_name,
          isoOrNull(like.activity_started_at),
          like.owner_id,
          name({ first_name: like.owner_first_name, last_name: like.owner_last_name }),
          isoOrNull(like.created_at),
        ]),
      ),
    );
    return entries;
  }

  private async strengthEntries(): Promise<ExportEntry[]> {
    const userId = this.userId;
    const repository = this.repository;
    const [workouts, blocks, sets, records, routines, exercises, preference, exercisePreferences] = await Promise.all([
      repository.listWorkouts(userId),
      repository.listBlocks(userId),
      repository.listSets(userId),
      repository.listRecords(userId),
      repository.listRoutines(userId),
      repository.listExercises(userId),
      repository.getStrengthPreference(userId),
      repository.listExercisePreferences(userId),
    ]);
    const setsByBlock = Map.groupBy(sets, (set) => set.block_id);
    const blocksByWorkout = Map.groupBy(blocks, (block) => block.workout_id);
    const workoutById = new Map(workouts.map((workout) => [workout.id, workout]));
    const setRow = (set: (typeof sets)[number]) => ({
      id: set.id,
      position: set.position,
      kind: set.kind,
      weight_kg: set.weight_kg,
      entered_unit: set.entered_unit,
      reps: set.reps,
      duration_s: set.duration_seconds,
      distance_m: set.distance_m,
      rpe: set.rpe,
      rir: set.rir,
      failed: set.failed,
      max_reps: set.max_reps,
      note: set.note,
      completed_at: isoOrNull(set.completed_at),
      target_weight_kg: set.target_weight_kg,
      target_reps: set.target_reps,
      target_rpe: set.target_rpe,
    });

    const flatSets: (string | number | boolean | null)[][] = [];
    for (const block of blocks) {
      const workout = workoutById.get(block.workout_id)!;
      for (const set of setsByBlock.get(block.id) ?? []) {
        flatSets.push([
          workout.id,
          isoOrNull(workout.started_at),
          workout.name,
          block.position,
          block.exercise_id,
          block.exercise_name,
          set.position,
          set.kind,
          set.weight_kg,
          set.reps,
          set.duration_seconds,
          set.distance_m,
          set.rpe,
          set.rir,
          set.failed,
          isoOrNull(set.completed_at),
          set.note,
        ]);
      }
    }

    return [
      jsonlEntry(
        'strength/workouts.jsonl',
        workouts.map((workout) => ({
          id: workout.id,
          name: workout.name,
          status: workout.status,
          started_at: isoOrNull(workout.started_at),
          ended_at: isoOrNull(workout.ended_at),
          local_start: localTime(workout.started_at, workout.timezone_offset_minutes),
          timezone_offset_minutes: workout.timezone_offset_minutes,
          paused_s: workout.paused_seconds,
          routine_id: workout.routine_id,
          activity_id: workout.activity_id,
          bodyweight_kg: workout.bodyweight_kg,
          feeling: workout.feeling,
          sleep: workout.sleep,
          stress: workout.stress,
          calories_kcal: workout.calories,
          notes: workout.notes,
          location:
            workout.latitude === null || workout.longitude === null
              ? null
              : { latitude: workout.latitude, longitude: workout.longitude },
          summary: workout.summary,
          exercises: (blocksByWorkout.get(workout.id) ?? []).map((block) => ({
            position: block.position,
            exercise_id: block.exercise_id,
            exercise_key: block.exercise_key,
            exercise_name: block.exercise_name,
            superset_key: block.superset_key,
            rest_s: block.rest_seconds,
            note: block.note,
            sets: (setsByBlock.get(block.id) ?? []).map((set) => setRow(set)),
          })),
          created_at: isoOrNull(workout.created_at),
          updated_at: isoOrNull(workout.updated_at),
        })),
      ),
      csvEntry(
        'strength/sets.csv',
        [
          'workout_id',
          'workout_started_at',
          'workout_name',
          'exercise_position',
          'exercise_id',
          'exercise_name',
          'set_position',
          'kind',
          'weight_kg',
          'reps',
          'duration_s',
          'distance_m',
          'rpe',
          'rir',
          'failed',
          'completed_at',
          'note',
        ],
        flatSets,
      ),
      csvEntry(
        'strength/records.csv',
        [
          'achieved_at',
          'exercise_id',
          'exercise_name',
          'kind',
          'value',
          'previous_value',
          'weight_kg',
          'reps',
          'workout_id',
          'set_id',
        ],
        records.map((record) => [
          isoOrNull(record.achieved_at),
          record.exercise_id,
          record.exercise_name,
          record.kind,
          record.value,
          record.previous_value,
          record.weight_kg,
          record.reps,
          record.workout_id,
          record.set_id,
        ]),
      ),
      jsonEntry(
        'strength/routines.json',
        routines.map((routine) => ({
          ...routine,
          last_used_at: isoOrNull(routine.last_used_at),
          created_at: isoOrNull(routine.created_at),
          updated_at: isoOrNull(routine.updated_at),
        })),
      ),
      jsonEntry(
        'strength/exercises.json',
        exercises.map((exercise) => ({
          id: exercise.id,
          custom: exercise.user_id !== null,
          key: exercise.key,
          name: exercise.name,
          equipment: exercise.equipment,
          measure: exercise.measure,
          category: exercise.category,
          unilateral: exercise.unilateral,
          archived_at: isoOrNull(exercise.archived_at),
          created_at: isoOrNull(exercise.created_at),
          updated_at: isoOrNull(exercise.updated_at),
        })),
      ),
      jsonEntry('strength/preferences.json', {
        general: preference
          ? {
              default_rest_s: preference.default_rest_seconds,
              rest_timer: preference.rest_timer,
              auto_start_rest: preference.auto_start_rest,
              bar_kg: preference.bar_kg,
              collar_kg: preference.collar_kg,
              plates: preference.plates,
              gyms: preference.gyms,
              share_live: preference.share_live,
              keep_screen_on: preference.keep_screen_on,
              e1rm_formula: preference.e1rm_formula,
            }
          : null,
        exercises: exercisePreferences.map((item) => ({
          exercise_id: item.exercise_id,
          rest_s: item.rest_seconds,
          increment_kg: item.increment_kg,
          bar_kg: item.bar_kg,
          effort: item.effort,
          warmup_scheme: item.warmup_scheme,
          sticky_note: item.sticky_note,
        })),
      }),
    ];
  }

  private async loadDetails(ids: string[]) {
    const repository = this.repository;
    const [laps, streams, bestEfforts, photos, comments, likes] = await Promise.all([
      repository.listLaps(ids),
      repository.listStreams(ids),
      repository.listBestEfforts(ids),
      repository.listPhotos(ids),
      repository.listCommentsOn(ids),
      repository.listLikesOn(ids),
    ]);
    const streamsByActivity = new Map<string, Map<string, number[]>>();
    for (const stream of streams) {
      const map = streamsByActivity.get(stream.activity_id) ?? new Map<string, number[]>();
      map.set(stream.type, stream.data);
      streamsByActivity.set(stream.activity_id, map);
    }
    return {
      laps: Map.groupBy(laps, (lap) => lap.activity_id),
      streams: streamsByActivity,
      bestEfforts: Map.groupBy(bestEfforts, (effort) => effort.activity_id),
      photos: Map.groupBy(photos, (photo) => photo.activity_id),
      comments: Map.groupBy(comments, (comment) => comment.activity_id),
      likes: Map.groupBy(likes, (like) => like.activity_id),
    };
  }

  private activityEntries(
    activity: ActivitySummary,
    details: Awaited<ReturnType<UserTakeoutWriter['loadDetails']>>,
  ): ExportEntry[] {
    const folder = activityFolder(activity);
    const streams = details.streams.get(activity.id) ?? new Map<string, number[]>();
    const entries: ExportEntry[] = [];

    const original = originalPath(activity);
    if (original && activity.upload_storage_path) {
      const storagePath = activity.upload_storage_path;
      entries.push({
        path: `${folder}/${original}`,
        size: activity.upload_byte_size ?? 0,
        compress: !storedExtension(storagePath).endsWith('.gz'),
        data: exportFileData(this.files, storagePath, activity.upload_byte_size ?? 0),
      });
    }

    const timestamps = sampleTimestamps(activity.started_at, streams.get('time'));
    const gpx = toGpx(activity, Object.fromEntries(streams) as GpxStreams, timestamps);
    if (gpx) {
      entries.push(textEntry(`${folder}/track.gpx`, gpx));
    }
    const csv = streamsCsv(timestamps, streams);
    if (csv) {
      entries.push(textEntry(`${folder}/streams.csv`, csv));
    }

    const usedNames = new Set<string>();
    const photos = (details.photos.get(activity.id) ?? []).map((photo, index) => {
      const video = photo.kind === 'video';
      const extension =
        (video ? undefined : PHOTO_EXTENSIONS[photo.mime_type]) ?? storedExtension(photo.storage_path) ?? '';
      const base = slug(photo.original_name.replace(/\.[^.]+$/, '')) || (video ? 'video' : 'photo');
      const directory = video ? 'videos' : 'photos';
      let file = `${directory}/${String(index + 1).padStart(2, '0')}-${base}${extension}`;
      if (usedNames.has(file)) {
        file = `${directory}/${String(index + 1).padStart(2, '0')}-${photo.id}${extension}`;
      }
      usedNames.add(file);
      const storagePath = photo.storage_path;
      entries.push({
        path: `${folder}/${file}`,
        size: photo.byte_size,
        compress: false,
        data: exportFileData(this.files, storagePath, photo.byte_size),
      });
      return {
        id: photo.id,
        ...(video && { kind: 'video', duration_ms: photo.duration_ms }),
        path: file,
        original_name: photo.original_name,
        caption: photo.caption,
        mime_type: photo.mime_type,
        width: photo.width,
        height: photo.height,
        sha256: photo.checksum,
        added_at: isoOrNull(photo.created_at),
      };
    });

    entries.unshift(
      jsonEntry(`${folder}/activity.json`, {
        ...activityCore(activity),
        files: {
          original,
          track: gpx ? 'track.gpx' : null,
          streams: csv ? 'streams.csv' : null,
        },
        laps: (details.laps.get(activity.id) ?? []).map((lap) => ({
          index: lap.lap_index,
          started_at: isoOrNull(lap.started_at),
          elapsed_time_s: lap.elapsed_time,
          moving_time_s: lap.moving_time,
          distance_m: lap.distance,
          avg_hr_bpm: lap.avg_hr,
          max_hr_bpm: lap.max_hr,
          avg_power_w: lap.avg_power,
          avg_speed_mps: lap.avg_speed_mps,
        })),
        best_efforts: (details.bestEfforts.get(activity.id) ?? []).map((effort) => ({
          type: effort.type,
          distance_m: effort.distance,
          elapsed_time_s: effort.elapsed_time,
          start_offset_s: effort.start_time,
          end_offset_s: effort.end_time,
          value: effort.value,
          value_kind: effort.value_kind,
          avg_hr_bpm: effort.avg_hr,
          elevation_change_m: effort.elevation_change,
        })),
        photos,
        comments: (details.comments.get(activity.id) ?? []).map((comment) => ({
          id: comment.id,
          author: { user_id: comment.user_id, name: name(comment) },
          body: comment.body,
          created_at: isoOrNull(comment.created_at),
          updated_at: isoOrNull(comment.updated_at),
        })),
        likes: (details.likes.get(activity.id) ?? []).map((like) => ({
          user_id: like.user_id,
          name: name(like),
          created_at: isoOrNull(like.created_at),
        })),
      }),
    );
    return entries;
  }
}
