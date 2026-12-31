import {
  createWorkerDatabase,
  workerDatabaseUrl,
  type WorkerDatabaseBindings,
  type WorkerDatabaseOptions,
} from 'src/db/worker-postgres';
import type { DemoLiveIngestionBinding, DemoLiveTrackerNamespaceBinding } from 'src/demo/live-durable-object';
import { promiseService } from 'src/effect';
import { createJobHandlerRegistry } from 'src/job-handler.registry';
import { createWorkerJobHandlers } from 'src/job-handler.registry.worker';
import { createJobHandlers } from 'src/jobs/job-handler';
import { QueueWaker, type SendQueueWake } from 'src/jobs/queue-waker';
import { ConsoleLogger } from 'src/logger';
import { McpOAuthService } from 'src/mcp/oauth';
import { resolveEventAudience } from 'src/realtime/audience';
import { ActivityRepository } from 'src/repositories/activity.repository';
import {
  CloudflareQueueRepository,
  type CloudflareQueueBinding,
  type CloudflareQueueBindings,
} from 'src/repositories/cloudflare/cloudflare-queue.repository';
import {
  DurableObjectRealtimeRepository,
  realtimeNamespace,
  type DurableObjectNamespaceBinding,
  type RealtimeFetcher,
} from 'src/repositories/cloudflare/durable-object-realtime.repository';
import { R2StorageRepository, type R2BucketBinding } from 'src/repositories/cloudflare/r2-storage.repository';
import { RealtimeOutbox } from 'src/repositories/cloudflare/realtime-outbox';
import { WorkerCryptoRepository } from 'src/repositories/cloudflare/worker-crypto.repository';
import {
  createWorkerImageProcessor,
  type ImageProcessorBinding,
} from 'src/repositories/cloudflare/worker-image-processor';
import { createWorkerStravaFetch, type StravaBinding } from 'src/repositories/cloudflare/worker-strava';
import {
  createWorkerVideoProcessor,
  type VideoProcessorBinding,
} from 'src/repositories/cloudflare/worker-video-processor';
import { EnvConfigRepository } from 'src/repositories/env-config.repository';
import { ExportRepository } from 'src/repositories/export.repository';
import { FitRepository } from 'src/repositories/fit.repository';
import { GpxRepository } from 'src/repositories/gpx.repository';
import { LiveActivityRepository } from 'src/repositories/live-activity.repository';
import { McpCredentialRepository } from 'src/repositories/mcp-credential.repository';
import { McpOAuthRepository } from 'src/repositories/mcp-oauth.repository';
import { McpOperationRepository } from 'src/repositories/mcp-operation.repository';
import { McpPreferenceRepository } from 'src/repositories/mcp-preference.repository';
import { MediaRepository } from 'src/repositories/media.repository';
import { NoopRealtimeRepository } from 'src/repositories/noop-realtime.repository';
import { PostgresJobRepository } from 'src/repositories/postgres-job.repository';
import { PostgresTransactionRepository } from 'src/repositories/postgres-transaction.repository';
import { RateLimitingRepository } from 'src/repositories/rate-limiting.repository';
import { SessionRepository } from 'src/repositories/session.repository';
import { SocialRepository } from 'src/repositories/social.repository';
import { StravaConnectionRepository } from 'src/repositories/strava-connection.repository';
import { StravaRepository } from 'src/repositories/strava.repository';
import { StrengthProgressRepository } from 'src/repositories/strength-progress.repository';
import { StrengthRepository } from 'src/repositories/strength.repository';
import { TakeoutRepository } from 'src/repositories/takeout.repository';
import { TcxRepository } from 'src/repositories/tcx.repository';
import { UploadRepository } from 'src/repositories/upload.repository';
import { UserRepository } from 'src/repositories/user.repository';
import { ActivityImageService } from 'src/services/activity-image.service';
import { ActivityQueryService } from 'src/services/activity-query.service';
import { ActivityUploadService } from 'src/services/activity-upload.service';
import { ActivityVideoService } from 'src/services/activity-video.service';
import { ActivityService } from 'src/services/activity.service';
import { ApiKeyService } from 'src/services/api-key.service';
import { AuthService } from 'src/services/auth.service';
import type { BaseServiceDeps } from 'src/services/base.service';
import { ExportService } from 'src/services/export.service';
import { JobService } from 'src/services/job.service';
import { LiveService } from 'src/services/live-activity.service';
import { McpPreferenceService } from 'src/services/mcp-preference.service';
import { OperationService } from 'src/services/operation.service';
import { PostgresJobService } from 'src/services/postgres-job.service';
import { SocialService } from 'src/services/social.service';
import { StorageService } from 'src/services/storage.service';
import { StravaService } from 'src/services/strava.service';
import { StrengthService } from 'src/services/strength.service';
import { UploadService } from 'src/services/upload.service';
import { UserService } from 'src/services/user.service';
import { WorkerUserService } from 'src/services/worker-user.service';

