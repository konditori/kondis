import type { Effect } from 'effect';
import type { ConfigRepository } from 'src/contracts/config.repository';
import type { CryptoRepository } from 'src/contracts/crypto.repository';
import type { JobRepository } from 'src/contracts/job.repository';
import type { ArgsOf, EmitEvent, RealtimeRepository } from 'src/contracts/realtime.repository';
import type { StorageRepository } from 'src/contracts/storage.repository';
import type { TransactionRepository } from 'src/contracts/transaction.repository';
import { effectRepository, type EffectRepository } from 'src/effect';
import type { InfrastructureError } from 'src/errors';
import { ConsoleLogger } from 'src/logger';
import type { ActivityRepository } from 'src/repositories/activity.repository';
import type { FitRepository } from 'src/repositories/fit.repository';
import type { GpxRepository } from 'src/repositories/gpx.repository';
import type { LiveActivityRepository } from 'src/repositories/live-activity.repository';
import type { McpPreferenceRepository } from 'src/repositories/mcp-preference.repository';
import type { MediaRepository } from 'src/repositories/media.repository';
import type { RateLimitingRepository } from 'src/repositories/rate-limiting.repository';
import type { SessionRepository } from 'src/repositories/session.repository';
import type { SocialRepository } from 'src/repositories/social.repository';
import type { TakeoutRepository } from 'src/repositories/takeout.repository';
import type { TcxRepository } from 'src/repositories/tcx.repository';
import type { UploadRepository } from 'src/repositories/upload.repository';
import type { UserRepository } from 'src/repositories/user.repository';

/**
Storage members that only compute paths and stay synchronous.
*/
export const STORAGE_PATH_METHODS = [
  'buildPath',
  'buildTemporaryPath',
  'buildUserAvatarPath',
  'buildImagePath',
  'reference',
] as const satisfies readonly (keyof StorageRepository)[];
export type StoragePathMethod = (typeof STORAGE_PATH_METHODS)[number];

/**
The Effect view of the realtime repository; `emit` keeps its per-event argument types.
*/
export type RealtimeEffects = {
  emit<T extends EmitEvent>(event: T, ...args: ArgsOf<T>): Effect.Effect<void, InfrastructureError>;
};

export type BaseServiceDeps = {
  activityRepository: ActivityRepository;
  configRepository: ConfigRepository;
  cryptoRepository: CryptoRepository;
  databaseRepository: TransactionRepository;
  eventRepository: RealtimeRepository;
  fitRepository: FitRepository;
  gpxRepository: GpxRepository;
  jobRepository: JobRepository;
  liveActivityRepository: LiveActivityRepository;
  logger: ConsoleLogger;
  mediaRepository: MediaRepository;
  mcpPreferenceRepository: McpPreferenceRepository;
  mediaBaseUrl?: string;
  rateLimitingRepository: RateLimitingRepository;
  sessionRepository: SessionRepository;
  socialRepository: SocialRepository;
  storageRepository: StorageRepository;
  takeoutRepository: TakeoutRepository;
  tcxRepository: TcxRepository;
  uploadRepository: UploadRepository;
  userRepository: UserRepository;
};

export class BaseService {
  protected readonly activityRepository: EffectRepository<ActivityRepository>;
  protected readonly configRepository: ConfigRepository;
  protected readonly cryptoRepository: EffectRepository<CryptoRepository, 'randomToken' | 'safeEqual' | 'uuid'>;
  protected readonly databaseRepository: TransactionRepository;
  protected readonly eventRepository: RealtimeEffects;
  protected readonly fitRepository: FitRepository;
  protected readonly gpxRepository: GpxRepository;
  protected readonly jobRepository: EffectRepository<JobRepository>;
  protected readonly liveActivityRepository: EffectRepository<LiveActivityRepository>;
  protected readonly logger: ConsoleLogger;
  protected readonly mediaRepository: EffectRepository<MediaRepository>;
  protected readonly mcpPreferenceRepository: EffectRepository<McpPreferenceRepository>;
  protected readonly mediaBaseUrl?: string;
  protected readonly rateLimitingRepository: EffectRepository<RateLimitingRepository>;
  protected readonly sessionRepository: EffectRepository<SessionRepository>;
  protected readonly socialRepository: EffectRepository<SocialRepository>;
  protected readonly storageRepository: EffectRepository<StorageRepository, StoragePathMethod>;
  protected readonly takeoutRepository: EffectRepository<TakeoutRepository>;
  protected readonly tcxRepository: TcxRepository;
  protected readonly uploadRepository: EffectRepository<UploadRepository>;
  protected readonly userRepository: EffectRepository<UserRepository>;

  constructor(deps: BaseServiceDeps) {
    this.activityRepository = effectRepository(deps.activityRepository);
    this.configRepository = deps.configRepository;
    this.cryptoRepository = effectRepository(deps.cryptoRepository, { sync: ['randomToken', 'safeEqual', 'uuid'] });
    this.databaseRepository = deps.databaseRepository;
    this.eventRepository = effectRepository(deps.eventRepository) as unknown as RealtimeEffects;
    this.fitRepository = deps.fitRepository;
    this.gpxRepository = deps.gpxRepository;
    this.jobRepository = effectRepository(deps.jobRepository);
    this.liveActivityRepository = effectRepository(deps.liveActivityRepository);
    this.mediaRepository = effectRepository(deps.mediaRepository);
    this.mcpPreferenceRepository = effectRepository(deps.mcpPreferenceRepository);
    this.mediaBaseUrl = deps.mediaBaseUrl;
    this.rateLimitingRepository = effectRepository(deps.rateLimitingRepository);
    this.sessionRepository = effectRepository(deps.sessionRepository);
    this.socialRepository = effectRepository(deps.socialRepository);
    this.storageRepository = effectRepository(deps.storageRepository, { sync: STORAGE_PATH_METHODS });
    this.takeoutRepository = effectRepository(deps.takeoutRepository);
    this.tcxRepository = deps.tcxRepository;
    this.uploadRepository = effectRepository(deps.uploadRepository);
    this.userRepository = effectRepository(deps.userRepository);
    this.logger = deps.logger.withContext(this.constructor.name);
  }
}
