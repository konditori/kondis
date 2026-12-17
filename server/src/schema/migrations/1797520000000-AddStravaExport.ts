import { type Kysely, sql } from 'kysely';

// The names of every background job, with the queue and Cloud consumer each one belongs to. Only StravaExport is new.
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
];
const ALL_JOBS = [
  ...WORKER_JOBS,
  'ActivityParseQueueAll',
  'ActivityDelete',
  'ActivityImageIngest',
  'ActivityImageAttach',
  'ActivityImageGenerateThumbnails',
  'ActivityImageGenerateQueueAll',
  'UserAvatarUpload',
  'FileDelete',
  'TemporaryFileCleanup',
  'TakeoutArchiveExtract',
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
];

const list = (names: string[]) => sql.join(names.map((name) => sql.lit(name)));

const setJobConstraints = async (db: Kysely<unknown>, extra: string[]): Promise<void> => {
  await sql`
    ALTER TABLE background_job
      DROP CONSTRAINT background_job_name_check,
      DROP CONSTRAINT background_job_consumer_ownership_check,
      DROP CONSTRAINT background_job_queue_routing_check
  `.execute(db);
  const workers = [...WORKER_JOBS, ...extra];
  await sql`
    ALTER TABLE background_job
      ADD CONSTRAINT background_job_name_check CHECK (name IN (${list([...ALL_JOBS, ...extra])})),
      ADD CONSTRAINT background_job_consumer_ownership_check CHECK (
        (consumer = 'worker' AND name IN (${list(workers)}))
        OR (consumer = 'node' AND name NOT IN (${list(workers)}))
      ),
      ADD CONSTRAINT background_job_queue_routing_check CHECK (
        (queue = 'activityParsing' AND name IN ('ActivityParse', 'ActivityManualCreate'))
        OR (queue = 'activityEnrichment' AND name IN (
          'ActivityMetricCompute',
          'ActivityBestEffortCompute',
          'ActivityRouteMatchCompute'
        ))
        OR (queue = 'activityRanking' AND name = 'ActivityBestEffortRank')
        OR (queue = 'backgroundTask' AND name IN (${list([...BACKGROUND_TASK_JOBS, ...extra])}))
        OR (queue = 'imageProcessing' AND name IN (
          'ActivityImageIngest',
          'ActivityImageAttach',
          'ActivityImageGenerateThumbnails',
          'UserAvatarUpload'
        ))
        OR (queue = 'storage' AND name IN ('FileDelete', 'TemporaryFileCleanup'))
      )
  `.execute(db);
};

// A user's link to Strava, by an API application of their own (OAuth) or by a browser session cookie, and one row per
// activity they have sent there. The credentials are kept as given: Strava needs them back as they are.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE strava_connection (
      user_id uuid PRIMARY KEY REFERENCES "user" (id) ON DELETE CASCADE,
      client_id text CHECK (char_length(client_id) BETWEEN 1 AND 64),
      client_secret text CHECK (char_length(client_secret) BETWEEN 1 AND 256),
      access_token text,
      refresh_token text,
      token_expires_at timestamptz,
      athlete_name text,
      oauth_state text,
      oauth_state_expires_at timestamptz,
      session_cookie text CHECK (char_length(session_cookie) BETWEEN 1 AND 10000),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`
    CREATE TRIGGER strava_connection_set_updated_at BEFORE UPDATE ON strava_connection
      FOR EACH ROW EXECUTE FUNCTION kondis_set_updated_at()
  `.execute(db);

  await sql`
    CREATE TABLE strava_export (
      activity_id uuid PRIMARY KEY REFERENCES activity (id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
      status text NOT NULL CHECK (status IN ('queued', 'uploading', 'done', 'failed')),
      method text CHECK (method IN ('api', 'session')),
      strava_activity_id text,
      error text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`CREATE INDEX strava_export_user_idx ON strava_export (user_id)`.execute(db);
  await sql`
    CREATE TRIGGER strava_export_set_updated_at BEFORE UPDATE ON strava_export
      FOR EACH ROW EXECUTE FUNCTION kondis_set_updated_at()
  `.execute(db);

  await setJobConstraints(db, ['StravaExport']);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DELETE FROM background_job WHERE name = 'StravaExport'`.execute(db);
  await setJobConstraints(db, []);
  await sql`DROP TABLE strava_export`.execute(db);
  await sql`DROP TABLE strava_connection`.execute(db);
}
