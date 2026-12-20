import { type Kysely, sql } from 'kysely';

/*
Videos on activities. A video is a row of activity_image with kind 'video', in the same order as the photos. It is
sent in chunks (status 'uploading'), converted by the video processor ('pending', then 'processing' with its
progress) and then has a playable MP4 as the file variant 'video', next to its original, preview and thumbnail.

Videos have their own queue, videoProcessing, so a long video never holds up photos.
*/

const WORKER_JOBS = [
  'AuthCredentialCleanup',
  'ActivityUpload',
  'ActivityParse',
  'ActivityManualCreate',
  'ActivityMetricCompute',
  'ActivityBestEffortCompute',
  'ActivityBestEffortRank',
  'ActivityRouteMatchCompute',
  'StrengthLogImport',
  'StrengthRecordsRecompute',
  'StravaExport',
];

const BACKGROUND_TASK_JOBS = [
  'AuthCredentialCleanup',
  'ActivityUpload',
  'ActivityParseQueueAll',
  'ActivityDelete',
  'ActivityImageGenerateQueueAll',
  'StrengthLogImport',
  'StrengthRecordsRecompute',
  'TakeoutArchiveExtract',
  'StravaExport',
  'StrengthTakeoutImport',
];

const IMAGE_JOBS = [
  'ActivityImageIngest',
  'ActivityImageAttach',
  'ActivityImageGenerateThumbnails',
  'UserAvatarUpload',
];
const STORAGE_JOBS = ['FileDelete', 'TemporaryFileCleanup', 'DataExportBuild', 'DataExportCleanup'];
const VIDEO_JOBS = ['ActivityVideoIngest', 'ActivityVideoCollect'];

const QUEUES = [
  'activityParsing',
  'activityEnrichment',
  'activityRanking',
  'backgroundTask',
  'imageProcessing',
  'storage',
];

const list = (names: string[]) =>
  sql.join(
    names.map((name) => sql.lit(name)),
    sql`, `,
  );

const replaceJobConstraints = async (db: Kysely<unknown>, queues: string[], videoJobs: string[]): Promise<void> => {
  const allJobs = [...new Set([...WORKER_JOBS, ...BACKGROUND_TASK_JOBS, ...IMAGE_JOBS, ...STORAGE_JOBS, ...videoJobs])];
  const videoRoute =
    videoJobs.length > 0 ? sql`OR (queue = 'videoProcessing' AND name IN (${list(videoJobs)}))` : sql``;
  await sql`
    ALTER TABLE background_job
      DROP CONSTRAINT background_job_name_check,
      DROP CONSTRAINT background_job_queue_values_check,
      DROP CONSTRAINT background_job_queue_routing_check
  `.execute(db);
  await sql`
    ALTER TABLE background_job
      ADD CONSTRAINT background_job_name_check CHECK (name IN (${list(allJobs)})),
      ADD CONSTRAINT background_job_queue_values_check CHECK (queue IN (${list(queues)})),
      ADD CONSTRAINT background_job_queue_routing_check CHECK (
        (queue = 'activityParsing' AND name IN ('ActivityParse', 'ActivityManualCreate'))
        OR (queue = 'activityEnrichment' AND name IN (
          'ActivityMetricCompute',
          'ActivityBestEffortCompute',
          'ActivityRouteMatchCompute'
        ))
        OR (queue = 'activityRanking' AND name = 'ActivityBestEffortRank')
        OR (queue = 'backgroundTask' AND name IN (${list(BACKGROUND_TASK_JOBS)}))
        OR (queue = 'imageProcessing' AND name IN (${list(IMAGE_JOBS)}))
        OR (queue = 'storage' AND name IN (${list(STORAGE_JOBS)}))
        ${videoRoute}
      )
  `.execute(db);
};

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE activity_image
      ADD COLUMN kind text NOT NULL DEFAULT 'image' CHECK (kind IN ('image', 'video')),
      ADD COLUMN duration_ms integer CHECK (duration_ms >= 0),
      ADD COLUMN progress real CHECK (progress >= 0 AND progress <= 1),
      ADD COLUMN upload_size bigint CHECK (upload_size > 0),
      ADD COLUMN upload_chunk_size integer CHECK (upload_chunk_size > 0),
      ADD COLUMN upload_received bigint CHECK (upload_received >= 0),
      DROP CONSTRAINT activity_image_status_check,
      ADD CONSTRAINT activity_image_status_check
        CHECK (status IN ('uploading', 'pending', 'processing', 'ready', 'failed'))
  `.execute(db);
  await sql`
    ALTER TABLE activity_image_file
      DROP CONSTRAINT activity_image_file_variant_check,
      ADD CONSTRAINT activity_image_file_variant_check
        CHECK (variant IN ('original', 'thumbnail', 'preview', 'video'))
  `.execute(db);
  // The uploads nobody finished, found by the nightly cleanup.
  await sql`
    CREATE INDEX activity_image_uploading_idx ON activity_image (updated_at) WHERE status = 'uploading'
  `.execute(db);
  await replaceJobConstraints(db, [...QUEUES, 'videoProcessing'], VIDEO_JOBS);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DELETE FROM background_job WHERE queue = 'videoProcessing'`.execute(db);
  await sql`DELETE FROM background_queue_pause WHERE queue = 'videoProcessing'`.execute(db);
  await replaceJobConstraints(db, QUEUES, []);
  // The files stay in storage; without their rows the nightly cleanup does not see them.
  await sql`DELETE FROM activity_image WHERE kind = 'video'`.execute(db);
  await sql`DROP INDEX activity_image_uploading_idx`.execute(db);
  await sql`
    ALTER TABLE activity_image_file
      DROP CONSTRAINT activity_image_file_variant_check,
      ADD CONSTRAINT activity_image_file_variant_check CHECK (variant IN ('original', 'thumbnail', 'preview'))
  `.execute(db);
  await sql`
    ALTER TABLE activity_image
      DROP CONSTRAINT activity_image_status_check,
      ADD CONSTRAINT activity_image_status_check CHECK (status IN ('pending', 'ready', 'failed')),
      DROP COLUMN upload_received,
      DROP COLUMN upload_chunk_size,
      DROP COLUMN upload_size,
      DROP COLUMN progress,
      DROP COLUMN duration_ms,
      DROP COLUMN kind
  `.execute(db);
}
