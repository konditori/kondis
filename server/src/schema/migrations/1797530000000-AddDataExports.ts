import { type Kysely, sql } from 'kysely';

// Takeouts of a user's data and exports of the whole server, written by a storage job as split zip parts, and the
// job that imports the strength training of a Kondis takeout.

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
];

const IMPORT_JOBS = ['StrengthTakeoutImport'];

const OTHER_JOBS = [
  'ActivityImageIngest',
  'ActivityImageAttach',
  'ActivityImageGenerateThumbnails',
  'UserAvatarUpload',
  'FileDelete',
  'TemporaryFileCleanup',
];

const EXPORT_JOBS = ['DataExportBuild', 'DataExportCleanup'];

const list = (names: string[]) =>
  sql.join(
    names.map((name) => sql.lit(name)),
    sql`, `,
  );

const replaceJobConstraints = async (
  db: Kysely<unknown>,
  storageJobs: string[],
  backgroundTaskJobs: string[],
): Promise<void> => {
  const allJobs = [...new Set([...WORKER_JOBS, ...backgroundTaskJobs, ...OTHER_JOBS, ...storageJobs])];
  await sql`
    ALTER TABLE background_job
      DROP CONSTRAINT background_job_name_check,
      DROP CONSTRAINT background_job_consumer_ownership_check,
      DROP CONSTRAINT background_job_queue_routing_check
  `.execute(db);
  await sql`
    ALTER TABLE background_job
      ADD CONSTRAINT background_job_name_check CHECK (name IN (${list(allJobs)})),
      ADD CONSTRAINT background_job_consumer_ownership_check CHECK (
        (consumer = 'worker' AND name IN (${list(WORKER_JOBS)}))
        OR (consumer = 'node' AND name NOT IN (${list(WORKER_JOBS)}))
      ),
      ADD CONSTRAINT background_job_queue_routing_check CHECK (
        (queue = 'activityParsing' AND name IN ('ActivityParse', 'ActivityManualCreate'))
        OR (queue = 'activityEnrichment' AND name IN (
          'ActivityMetricCompute',
          'ActivityBestEffortCompute',
          'ActivityRouteMatchCompute'
        ))
        OR (queue = 'activityRanking' AND name = 'ActivityBestEffortRank')
        OR (queue = 'backgroundTask' AND name IN (${list(backgroundTaskJobs)}))
        OR (queue = 'imageProcessing' AND name IN (
          'ActivityImageIngest',
          'ActivityImageAttach',
          'ActivityImageGenerateThumbnails',
          'UserAvatarUpload'
        ))
        OR (queue = 'storage' AND name IN (${list(storageJobs)}))
      )
  `.execute(db);
};

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE data_export (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
      scope text NOT NULL CHECK (scope IN ('user', 'server')),
      status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed')),
      part_size_limit bigint NOT NULL CHECK (part_size_limit > 0),
      parts jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(parts) = 'array'),
      cursor jsonb,
      progress jsonb NOT NULL DEFAULT '{}'::jsonb,
      error text,
      completed_at timestamptz,
      expires_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`CREATE INDEX data_export_user_idx ON data_export (user_id, created_at DESC)`.execute(db);
  await sql`CREATE INDEX data_export_expires_idx ON data_export (expires_at)`.execute(db);
  // One unfinished export per person and scope, so a double click cannot start two.
  await sql`
    CREATE UNIQUE INDEX data_export_one_running_idx ON data_export (user_id, scope)
      WHERE status IN ('queued', 'running')
  `.execute(db);
  await sql`
    CREATE TRIGGER data_export_set_updated_at BEFORE UPDATE ON data_export
      FOR EACH ROW EXECUTE FUNCTION kondis_set_updated_at()
  `.execute(db);

  await replaceJobConstraints(
    db,
    ['FileDelete', 'TemporaryFileCleanup', ...EXPORT_JOBS],
    [...BACKGROUND_TASK_JOBS, ...IMPORT_JOBS],
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DELETE FROM background_job WHERE name IN (${list([...EXPORT_JOBS, ...IMPORT_JOBS])})`.execute(db);
  await replaceJobConstraints(db, ['FileDelete', 'TemporaryFileCleanup'], BACKGROUND_TASK_JOBS);
  await sql`DROP TABLE data_export`.execute(db);
}