const workerCrypto = new WorkerCryptoRepository();

export type WorkerBindings = WorkerDatabaseBindings & {
  IMAGE_PROCESSOR?: ImageProcessorBinding;
  // The self-hosted server's ffmpeg helper, when it has one.
  VIDEO_PROCESSOR?: VideoProcessorBinding;
  // The self-hosted server's way to Strava. It may not reach the internet with a plain fetch.
  STRAVA?: StravaBinding;
  KONDIS_TRUST_PROXY_HEADERS?: string;
  KONDIS_WEB_PROXY_SECRET?: string;
  KONDIS_SETUP_TOKEN?: string;
  KONDIS_MCP_PUBLIC_URL?: string;
  KONDIS_REGISTRATION_ENABLED?: boolean | string;
  KONDIS_CLOUD_NODE_PROCESSOR_ENABLED?: boolean | string;
  KONDIS_DEMO_MODE?: boolean | string;
  KONDIS_DEMO_MEDIA_BASE_URL?: string;
  KONDIS_REALTIME_PUBLISH_TOKEN?: string;
  QUEUE_EXECUTOR?: { fetch: (request: Request) => Promise<Response> };
  /**
  The self-hosted server's other workerd processes, which run jobs next to this one: JOB_RUNNER_1, JOB_RUNNER_2...
  */
  [runner: `JOB_RUNNER_${number}`]: WorkerJobRunner | undefined;
  STORAGE_BUCKET?: R2BucketBinding;
  REALTIME?: DurableObjectNamespaceBinding;
  REALTIME_SERVICE?: RealtimeFetcher;
  DEMO_LIVE_TRACKER?: DemoLiveTrackerNamespaceBinding;
  DEMO_LIVE_INGESTION?: DemoLiveIngestionBinding;
  ACTIVITY_PARSING_QUEUE?: CloudflareQueueBinding;
  ACTIVITY_ENRICHMENT_QUEUE?: CloudflareQueueBinding;
  ACTIVITY_RANKING_QUEUE?: CloudflareQueueBinding;
  BACKGROUND_TASK_QUEUE?: CloudflareQueueBinding;
  IMAGE_PROCESSING_QUEUE?: CloudflareQueueBinding;
  STORAGE_QUEUE?: CloudflareQueueBinding;
  VIDEO_PROCESSING_QUEUE?: CloudflareQueueBinding;
};

// What goes wrong around a job is seen only in the log; a job's own start and end are in its row.
const jobLogger: Pick<Console, 'log' | 'warn' | 'error'> = {
  log() {
    // A line for every job that starts and ends would bury the rest.
  },
  warn: (...data) => console.warn(...data),
  error: (...data) => console.error(...data),
};

export type WorkerJobRunner = { fetch: (request: Request) => Promise<Response> };

export type WorkerCompositionOptions = WorkerDatabaseOptions & {
  /**
  How the self-hosted server wakes a queue's consumer. Defaults to a message on the queue.
  */
  wake?: SendQueueWake;
  /**
  Publish realtime events without waiting for each to be delivered. `close` waits for those still on their way.
  */
  deferEvents?: boolean;
};

/**
The server is self-hosted when it has the image helper that only the workerd deployment provides.
*/
export const isSelfHosted = (env: WorkerBindings): boolean => Boolean(env.IMAGE_PROCESSOR);

export const workerQueueBindings = (env: WorkerBindings): CloudflareQueueBindings => ({
  activityParsing: env.ACTIVITY_PARSING_QUEUE,
  activityEnrichment: env.ACTIVITY_ENRICHMENT_QUEUE,
  activityRanking: env.ACTIVITY_RANKING_QUEUE,
  backgroundTask: env.BACKGROUND_TASK_QUEUE,
  imageProcessing: env.IMAGE_PROCESSING_QUEUE,
  storage: env.STORAGE_QUEUE,
  videoProcessing: env.VIDEO_PROCESSING_QUEUE,
});

