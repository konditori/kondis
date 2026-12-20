import { createDatabase } from 'src/db/database';
import { type PromiseService, promiseService, runEffect } from 'src/effect';
import { createJobHandlerRegistry } from 'src/job-handler.registry';
import { createJobHandlers } from 'src/jobs/job-handler';
import { ConsoleLogger, type LogLevel } from 'src/logger';
import { McpOAuthService } from 'src/mcp/oauth';
import { ActivityRepository } from 'src/repositories/activity.repository';
import { DatabaseRepository } from 'src/repositories/database.repository';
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
import { FileSystemStorageRepository } from 'src/repositories/node/filesystem-storage.repository';
import { createLocalVideoProcessor, localVideoProcessing } from 'src/repositories/node/local-video-processor';
import { NodeCryptoRepository } from 'src/repositories/node/node-crypto.repository';
import { PgBossJobRepository } from 'src/repositories/node/pgboss-job.repository';
import { PostgresRealtimeRepository } from 'src/repositories/node/postgres-realtime.repository';
import { sharpImageProcessor } from 'src/repositories/node/sharp-image-processor';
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
import type { BaseService, BaseServiceDeps } from 'src/services/base.service';
import { ExportService } from 'src/services/export.service';
import { JobService } from 'src/services/job.service';
import { LiveService } from 'src/services/live-activity.service';
import { McpPreferenceService } from 'src/services/mcp-preference.service';
import { OperationService } from 'src/services/operation.service';
import { ServerService } from 'src/services/server.service';
import { SocialService } from 'src/services/social.service';
import { StorageService } from 'src/services/storage.service';
import { StravaService } from 'src/services/strava.service';
import { StrengthService } from 'src/services/strength.service';
import { UploadService } from 'src/services/upload.service';
import { UserService } from 'src/services/user.service';

export type ApplicationRole = 'api' | 'worker';
type Class<T> = new (...args: never[]) => T;

export type CompositionOptions = {
  role: ApplicationRole;
  configRepository?: EnvConfigRepository;
  logLevels?: LogLevel[];
};

