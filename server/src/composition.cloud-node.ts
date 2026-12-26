import type { RealtimeRepository } from 'src/contracts/realtime.repository';
import { createDatabase } from 'src/db/database';
import { promiseService, type PromiseService } from 'src/effect';
import { createJobHandlerRegistry } from 'src/job-handler.registry';
import { createJobHandlers } from 'src/jobs/job-handler';
import { ConsoleLogger, type LogLevel } from 'src/logger';
import { ActivityRepository } from 'src/repositories/activity.repository';
import { DatabaseRepository } from 'src/repositories/database.repository';
import { EnvConfigRepository } from 'src/repositories/env-config.repository';
import { ExportRepository } from 'src/repositories/export.repository';
import { FitRepository } from 'src/repositories/fit.repository';
import { GpxRepository } from 'src/repositories/gpx.repository';
import { HttpRealtimeRepository } from 'src/repositories/http-realtime.repository';
import { LiveActivityRepository } from 'src/repositories/live-activity.repository';
import { McpPreferenceRepository } from 'src/repositories/mcp-preference.repository';
import { MediaRepository } from 'src/repositories/media.repository';
import { FileSystemStorageRepository } from 'src/repositories/node/filesystem-storage.repository';
import { createLocalVideoProcessor, localVideoProcessing } from 'src/repositories/node/local-video-processor';
import { NodeCryptoRepository } from 'src/repositories/node/node-crypto.repository';
import { PostgresRealtimeRepository } from 'src/repositories/node/postgres-realtime.repository';
import { sharpImageProcessor } from 'src/repositories/node/sharp-image-processor';
import { PostgresJobRepository } from 'src/repositories/postgres-job.repository';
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
import { ActivityUploadService } from 'src/services/activity-upload.service';
import { ActivityVideoService } from 'src/services/activity-video.service';
import { ActivityService } from 'src/services/activity.service';
import { AuthService } from 'src/services/auth.service';
import type { BaseServiceDeps } from 'src/services/base.service';
import { CloudNodeStorageService } from 'src/services/cloud-node-storage.service';
import { ExportService } from 'src/services/export.service';
import { JobService } from 'src/services/job.service';
import { PostgresJobService } from 'src/services/postgres-job.service';
import { StravaService } from 'src/services/strava.service';
import { StrengthService } from 'src/services/strength.service';
import { UploadService } from 'src/services/upload.service';
import { UserService } from 'src/services/user.service';

export type CloudNodeProcessorOptions = {
  configRepository?: EnvConfigRepository;
  logLevels?: LogLevel[];
  realtime?: RealtimeRepository;
};

export const createCloudNodeProcessorComposition = ({
  configRepository = new EnvConfigRepository(),
  logLevels,
  realtime,
}: CloudNodeProcessorOptions = {}) => {
  // The repositories name the logger they are given, so each one gets its own.
  const newLogger = (): ConsoleLogger => new ConsoleLogger({ logLevels });
  const database = createDatabase(configRepository.database);
  const jobRepository = new PostgresJobRepository(database);
  const cryptoRepository = new NodeCryptoRepository();
  const activityRepository = new ActivityRepository(database);
  const mediaRepository = new MediaRepository(database);
  const sessionRepository = new SessionRepository(database);
  const databaseRepository = new DatabaseRepository(database);
  const fitRepository = new FitRepository(newLogger());
  const gpxRepository = new GpxRepository(newLogger());
  const rateLimitingRepository = new RateLimitingRepository(database);
  const socialRepository = new SocialRepository(database);
  const storageRepository = new FileSystemStorageRepository(configRepository, cryptoRepository);
  const tcxRepository = new TcxRepository(newLogger());
  const uploadRepository = new UploadRepository(database);
  const activityUploads = new ActivityUploadService(uploadRepository, jobRepository);
  const userRepository = new UserRepository(database);
  const eventRepository =
    realtime ?? createCloudNodeRealtimePublisher(database, configRepository, socialRepository, sessionRepository);
  const importProgressStore = new TakeoutRepository(database);
  const videoProcessor = localVideoProcessing() ? createLocalVideoProcessor() : undefined;

  const serviceDeps: BaseServiceDeps = {
    activityRepository,
    configRepository,
    cryptoRepository,
    databaseRepository,
    eventRepository,
    fitRepository,
    gpxRepository,
    jobRepository,
    liveActivityRepository: new LiveActivityRepository(database),
    logger: newLogger(),
    mediaRepository,
    mcpPreferenceRepository: new McpPreferenceRepository(database),
    rateLimitingRepository,
    sessionRepository,
    socialRepository,
    storageRepository,
    takeoutRepository: importProgressStore,
    tcxRepository,
    uploadRepository,
    userRepository,
    videoProcessing: Boolean(videoProcessor),
  };

  const activities = new ActivityService(serviceDeps);
  const strengthService = new StrengthService(
    serviceDeps,
    new StrengthRepository(database),
    new StrengthProgressRepository(),
  );
  const activityVideoService = new ActivityVideoService(serviceDeps, videoProcessor);
  const activityImageService = new ActivityImageService(serviceDeps, sharpImageProcessor, activityVideoService);
  const auth = new AuthService(serviceDeps);
  const storageService = new CloudNodeStorageService(serviceDeps);
  const uploadService = new UploadService(serviceDeps, activityUploads);
  const userService = new UserService(serviceDeps, sharpImageProcessor);
  const descriptors = createJobHandlerRegistry({
    activityService: activities,
    activityImageService,
    activityVideoService,
    authService: auth,
    exportService: new ExportService(serviceDeps, new ExportRepository(database)),
    storageService,
    stravaService: new StravaService(serviceDeps, new StravaConnectionRepository(database), new StravaRepository()),
    strengthService,
    uploadService,
    userService,
  });
  const consumers = configRepository.demoMode ? (['node', 'worker'] as const) : (['node'] as const);
  const jobs = new JobService(serviceDeps, createJobHandlers(descriptors, consumers));
  const postgresJobService = promiseService(
    new PostgresJobService(jobRepository, jobs.execute.bind(jobs), {
      hasHandler: jobs.hasHandler.bind(jobs),
      consumers,
      logger: newLogger().withContext(PostgresJobService.name),
      realtime: eventRepository,
      takeout: importProgressStore,
      uploads: uploadRepository,
    }),
  );
  let closePromise: Promise<void> | undefined;

  return {
    database,
    jobService: promiseService(jobs),
    realtime: eventRepository,
    postgresJobService,
    initialize: () => postgresJobService.start(),
    drainJobs: (...queues: Parameters<PromiseService<PostgresJobService>['drain']>) =>
      postgresJobService.drain(...queues),
    close: () => {
      closePromise ??= (async () => {
        try {
          await postgresJobService.stop();
        } finally {
          videoProcessor?.close();
          try {
            await (eventRepository instanceof PostgresRealtimeRepository ? eventRepository.stop() : undefined);
          } finally {
            await database.destroy();
          }
        }
      })();
      return closePromise;
    },
  };
};

const createCloudNodeRealtimePublisher = (
  database: ReturnType<typeof createDatabase>,
  config: EnvConfigRepository,
  social: SocialRepository,
  credentials: SessionRepository,
): RealtimeRepository => {
  const url = process.env.KONDIS_REALTIME_PUBLISH_URL;
  const token = process.env.KONDIS_REALTIME_PUBLISH_TOKEN;
  return url && token
    ? new HttpRealtimeRepository(url, token)
    : new PostgresRealtimeRepository(database, config, social, credentials);
};

export type CloudNodeProcessorComposition = ReturnType<typeof createCloudNodeProcessorComposition>;
