import { type Kysely, sql } from 'kysely';

// The strength jobs were added without widening background_job's check constraints, so enqueueing either one failed.
export async function up(db: Kysely<unknown>): Promise<void> {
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
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DELETE FROM background_job WHERE name IN ('StrengthLogImport', 'StrengthRecordsRecompute')`.execute(db);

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
        'TemporaryFileCleanup'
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
          'ActivityRouteMatchCompute'
        ))
        OR (consumer = 'node' AND name NOT IN (
          'AuthCredentialCleanup',
          'ActivityUpload',
          'ActivityParse',
          'ActivityManualCreate',
          'ActivityMetricCompute',
          'ActivityBestEffortCompute',
          'ActivityBestEffortRank',
          'ActivityRouteMatchCompute'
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
          'ActivityImageGenerateQueueAll'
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