// Node composition owns the native and self-hosted repository implementations.
export const createApplicationComposition = ({
  role,
  configRepository = new EnvConfigRepository(),
  logLevels,
}: CompositionOptions) => {
  const consumeJobs = role === 'worker';
  const newLogger = (): ConsoleLogger => new ConsoleLogger({ logLevels });
  const database = createDatabase(configRepository.database);
  const activityRepository = new ActivityRepository(database);
  const mediaRepository = new MediaRepository(database);
  const authCredentialRepository = new SessionRepository(database);
  const cryptoRepository = new NodeCryptoRepository();
  const databaseRepository = new DatabaseRepository(database);
  const fitRepository = new FitRepository(newLogger());
  const gpxRepository = new GpxRepository(newLogger());
  const liveActivityRepository = new LiveActivityRepository(database);
  const rateLimitingRepository = new RateLimitingRepository(database);
  const socialRepository = new SocialRepository(database);
  const storageRepository = new FileSystemStorageRepository(configRepository, cryptoRepository);
  const tcxRepository = new TcxRepository(newLogger());
  const uploadRepository = new UploadRepository(database);
  const userRepository = new UserRepository(database);
  const eventRepository = new PostgresRealtimeRepository(
    database,
    configRepository,
    socialRepository,
    authCredentialRepository,
  );
  const jobRepository = new PgBossJobRepository(configRepository, consumeJobs, newLogger());
  const activityUploads = new ActivityUploadService(uploadRepository, jobRepository);
  const mcpCredentialRepository = new McpCredentialRepository(database);
  const mcpOAuthRepository = new McpOAuthRepository(database);
  const mcpOperationRepository = new McpOperationRepository(database);
  const mcpPreferenceRepository = new McpPreferenceRepository(database);

  const importProgressStore = new TakeoutRepository(database);
  const videoProcessing = localVideoProcessing();

  const serviceDeps: BaseServiceDeps = {
    activityRepository,
    configRepository,
    cryptoRepository,
    databaseRepository,
    eventRepository,
    fitRepository,
    gpxRepository,
    jobRepository,
    liveActivityRepository,
    logger: newLogger(),
    mediaRepository,
    mcpPreferenceRepository,
    rateLimitingRepository,
    sessionRepository: authCredentialRepository,
    socialRepository,
    storageRepository,
    takeoutRepository: importProgressStore,
    tcxRepository,
    uploadRepository,
    userRepository,
    videoProcessing,
  };

  const activities = new ActivityService(serviceDeps);
  const activityService = promiseService(activities);
  const activityQueryService = promiseService(new ActivityQueryService(serviceDeps));
  // Only the process that runs jobs converts videos; the API only needs to know that it can.
  const videoProcessor = videoProcessing && consumeJobs ? createLocalVideoProcessor() : undefined;
  const activityVideoService = new ActivityVideoService(serviceDeps, videoProcessor);
  const activityImageService = new ActivityImageService(serviceDeps, sharpImageProcessor, activityVideoService);
  const auth = new AuthService(serviceDeps, {
    deleteExpired: mcpOAuthRepository.deleteExpired.bind(mcpOAuthRepository),
    deleteExpiredUploads: mcpOperationRepository.deleteExpiredUploads.bind(mcpOperationRepository),
  });
  const apiKeyService = promiseService(new ApiKeyService(mcpCredentialRepository, databaseRepository));
  const mcpOAuthService = promiseService(
    new McpOAuthService(
      mcpOAuthRepository,
      mcpCredentialRepository,
      databaseRepository,
      configRepository.mcpPublicUrl ?? '',
    ),
  );
  const mcpOperationService = promiseService(
    new OperationService(mcpOperationRepository, databaseRepository, activities, activityUploads, storageRepository),
  );
  const mcpPreferenceService = promiseService(new McpPreferenceService(mcpPreferenceRepository));
  const liveActivityService = promiseService(new LiveService(serviceDeps));
  const strengthRepository = new StrengthRepository(database);
  const strength = new StrengthService(serviceDeps, strengthRepository, new StrengthProgressRepository());
  const strengthService = promiseService(strength);
  const strava = new StravaService(serviceDeps, new StravaConnectionRepository(database), new StravaRepository());
  const stravaService = promiseService(strava);
  const serverService = new ServerService();
  const socialService = promiseService(new SocialService(serviceDeps));
  const storageService = new StorageService(serviceDeps);
  const exports = new ExportService(serviceDeps, new ExportRepository(database));
  const exportService = promiseService(exports);
  const uploadService = new UploadService(serviceDeps, activityUploads);
  const userService = new UserService(serviceDeps, sharpImageProcessor);

  const jobs = new JobService(
    serviceDeps,
    createJobHandlers(
      createJobHandlerRegistry({
        activityService: activities,
        activityImageService,
        activityVideoService,
        authService: auth,
        exportService: exports,
        storageService,
        stravaService: strava,
        strengthService: strength,
        uploadService,
        userService,
      }),
    ),
  );
  const jobService = promiseService(jobs);
  const authService = promiseService(auth);
  const activityImagesApi = promiseService(activityImageService);
  const storageApi = promiseService(storageService);
  const uploadsApi = promiseService(uploadService);
  const usersApi = promiseService(userService);

  const namedInstances = {
    role,
    consumeJobs,
    database,
    configRepository,
    activityRepository,
    mediaRepository,
    authCredentialRepository,
    cryptoRepository,
    databaseRepository,
    eventRepository,
    fitRepository,
    gpxRepository,
    jobRepository,
    liveActivityRepository,
    rateLimitingRepository,
    socialRepository,
    storageRepository,
    tcxRepository,
    uploadRepository,
    mcpCredentialRepository,
    mcpOAuthRepository,
    mcpOperationRepository,
    mcpPreferenceRepository,
    userRepository,
    importProgressStore,
    activityService,
    activityUploadService: promiseService(activityUploads),
    activityImageService: activityImagesApi,
    // The routes are always there, so the API document is the same everywhere; capabilities say whether they work.
    activityVideoService: promiseService(activityVideoService),
    videoProcessing,
    authService,
    exportService,
    apiKeyService,
    mcpOAuthService,
    mcpOperationService,
    mcpPreferenceService,
    jobService,
    activityQueryService,
    liveActivityService,
    serverService,
    socialService,
    strengthRepository,
    strengthService,
    stravaService,
    storageService: storageApi,
    uploadService: uploadsApi,
    userService: usersApi,
  };
  const instances = new Map<Class<unknown>, unknown>([
    [EnvConfigRepository, configRepository],
    [ActivityRepository, activityRepository],
    [MediaRepository, mediaRepository],
    [SessionRepository, authCredentialRepository],
    [NodeCryptoRepository, cryptoRepository],
    [DatabaseRepository, databaseRepository],
    [PostgresRealtimeRepository, eventRepository],
    [FitRepository, fitRepository],
    [GpxRepository, gpxRepository],
    [PgBossJobRepository, jobRepository],
    [LiveActivityRepository, liveActivityRepository],
    [RateLimitingRepository, rateLimitingRepository],
    [SocialRepository, socialRepository],
    [FileSystemStorageRepository, storageRepository],
    [TcxRepository, tcxRepository],
    [UploadRepository, uploadRepository],
    [UserRepository, userRepository],
    [TakeoutRepository, importProgressStore],
    [ActivityService, activityService],
    [ActivityImageService, activityImagesApi],
    [AuthService, authService],
    [JobService, jobService],
    [LiveService, liveActivityService],
    [ServerService, serverService],
    [SocialService, socialService],
    [StrengthRepository, strengthRepository],
    [StrengthService, strengthService],
    [ExportService, exportService],
    [StorageService, storageApi],
    [UploadService, uploadsApi],
    [UserService, usersApi],
  ]);

  let initialization: Promise<void> | undefined;
  let shutdown: Promise<void> | undefined;

  return {
    ...namedInstances,
    get<T>(type: Class<T>): T extends BaseService | ActivityService ? PromiseService<T> : T {
      const instance = instances.get(type);
      if (!instance) {
        throw new Error(`No composed instance for ${type.name}`);
      }
      return instance as T extends BaseService | ActivityService ? PromiseService<T> : T;
    },
    initialize(): Promise<void> {
      initialization ??= consumeJobs
        ? jobRepository.startWorkers((item) => runEffect(jobs.execute(item)))
        : Promise.resolve();
      return initialization;
    },
    close(): Promise<void> {
      shutdown ??= (async () => {
        try {
          await jobRepository.stop();
        } finally {
          videoProcessor?.close();
          try {
            await eventRepository.stop();
          } finally {
            await database.destroy();
          }
        }
      })();
      return shutdown;
    },
  };
};

export type ApplicationComposition = ReturnType<typeof createApplicationComposition>;