export const createWorkerInvocationComposition = (env: WorkerBindings, options: WorkerCompositionOptions = {}) => {
  const connectionString = workerDatabaseUrl(env);
  if (!connectionString) {
    throw new Error('A PostgreSQL connection is required for this Worker invocation');
  }
  const { db: database, close: closeDatabase } = createWorkerDatabase(connectionString, options);
  const selfHosted = isSelfHosted(env);
  const transactions = new PostgresTransactionRepository(database);
  const jobRepository = new PostgresJobRepository(database, selfHosted);
  const storage = env.STORAGE_BUCKET ? new R2StorageRepository(env.STORAGE_BUCKET) : undefined;
  const mediaRepository = new MediaRepository(database);
  const realtime = realtimeNamespace(env);
  const realtimePublisher =
    realtime && new DurableObjectRealtimeRepository(realtime, (event) => resolveEventAudience(database, event));
  const outbox = options.deferEvents && realtimePublisher ? new RealtimeOutbox(realtimePublisher) : undefined;
  const workerEvents = outbox ?? realtimePublisher ?? new NoopRealtimeRepository();
  const close = async () => {
    await outbox?.flush();
    await closeDatabase();
  };
  const authCredentialRepository = new SessionRepository(database);
  const userRepository = new UserRepository(database);
  const config = new EnvConfigRepository(
    {
      KONDIS_DEMO_MODE: toConfigValue(env.KONDIS_DEMO_MODE),
      KONDIS_REGISTRATION_ENABLED: toConfigValue(env.KONDIS_REGISTRATION_ENABLED),
      KONDIS_SETUP_TOKEN: env.KONDIS_SETUP_TOKEN,
      KONDIS_TRUST_PROXY_HEADERS: env.KONDIS_TRUST_PROXY_HEADERS ?? (selfHosted ? 'false' : 'true'),
      KONDIS_WEB_PROXY_SECRET: env.KONDIS_WEB_PROXY_SECRET,
    },
    !selfHosted,
  );
  const cloudNodeProcessorEnabled =
    env.KONDIS_CLOUD_NODE_PROCESSOR_ENABLED === true || env.KONDIS_CLOUD_NODE_PROCESSOR_ENABLED === 'true';
  const queueBindingsConfigured = Boolean(
    env.ACTIVITY_PARSING_QUEUE &&
    env.ACTIVITY_ENRICHMENT_QUEUE &&
    env.ACTIVITY_RANKING_QUEUE &&
    env.BACKGROUND_TASK_QUEUE &&
    env.IMAGE_PROCESSING_QUEUE &&
    env.STORAGE_QUEUE &&
    env.VIDEO_PROCESSING_QUEUE,
  );
  const rateLimitingRepository = new RateLimitingRepository(database);
  const fitRepository = new FitRepository(new ConsoleLogger());
  const activityRepository = new ActivityRepository(database);
  const uploadRepository = new UploadRepository(database);
  const activityUploads = new ActivityUploadService(uploadRepository, jobRepository);
  const mcpCredentialRepository = new McpCredentialRepository(database);
  const mcpOAuthRepository = new McpOAuthRepository(database);
  const mcpOperationRepository = new McpOperationRepository(database);
  const mcpPreferenceRepository = new McpPreferenceRepository(database);
  const socialRepository = new SocialRepository(database, env.KONDIS_DEMO_MEDIA_BASE_URL);
  const importProgressStore = new TakeoutRepository(database);
  // Videos need the ffmpeg helper and somewhere to keep them.
  const videos =
    selfHosted && storage && env.VIDEO_PROCESSOR ? createWorkerVideoProcessor(env.VIDEO_PROCESSOR) : undefined;

  const serviceDeps: BaseServiceDeps = {
    activityRepository,
    configRepository: config,
    cryptoRepository: workerCrypto,
    databaseRepository: transactions,
    eventRepository: workerEvents,
    fitRepository,
    gpxRepository: new GpxRepository(new ConsoleLogger()),
    jobRepository,
    liveActivityRepository: new LiveActivityRepository(database),
    logger: new ConsoleLogger(),
    mediaRepository,
    mcpPreferenceRepository,
    mediaBaseUrl: env.KONDIS_DEMO_MEDIA_BASE_URL,
    rateLimitingRepository,
    sessionRepository: authCredentialRepository,
    socialRepository,
    storageRepository: storage ?? ({} as never),
    takeoutRepository: importProgressStore,
    tcxRepository: new TcxRepository(new ConsoleLogger()),
    uploadRepository,
    userRepository,
    videoProcessing: Boolean(videos),
  };

  const auth = new AuthService(serviceDeps, {
    deleteExpired: mcpOAuthRepository.deleteExpired.bind(mcpOAuthRepository),
    deleteExpiredUploads: mcpOperationRepository.deleteExpiredUploads.bind(mcpOperationRepository),
  });
  const activities = new ActivityService(serviceDeps);
  const activityService = promiseService(activities);
  const apiKeyService = promiseService(new ApiKeyService(mcpCredentialRepository, transactions));
  const mcpOAuthService = promiseService(
    new McpOAuthService(mcpOAuthRepository, mcpCredentialRepository, transactions, env.KONDIS_MCP_PUBLIC_URL ?? ''),
  );
  const mcpOperationService = promiseService(
    new OperationService(mcpOperationRepository, transactions, activities, activityUploads, storage),
  );
  const mcpPreferenceService = promiseService(new McpPreferenceService(mcpPreferenceRepository));
  const activityQueryService = promiseService(new ActivityQueryService(serviceDeps));
  const uploads = storage ? new UploadService(serviceDeps, activityUploads) : undefined;
  const socialService = promiseService(new SocialService(serviceDeps));
  const liveActivityService = promiseService(new LiveService(serviceDeps));
  const strength = new StrengthService(serviceDeps, new StrengthRepository(database), new StrengthProgressRepository());
  const strengthService = promiseService(strength);
  const stravaRepository = new StravaRepository(env.STRAVA && createWorkerStravaFetch(env.STRAVA));
  // Strava exports read the activity's original file, and data exports write their parts to storage.
  const strava = storage
    ? new StravaService(serviceDeps, new StravaConnectionRepository(database), stravaRepository)
    : undefined;
  const exports = storage ? new ExportService(serviceDeps, new ExportRepository(database)) : undefined;
  const images = env.IMAGE_PROCESSOR && createWorkerImageProcessor(env.IMAGE_PROCESSOR);
  // Without the image helper, requests only stage pictures, which another server's jobs process.
  const imageProcessor = images ?? ({} as never);
  const activityVideos = new ActivityVideoService(serviceDeps, videos);
  const activityImages = storage && new ActivityImageService(serviceDeps, imageProcessor, activityVideos);
  const handlers =
    images && activityImages && uploads && strava && exports
      ? createJobHandlers(
          createJobHandlerRegistry({
            activityService: activities,
            activityImageService: activityImages,
            activityVideoService: activityVideos,
            authService: auth,
            exportService: exports,
            storageService: new StorageService(serviceDeps),
            stravaService: strava,
            strengthService: strength,
            uploadService: uploads,
            userService: new UserService(serviceDeps, images),
          }),
        )
      : createWorkerJobHandlers({
          authService: auth,
          activityService: activities,
          uploadService: uploads,
          strengthService: strength,
          stravaService: strava,
        });
  const jobs = new JobService(serviceDeps, handlers);
  const jobService = promiseService(jobs);
  const publisher = new CloudflareQueueRepository(workerQueueBindings(env));
  // The self-hosted server takes its jobs from the database, so a queue only has to be told that it has work.
  const wakes =
    selfHosted && queueBindingsConfigured
      ? new QueueWaker(options.wake ?? ((queue, delaySeconds) => publisher.wake(queue, delaySeconds)))
      : undefined;
  if (wakes) {
    jobRepository.onQueued = (queue, delaySeconds) => wakes.note(queue, delaySeconds);
  }
  const postgresJobService = new PostgresJobService(jobRepository, jobs.execute.bind(jobs), {
    hasHandler: jobs.hasHandler.bind(jobs),
    publisher,
    realtime: workerEvents,
    takeout: importProgressStore,
    uploads: uploadRepository,
    waker: wakes,
    logger: jobLogger,
  });

  return {
    close,
    database,
    selfHosted,
    rateLimitingRepository,
    authCredentialRepository,
    authService: promiseService(auth),
    apiKeyService,
    mcpOAuthService,
    mcpOperationService,
    mcpPreferenceService,
    activityService,
    activityUploadService: promiseService(activityUploads),
    activityRepository,
    activityQueryService,
    uploadRepository,
    fitRepository,
    socialService,
    liveActivityService,
    strengthService,
    stravaService: strava && promiseService(strava),
    jobService,
    postgresJobService,
    wakes,
    userRepository,
    config,
    cloudNodeProcessorEnabled,
    queueBindingsConfigured,
    realtimeEnabled: Boolean(realtime),
    realtime: workerEvents,
    storage,
    workerActivityImageService: activityImages && promiseService(activityImages),
    activityVideoService: videos ? promiseService(activityVideos) : undefined,
    workerUploadService: uploads && promiseService(uploads),
    workerUserService: storage && promiseService(new WorkerUserService(serviceDeps, imageProcessor)),
    exportService: exports && promiseService(exports),
    mediaRepository,
    demoMediaBaseUrl: env.KONDIS_DEMO_MEDIA_BASE_URL,
    jobAdmin: jobRepository,
    jobProducer: jobRepository,
  };
};

const toConfigValue = (value: boolean | string | undefined): string | undefined =>
  typeof value === 'boolean' ? String(value) : value;

export type WorkerInvocationComposition = ReturnType<typeof createWorkerInvocationComposition>;
