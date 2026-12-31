import { type Kysely, sql } from 'kysely';

// Allows the nightly job that deletes old live tracking points. The points go when it first runs, not here.

const NEW_JOB = 'LiveActivityPointCleanup';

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

const QUEUE_JOBS = {
  activityParsing: ['ActivityParse', 'ActivityManualCreate'],
  activityEnrichment: ['ActivityMetricCompute', 'ActivityBestEffortCompute', 'ActivityRouteMatchCompute'],
  activityRanking: ['ActivityBestEffortRank'],
  backgroundTask: [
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
  ],
  imageProcessing: [
    'ActivityImageIngest',
    'ActivityImageAttach',
    'ActivityImageGenerateThumbnails',
    'UserAvatarUpload',
  ],
  storage: ['FileDelete', 'TemporaryFileCleanup', 'DataExportBuild', 'DataExportCleanup'],
  videoProcessing: ['ActivityVideoIngest', 'ActivityVideoCollect'],
};

const list = (names: string[]) => sql.join(names.map((name) => sql.lit(name)));

const replaceJobConstraints = async (db: Kysely<unknown>, added: string[]): Promise<void> => {
  const workerJobs = list([...WORKER_JOBS, ...added]);
  const queues = Object.entries({ ...QUEUE_JOBS, backgroundTask: [...QUEUE_JOBS.backgroundTask, ...added] });
  const routes = queues.map(([queue, names]) => sql`(queue = ${sql.lit(queue)} AND name IN (${list(names)}))`);
  await sql`
    ALTER TABLE background_job
      DROP CONSTRAINT background_job_name_check,
      DROP CONSTRAINT background_job_consumer_ownership_check,
      DROP CONSTRAINT background_job_queue_routing_check,
      ADD CONSTRAINT background_job_name_check CHECK (name IN (${list(queues.flatMap(([, names]) => names))})),
      ADD CONSTRAINT background_job_consumer_ownership_check CHECK (
        (consumer = 'worker' AND name IN (${workerJobs}))
        OR (consumer = 'node' AND name NOT IN (${workerJobs}))
      ),
      ADD CONSTRAINT background_job_queue_routing_check CHECK (${sql.join(routes, sql` OR `)})
  `.execute(db);
};

export async function up(db: Kysely<unknown>): Promise<void> {
  await replaceJobConstraints(db, [NEW_JOB]);
}

/**
Points that the job has deleted do not come back.
*/
export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DELETE FROM background_job WHERE name = ${sql.lit(NEW_JOB)}`.execute(db);
  await replaceJobConstraints(db, []);
}
