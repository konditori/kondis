import { type Kysely, sql } from 'kysely';

// A Strava takeout now reaches the server as one archive sent in chunks; a node job unpacks it.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE takeout_import
      ADD COLUMN archive_name text,
      ADD COLUMN archive_size bigint CHECK (archive_size IS NULL OR archive_size > 0),
      ADD COLUMN archive_received bigint NOT NULL DEFAULT 0 CHECK (archive_received >= 0),
      ADD COLUMN archive_chunk_size integer CHECK (archive_chunk_size IS NULL OR archive_chunk_size > 0),
      ADD COLUMN archive_stored boolean NOT NULL DEFAULT false
  `.execute(db);
  await sql`ALTER TABLE takeout_import DROP CONSTRAINT IF EXISTS takeout_import_status_check`.execute(db);
  await sql`
    ALTER TABLE takeout_import
    ADD CONSTRAINT takeout_import_status_check CHECK (
      status IN ('receiving', 'scanning', 'uploading', 'processing', 'completed', 'failed', 'cancelled')
    )
  `.execute(db);
  await sql`CREATE INDEX takeout_import_archive_stored_idx ON takeout_import (status) WHERE archive_stored`.execute(db);

  await sql`
    ALTER TABLE background_job
      DROP CONSTRAINT background_job_name_check,
      DROP CONSTRAINT background_job_consumer_ownership_check,
      DROP CONSTRAINT background_job_queue_routing_check
  `.execute(db);

  await sql`
    ALTER TABLE background_job
      ADD CONSTRAINT background_job_name_check CHECK (name IN (
        'AuthCredentialCleanup',
        'ActivityUpload',
        'ActivityMetricCompute',
        'ActivityBestEffortCompute',
        'ActivityBestEffortRank',
        'ActivityRouteMatchCompute',
        'ActivityParse',
        'ActivityManualCreate',
        'ActivityParseQueueAll',
        'ActivityDelete',
        'ActivityImageIngest',
        'ActivityImageAttach',
        'ActivityImageGenerateThumbnails',
        'ActivityImageGenerateQueueAll',
        'UserAvatarUpload',
        'FileDelete',
        'TemporaryFileCleanup',
        'StrengthLogImport',
        'StrengthRecordsRecompute',
        'TakeoutArchiveExtract'
      )),
      ADD CONSTRAINT background_job_consumer_ownership_check CHECK (
        (consumer = 'worker' AND name IN (
          'AuthCredentialCleanup',
          'ActivityUpload',
          'ActivityParse',
          'ActivityManualCreate',
          'ActivityMetricCompute',
          'ActivityBestEffortCompute',
          'ActivityBestEffortRank',
          'ActivityRouteMatchCompute',
          'StrengthLogImport',
          'StrengthRecordsRecompute'
        ))
        OR (consumer = 'node' AND name NOT IN (
          'AuthCredentialCleanup',
          'ActivityUpload',
          'ActivityParse',
          'ActivityManualCreate',
          'ActivityMetricCompute',
          'ActivityBestEffortCompute',
          'ActivityBestEffortRank',
          'ActivityRouteMatchCompute',
          'StrengthLogImport',
          'StrengthRecordsRecompute'
        ))
      ),
      ADD CONSTRAINT background_job_queue_routing_check CHECK (
        (queue = 'activityParsing' AND name IN ('ActivityParse', 'ActivityManualCreate'))
        OR (queue = 'activityEnrichment' AND name IN (
          'ActivityMetricCompute',
          'ActivityBestEffortCompute',
          'ActivityRouteMatchCompute'
        ))
        OR (queue = 'activityRanking' AND name = 'ActivityBestEffortRank')
        OR (queue = 'backgroundTask' AND name IN (
          'AuthCredentialCleanup',
          'ActivityUpload',
          'ActivityParseQueueAll',
          'ActivityDelete',
          'ActivityImageGenerateQueueAll',
          'StrengthLogImport',
          'StrengthRecordsRecompute',
          'TakeoutArchiveExtract'
        ))
        OR (queue = 'imageProcessing' AND name IN (
          'ActivityImageIngest',
          'ActivityImageAttach',
          'ActivityImageGenerateThumbnails',
          'UserAvatarUpload'
        ))
        OR (queue = 'storage' AND name IN ('FileDelete', 'TemporaryFileCleanup'))
      )
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DELETE FROM background_job WHERE name = 'TakeoutArchiveExtract'`.execute(db);
  await sql`
    ALTER TABLE background_job
      DROP CONSTRAINT background_job_name_check,
      DROP CONSTRAINT background_job_consumer_ownership_check,
      DROP CONSTRAINT background_job_queue_routing_check
  `.execute(db);

  await sql`
    ALTER TABLE background_job
      ADD CONSTRAINT background_job_name_check CHECK (name IN (
        'AuthCredentialCleanup',
        'ActivityUpload',
        'ActivityMetricCompute',
        'ActivityBestEffortCompute',
        'ActivityBestEffortRank',
        'ActivityRouteMatchCompute',
        'ActivityParse',
        'ActivityManualCreate',
        'ActivityParseQueueAll',
        'ActivityDelete',
        'ActivityImageIngest',
        'ActivityImageAttach',
        'ActivityImageGenerateThumbnails',
        'ActivityImageGenerateQueueAll',
        'UserAvatarUpload',
        'FileDelete',
        'TemporaryFileCleanup',
        'StrengthLogImport',
        'StrengthRecordsRecompute'
      )),
      ADD CONSTRAINT background_job_consumer_ownership_check CHECK (
        (consumer = 'worker' AND name IN (
          'AuthCredentialCleanup',
          'ActivityUpload',
          'ActivityParse',
          'ActivityManualCreate',
          'ActivityMetricCompute',
          'ActivityBestEffortCompute',
          'ActivityBestEffortRank',
          'ActivityRouteMatchCompute',
          'StrengthLogImport',
          'StrengthRecordsRecompute'
        ))
        OR (consumer = 'node' AND name NOT IN (
          'AuthCredentialCleanup',
          'ActivityUpload',
          'ActivityParse',
          'ActivityManualCreate',
          'ActivityMetricCompute',
          'ActivityBestEffortCompute',
          'ActivityBestEffortRank',
          'ActivityRouteMatchCompute',
          'StrengthLogImport',
          'StrengthRecordsRecompute'
        ))
      ),
      ADD CONSTRAINT background_job_queue_routing_check CHECK (
        (queue = 'activityParsing' AND name IN ('ActivityParse', 'ActivityManualCreate'))
        OR (queue = 'activityEnrichment' AND name IN (
          'ActivityMetricCompute',
          'ActivityBestEffortCompute',
          'ActivityRouteMatchCompute'
        ))
        OR (queue = 'activityRanking' AND name = 'ActivityBestEffortRank')
        OR (queue = 'backgroundTask' AND name IN (
          'AuthCredentialCleanup',
          'ActivityUpload',
          'ActivityParseQueueAll',
          'ActivityDelete',
          'ActivityImageGenerateQueueAll',
          'StrengthLogImport',
          'StrengthRecordsRecompute'
        ))
        OR (queue = 'imageProcessing' AND name IN (
          'ActivityImageIngest',
          'ActivityImageAttach',
          'ActivityImageGenerateThumbnails',
          'UserAvatarUpload'
        ))
        OR (queue = 'storage' AND name IN ('FileDelete', 'TemporaryFileCleanup'))
      )
  `.execute(db);

  await sql`DROP INDEX IF EXISTS takeout_import_archive_stored_idx`.execute(db);
  await sql`UPDATE takeout_import SET status = 'failed' WHERE status = 'receiving'`.execute(db);
  await sql`ALTER TABLE takeout_import DROP CONSTRAINT IF EXISTS takeout_import_status_check`.execute(db);
  await sql`
    ALTER TABLE takeout_import
    ADD CONSTRAINT takeout_import_status_check CHECK (
      status IN ('scanning', 'uploading', 'processing', 'completed', 'failed', 'cancelled')
    )
  `.execute(db);
  await sql`
    ALTER TABLE takeout_import
      DROP COLUMN archive_stored,
      DROP COLUMN archive_chunk_size,
      DROP COLUMN archive_received,
      DROP COLUMN archive_size,
      DROP COLUMN archive_name
  `.execute(db);
}
