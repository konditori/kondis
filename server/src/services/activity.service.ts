import { Effect, type Cause } from 'effect';
import { ACTIVITY_TAG_IDS, ACTIVITY_TYPES, CYCLING_BEST_EFFORTS, RUNNING_BEST_EFFORTS } from 'src/constants';
import { inTransaction } from 'src/contracts/transaction.repository';
import type { ActivityImageFile, Upload } from 'src/db/schema';
import {
  type ActivityDetailDto,
  type ActivityDetailQueryDto,
  type DirectActivityCreateDto,
} from 'src/dtos/activity.dto';
import { effectRepository, squashCause, type EffectRepository } from 'src/effect';
import {
  ActivityMapType,
  ActivityType,
  BestEffortGroup,
  JobName,
  JobStatus,
  StreamType,
  TakeoutImportItemTerminalStatus,
} from 'src/enum';
import { BadRequestError, ConflictError, JobError, NotFoundError, type AppError } from 'src/errors';
import { ActivityRepository } from 'src/repositories/activity.repository';
import { Timestamp } from 'src/schema/decorators';
import { ActivityFileReader } from 'src/services/activity-file-reader';
import type { BaseServiceDeps, RealtimeEffects } from 'src/services/base.service';
import { STRENGTH_CHECKSUM_PREFIX } from 'src/strength/types';
import {
  ActivityListRecord,
  ActivityMetrics,
  ActivityStreamInput,
  ActivityTag,
  BestEffortType,
  CreateActivityInput,
  FitMessages,
  FitRecordMesg,
  KondisTransaction,
  ParsedActivity,
  ParsedActivityStructure,
  UpdateActivityInput,
} from 'src/types';
import { IBestEffortRankBatch, JobItem, JobOf } from 'src/types/jobs';
import { getActivityTypeSettings } from 'src/utils/activity';
import {
  ANALYSIS_STREAMS,
  buildActivityAnalysis,
  buildRoute,
  ROUTE_STREAMS,
  SPLIT_AND_PROFILE_STREAMS,
} from 'src/utils/activity-details';
import { mediaFileUrl, toActivityMediaDto, uploadChunkPaths, type ActivityMedia } from 'src/utils/activity-media';
import {
  directActivityRows,
  toActivityDto,
  validateActivityTags,
  type DirectActivitySource,
} from 'src/utils/direct-activity';
import { parseFitMessages } from 'src/utils/fit';
import { publicMediaUrl } from 'src/utils/media';
import { toSocialUser } from 'src/utils/social-user';
import { z } from 'zod';

const QUEUE_ALL_PAGE_SIZE = 1000;
// Ranking a user's best efforts rewrites every effort that moved, which is most of them once an import adds a few
// activities. While more best efforts are on their way the ranking is put off, so an import of a thousand
// activities ranks a handful of times instead of a thousand, yet no longer than this apart. Where a delayed job
// would only start at the next sweep of the queues, the ranking is not put off.
const RANK_DEFER_SECONDS = 3;
const RANK_MAX_DEFER_MS = 60_000;
// How long an activity somebody just sent waits for its ranks beside those of an import. Each ranking can move every
// effort of its owner, so all that come in this time share one.
const RANK_PROMPT_DEFER_MS = 3000;
// How many activities one run matches with others on the same route. It holds up other route matching until it ends.
const ROUTE_MATCH_BATCH = 100;
// Ranking and route matching both cost about as much for many activities as for one. For the activities of an import
// they start this long after the activity is stored, so that each run finds a few seconds' worth of them waiting.
const IMPORT_ANALYSIS_DEFER_SECONDS = 3;
// The source of an activity without a file in a Kondis takeout: the id it had in the account it came from.
const KONDIS_SOURCE = /^kondis:([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})$/i;
// The jobs that end in new best efforts.
const BEST_EFFORT_PIPELINE = [
  JobName.TakeoutArchiveExtract,
  JobName.ActivityUpload,
  JobName.ActivityParse,
  JobName.ActivityManualCreate,
  JobName.ActivityMetricCompute,
  JobName.ActivityBestEffortCompute,
];

// After a large import a ranking run tells clients about hundreds of activities. It reads this many at a time, and
// sends the events of a few of them at once.
const RANK_EVENT_PAGE = 50;
const RANK_EVENT_CONCURRENCY = 2;
const mergeRankRequests = (requests: JobOf<JobName.ActivityBestEffortRank>[], now: number): IBestEffortRankBatch => {
  const activityIds = new Set<string>();
  const userIds = new Set<string>();
  let everyone = false;
  // A request from an older version does not say, and then everything is ranked.
  let onlyAdded = true;
  let since = now;
  for (const { id, userId, added, batch } of requests) {
    if (batch) {
      for (const activityId of batch.activityIds) {
        activityIds.add(activityId);
      }
      for (const batchUserId of batch.userIds ?? []) {
        userIds.add(batchUserId);
      }
      everyone ||= batch.userIds === null;
      onlyAdded &&= batch.onlyAdded === true;
      since = Math.min(since, batch.since);
      continue;
    }
    onlyAdded &&= added === true && id !== undefined;
    if (id) {
      activityIds.add(id);
    }
    if (userId) {
      userIds.add(userId);
    } else {
      everyone = true;
    }
  }
  return { activityIds: [...activityIds], userIds: everyone ? null : [...userIds], since, onlyAdded };
};
const isPrompt = ({ prompt, batch }: JobOf<JobName.ActivityBestEffortRank>): boolean =>
  (batch ? batch.prompt : prompt) === true;
const encodeCursor = (value: string): string =>
  btoa(value).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const decodeCursor = (value: string): string => atob(value.replaceAll('-', '+').replaceAll('_', '/'));
export type BestEffortSport = 'run' | 'ride';

const BEST_EFFORT_SPORTS = {
  run: ACTIVITY_TYPES.filter(({ bestEffortGroup }) => bestEffortGroup === BestEffortGroup.Run).map(
    ({ type }) => type as ActivityType,
  ),
  ride: ACTIVITY_TYPES.filter(({ bestEffortGroup }) => bestEffortGroup === BestEffortGroup.Ride).map(
    ({ type }) => type as ActivityType,
  ),
} satisfies Record<BestEffortSport, readonly ActivityType[]>;
const SPORT_BEST_EFFORTS = { run: RUNNING_BEST_EFFORTS, ride: CYCLING_BEST_EFFORTS };
const CYCLING_ANALYSIS_SPORTS: ReadonlySet<ActivityType> = new Set([
  ...BEST_EFFORT_SPORTS.ride,
  ActivityType.EBikeRide,
  ActivityType.EMountainBikeRide,
]);
const BEST_EFFORT_DEFINITIONS = new Map(
  [...RUNNING_BEST_EFFORTS, ...CYCLING_BEST_EFFORTS].map((definition) => [definition.type, definition]),
);
// Materialize once at module load; TypeScript's configured lib does not expose Iterator#toArray yet.
// eslint-disable-next-line unicorn/prefer-iterator-to-array
const DETAIL_BEST_EFFORT_DEFINITIONS = [...BEST_EFFORT_DEFINITIONS.values()].filter(
  (definition) =>
    'distance' in definition ||
    definition.type === 'longest_ride' ||
    definition.type === 'biggest_climb' ||
    definition.type === 'elevation_gain' ||
    definition.type.startsWith('power_'),
);

export type ActivityServiceDeps = Pick<
  BaseServiceDeps,
  | 'activityRepository'
  | 'databaseRepository'
  | 'eventRepository'
  | 'jobRepository'
  | 'logger'
  | 'mediaBaseUrl'
  | 'mediaRepository'
  | 'socialRepository'
  | 'takeoutRepository'
  | 'uploadRepository'
>;

export class ActivityService {
  protected readonly activityRepository: EffectRepository<BaseServiceDeps['activityRepository']>;
  protected readonly databaseRepository: BaseServiceDeps['databaseRepository'];
  protected readonly eventRepository: RealtimeEffects;
  protected readonly jobRepository: EffectRepository<BaseServiceDeps['jobRepository'], 'startsDelayedJobsOnTime'>;
  protected readonly logger: BaseServiceDeps['logger'];
  protected readonly mediaBaseUrl?: BaseServiceDeps['mediaBaseUrl'];
  protected readonly mediaRepository: EffectRepository<BaseServiceDeps['mediaRepository']>;
  protected readonly socialRepository: EffectRepository<BaseServiceDeps['socialRepository']>;
  protected readonly takeoutRepository: EffectRepository<BaseServiceDeps['takeoutRepository']>;
  protected readonly uploadRepository: EffectRepository<BaseServiceDeps['uploadRepository']>;
  private readonly activityFiles: ActivityFileReader;

  constructor(deps: ActivityServiceDeps & ConstructorParameters<typeof ActivityFileReader>[0]) {
    this.activityRepository = effectRepository(deps.activityRepository);
    this.databaseRepository = deps.databaseRepository;
    this.eventRepository = effectRepository(deps.eventRepository) as unknown as RealtimeEffects;
    this.jobRepository = effectRepository(deps.jobRepository, { sync: ['startsDelayedJobsOnTime'] });
    this.logger = deps.logger.withContext(this.constructor.name);
    this.mediaBaseUrl = deps.mediaBaseUrl;
    this.mediaRepository = effectRepository(deps.mediaRepository);
    this.socialRepository = effectRepository(deps.socialRepository);
    this.takeoutRepository = effectRepository(deps.takeoutRepository);
    this.uploadRepository = effectRepository(deps.uploadRepository);
    this.activityFiles = new ActivityFileReader(deps);
  }
  handleActivityParse({
    id,
    force,
    activityName,
    activityDescription,
    activitySport,
    activityTags,
    takeoutImportId,
    takeoutItemKey,
    images,
  }: JobOf<JobName.ActivityParse>): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      const upload = yield* this.uploadRepository.getById(id);
      if (!upload) {
        this.logger.warn(`Skipping parse of upload ${id}: no longer exists`);
        return JobStatus.Skipped;
      }

      const existing = yield* this.activityRepository.getByUploadId(id);
      if (existing && force) {
        return yield* this.reparse(existing.id, upload);
      }
      if (existing) {
        const pendingJobs: JobItem[] = [];
        if (existing.metrics_computed_at === null) {
          pendingJobs.push({ name: JobName.ActivityMetricCompute, data: { id: existing.id } });
        } else if (existing.best_efforts_computed_at === null) {
          pendingJobs.push({ name: JobName.ActivityBestEffortCompute, data: { id: existing.id } });
        }
        if (existing.route_matches_computed_at === null) {
          pendingJobs.push({ name: JobName.ActivityRouteMatchCompute, data: { id: existing.id } });
        }
        if (pendingJobs.length > 0) {
          yield* this.jobRepository.queueAll(pendingJobs);
        }
        yield* this.uploadRepository.setStatus(id, 'parsed');
        if (images?.length) {
          yield* this.jobRepository.queue({
            name: JobName.ActivityImageAttach,
            data: { uploadId: upload.id, images },
          });
        }
        if (takeoutImportId && takeoutItemKey) {
          yield* this.takeoutRepository.completeItem(
            takeoutImportId,
            takeoutItemKey,
            TakeoutImportItemTerminalStatus.Completed,
          );
        }
        return JobStatus.Skipped;
      }

      yield* Effect.gen(this, function* () {
        const contents = yield* this.activityFiles.read(upload.storage_path);
        const messages = yield* this.activityFiles.decode(upload.storage_path, contents);
        // The metrics are worked out from the same streams and laps the activity is stored with.
        const metrics = parseFitMessages(messages);
        const parsed: ParsedActivityStructure = metrics;
        const activityId = yield* inTransaction(this.databaseRepository, (trx) =>
          Effect.gen(this, function* () {
            const createdId = yield* this.activityRepository.create(
              {
                ...this.toCreateInput(
                  id,
                  parsed,
                  upload.user_id,
                  activityName,
                  activityDescription,
                  activitySport,
                  activityTags,
                ),
                metrics: this.toMetrics(metrics),
                completesUpload: true,
              },
              trx,
            );
            yield* this.queueAnalysis(createdId, upload.user_id, trx, takeoutImportId !== undefined);
            if (images?.length) {
              yield* this.jobRepository.queue(
                { name: JobName.ActivityImageAttach, data: { uploadId: id, images } },
                { transaction: trx },
              );
            }
            return createdId;
          }),
        );

        const activity = yield* this.activityRepository.getByUploadId(id);
        if (!activity) {
          return yield* Effect.fail(
            new JobError({ message: `Activity ${activityId} disappeared immediately after it was created` }),
          );
        }
        yield* this.eventRepository.emit('ActivityCreate', toActivityDto(activity, upload.original_name));
        if (takeoutImportId && takeoutItemKey) {
          yield* this.takeoutRepository.completeItem(
            takeoutImportId,
            takeoutItemKey,
            TakeoutImportItemTerminalStatus.Completed,
          );
        }
        this.logger.log(`Parsed upload ${id} into activity ${activityId} (${activitySport ?? parsed.sport})`);
      }).pipe(
        Effect.catchAllCause((cause) =>
          Effect.gen(this, function* () {
            const error = squashCause(cause);
            const message = error instanceof Error ? error.message : String(error);

            yield* this.uploadRepository.setStatus(id, 'failed', message);
            if (takeoutImportId && takeoutItemKey) {
              yield* this.takeoutRepository.completeItem(
                takeoutImportId,
                takeoutItemKey,
                TakeoutImportItemTerminalStatus.Failed,
                message,
              );
            }
            return yield* Effect.failCause(cause);
          }),
        ),
      );
      return JobStatus.Success;
    });
  }

  /**
  Reads an activity's file again and replaces what the activity got from it. The file is read and decoded before
  anything is written, so a file that is missing or unreadable leaves the activity as it is. What a user can edit
  stays, because nothing tells an edited name, sport or start time from the file's own.
  */
  private reparse(activityId: string, upload: Upload): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      const contents = yield* this.activityFiles.read(upload.storage_path);
      const parsed = yield* this.activityFiles.compute(upload.storage_path, contents);
      const replaced = yield* inTransaction(this.databaseRepository, (trx) =>
        Effect.gen(this, function* () {
          const current = yield* this.activityRepository.getByIdForUpdate(activityId, undefined, trx);
          if (!current) {
            return false;
          }
          yield* this.activityRepository.replaceRecording(
            activityId,
            {
              sport: current.sport,
              timezoneOffsetMinutes: parsed.timezoneOffset,
              ...this.toStreamsAndLaps(parsed),
              metrics: this.toMetrics(parsed),
            },
            trx,
          );
          // Not marked as added: the efforts that went away may be of types that the new ones are not.
          yield* this.jobRepository.queueAll(
            [
              { name: JobName.ActivityBestEffortRank, data: { id: activityId, userId: current.user_id } },
              { name: JobName.ActivityRouteMatchCompute, data: { id: activityId } },
            ],
            { transaction: trx },
          );
          return true;
        }),
      );
      if (!replaced) {
        this.logger.warn(`Skipping reparse of activity ${activityId}: no longer exists`);
        return JobStatus.Skipped;
      }

      const updated = yield* this.activityRepository.getById(activityId);
      if (updated) {
        yield* this.eventRepository.emit('ActivityUpdate', toActivityDto(updated));
      }
      this.logger.log(`Parsed upload ${upload.id} into activity ${activityId} again`);
      return JobStatus.Success;
    });
  }

  handleActivityManualCreate(job: JobOf<JobName.ActivityManualCreate>): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      if (!job.userId) {
        return yield* Effect.fail(new JobError({ message: 'Manual activity job has no owner' }));
      }
      const userId = job.userId;
      // Strava ids are bare numbers; other sources (a Kondis takeout) name themselves, as in `kondis:<id>`.
      const source = job.sourceId?.includes(':') ? job.sourceId.slice(0, job.sourceId.indexOf(':')) : 'strava';
      const manualChecksum = job.sourceId
        ? source === 'strava'
          ? `strava:${job.sourceId}`
          : job.sourceId
        : `manual:${job.id}`;
      // Imported into the account it came from, that activity may still be there.
      const ownId = job.sourceId ? KONDIS_SOURCE.exec(job.sourceId)?.[1] : undefined;
      const existing =
        (yield* this.uploadRepository.getByChecksum(manualChecksum, userId)) ??
        (ownId ? yield* this.uploadRepository.getByActivityId(ownId, userId) : undefined);
      const legacyExisting =
        !existing && job.sourceId
          ? yield* this.uploadRepository.hasManualActivity(
              { startedAt: new Date(job.startedAt), sport: job.activitySport, elapsedTime: job.elapsedTime },
              userId,
            )
          : false;
      const { images, takeoutImportId, takeoutItemKey } = job;
      if (existing || legacyExisting) {
        if (existing && images?.length) {
          yield* this.jobRepository.queue({
            name: JobName.ActivityImageAttach,
            data: { uploadId: existing.id, images },
          });
        }
        if (takeoutImportId && takeoutItemKey) {
          yield* this.takeoutRepository.completeItem(
            takeoutImportId,
            takeoutItemKey,
            TakeoutImportItemTerminalStatus.Duplicate,
          );
        }
        return JobStatus.Skipped;
      }

      const movingTime = job.movingTime ?? null;
      const distance = job.distance ?? null;
      const avgSpeed =
        job.avgSpeed ??
        (distance !== null && (movingTime ?? job.elapsedTime) > 0 ? distance / (movingTime ?? job.elapsedTime) : null);
      const createdId = yield* inTransaction(this.databaseRepository, (trx) =>
        Effect.gen(this, function* () {
          yield* this.uploadRepository.create(
            {
              id: job.id,
              checksum: manualChecksum,
              original_name: source === 'kondis' ? 'Kondis manual activity' : 'Strava manual activity',
              byte_size: 0,
              storage_path: '',
              user_id: userId,
              status: 'parsed',
            },
            trx,
          );
          const id = yield* this.activityRepository.create(
            {
              activity: {
                id: job.id,
                upload_id: job.id,
                user_id: userId,
                sport: job.activitySport,
                name: job.activityName ?? null,
                description: job.activityDescription ?? null,
                tags: job.activityTags ?? [],
                started_at: new Date(job.startedAt),
                timezone_offset_minutes: null,
              },
              streams: [],
              laps: [],
              metrics: {
                elapsed_time: job.elapsedTime,
                moving_time: movingTime,
                distance,
                elevation_gain: job.elevationGain ?? null,
                elevation_loss: job.elevationLoss ?? null,
                avg_speed: avgSpeed,
                max_speed: job.maxSpeed ?? null,
                avg_hr: job.avgHr ?? null,
                max_hr: job.maxHr ?? null,
                avg_cadence: null,
                max_cadence: null,
                avg_power: null,
                max_power: null,
                normalized_power: null,
                calories: job.calories ?? null,
              },
            },
            trx,
          );
          yield* this.jobRepository.queue(
            { name: JobName.ActivityBestEffortRank, data: { id, userId, added: true } },
            { transaction: trx, delaySeconds: this.analysisDelay(takeoutImportId !== undefined) },
          );
          if (job.images?.length) {
            yield* this.jobRepository.queue(
              { name: JobName.ActivityImageAttach, data: { uploadId: job.id, images: job.images } },
              { transaction: trx },
            );
          }
          return id;
        }),
      );
      const activity = yield* this.activityRepository.getById(createdId);
      if (activity) {
        yield* this.eventRepository.emit('ActivityCreate', toActivityDto(activity));
      }
      if (takeoutImportId && takeoutItemKey) {
        yield* this.takeoutRepository.completeItem(
          takeoutImportId,
          takeoutItemKey,
          TakeoutImportItemTerminalStatus.Completed,
        );
      }
      return JobStatus.Success;
    });
  }

  createDirectActivity(userId: string, input: DirectActivityCreateDto) {
    return Effect.gen(this, function* () {
      const activityId = yield* inTransaction(this.databaseRepository, (trx) =>
        this.createDirectActivityInTransaction(userId, input, trx),
      );
      const activity = yield* this.activityRepository.getById(activityId);
      if (!activity) {
        return yield* Effect.fail(
          new JobError({ message: `Activity ${activityId} disappeared immediately after it was created` }),
        );
      }
      const dto = toActivityDto(activity, 'Direct activity data');
      yield* this.eventRepository.emit('ActivityCreate', dto);
      return dto;
    });
  }

  createDirectActivityInTransaction(
    userId: string,
    input: DirectActivityCreateDto,
    transaction: KondisTransaction,
    source: DirectActivitySource = {},
  ): Effect.Effect<string, AppError> {
    return Effect.gen(this, function* () {
      yield* validateActivityTags(input.sport, input.tags);
      const rows = directActivityRows(
        userId,
        input,
        { uploadId: crypto.randomUUID(), activityId: crypto.randomUUID() },
        source,
      );
      yield* this.uploadRepository.create(rows.upload, transaction);
      const id = yield* this.activityRepository.create({ ...rows.activity, metrics: rows.metrics }, transaction);
      yield* this.queueAnalysis(id, userId, transaction);
      return id;
    });
  }

  /**
  Queues what is left to do for an activity stored with its metrics and best efforts: ranking those against the
  user's others, and finding the activities on the same route. Both take over the requests that wait beside theirs,
  so for an activity of an import they are put off a little to find more of them.
  */
  private queueAnalysis(
    id: string,
    userId: string,
    transaction: KondisTransaction,
    ofImport = false,
  ): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      const jobs: JobItem[] = [
        { name: JobName.ActivityBestEffortRank, data: { id, userId, added: true, prompt: !ofImport } },
        { name: JobName.ActivityRouteMatchCompute, data: { id } },
      ];
      yield* this.jobRepository.queueAll(jobs, {
        transaction,
        delaySeconds: this.analysisDelay(ofImport),
      });
    });
  }

  // Where a delayed job would only start at the next sweep of the queues, nothing is put off.
  private analysisDelay(ofImport: boolean): number {
    return ofImport && this.jobRepository.startsDelayedJobsOnTime() ? IMPORT_ANALYSIS_DEFER_SECONDS : 0;
  }

  handleActivityMetricCompute({ id }: JobOf<JobName.ActivityMetricCompute>): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      const activity = yield* this.activityRepository.getById(id);
      if (!activity) {
        this.logger.warn(`Skipping metric computation for activity ${id}: no longer exists`);
        return JobStatus.Skipped;
      }

      const upload = yield* this.uploadRepository.getById(activity.upload_id);
      if (!upload) {
        this.logger.warn(`Skipping metric computation for activity ${id}: source upload no longer exists`);
        return JobStatus.Skipped;
      }

      // Strength workouts have no file and no streams; their metrics are written once when they finish.
      if (upload.checksum.startsWith(`${STRENGTH_CHECKSUM_PREFIX}:`)) {
        return JobStatus.Skipped;
      }
      const parsed = upload.storage_path
        ? yield* this.activityFiles.compute(upload.storage_path, yield* this.activityFiles.read(upload.storage_path))
        : yield* this.computeStoredActivity(id, activity.started_at);
      const found = yield* inTransaction(this.databaseRepository, (trx) =>
        Effect.gen(this, function* () {
          const activityFound = yield* this.activityRepository.setMetrics(id, this.toMetrics(parsed), trx);
          if (activityFound) {
            yield* this.jobRepository.queue(
              { name: JobName.ActivityBestEffortCompute, data: { id } },
              { transaction: trx },
            );
          }
          return activityFound;
        }),
      );
      if (!found) {
        return JobStatus.Skipped;
      }

      const updated = yield* this.activityRepository.getById(id);
      if (updated) {
        yield* this.eventRepository.emit('ActivityUpdate', toActivityDto(updated));
      }
      this.logger.log(`Computed metrics for activity ${id}`);
      return JobStatus.Success;
    });
  }

  private computeStoredActivity(
    activityId: string,
    startedAt: Date | string,
  ): Effect.Effect<ReturnType<typeof parseFitMessages>, AppError> {
    return Effect.gen(this, function* () {
      const streams = yield* this.activityRepository.getStreams(activityId);
      const byType = new Map(streams.map((stream) => [stream.type, stream.data]));
      const recordCount = Math.max(...streams.map((stream) => stream.data.length), 0);
      const value = (type: ActivityStreamInput['type'], index: number): number | undefined => {
        const sample = byType.get(type)?.[index];
        return Number.isFinite(sample) ? sample : undefined;
      };
      const startedAtMs = new Date(startedAt).getTime();
      const records: FitRecordMesg[] = Array.from({ length: recordCount }, (_, index) => ({
        timestamp: new Date(startedAtMs + (value(StreamType.Time, index) ?? index) * 1000),
        positionLat: value(StreamType.Latitude, index),
        positionLong: value(StreamType.Longitude, index),
        altitude: value(StreamType.Altitude, index),
        distance: value(StreamType.Distance, index),
        speed: value(StreamType.Speed, index),
        heartRate: value(StreamType.Heartrate, index),
        cadence: value(StreamType.Cadence, index),
        power: value(StreamType.Power, index),
        temperature: value(StreamType.Temperature, index),
      }));
      const messages: FitMessages = { recordMesgs: records };
      return parseFitMessages(messages);
    });
  }

  handleActivityParseQueueAll({
    force = false,
  }: JobOf<JobName.ActivityParseQueueAll>): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      let after: string | undefined;
      let total = 0;

      for (;;) {
        const ids = yield* this.uploadRepository.getIdsToParse({ force, after, limit: QUEUE_ALL_PAGE_SIZE });
        if (ids.length === 0) {
          break;
        }

        const jobs: JobItem[] = ids.map((id) => ({
          name: JobName.ActivityParse,
          data: { id, force },
        }));

        yield* this.jobRepository.queueAll(jobs);

        total += ids.length;
        after = ids.at(-1);
      }

      this.logger.log(`Queued ${total} upload(s) for parsing (force=${force})`);

      return JobStatus.Success;
    });
  }

  handleActivityBestEffortCompute({
    id,
  }: JobOf<JobName.ActivityBestEffortCompute>): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      const computed = yield* this.activityRepository.recomputeBestEfforts(id);
      if (computed === 'pending') {
        this.logger.warn(`Skipping best-effort computation for activity ${id}: metrics are still pending`);
        return JobStatus.Skipped;
      }
      if (computed === 'missing') {
        this.logger.warn(`Skipping best-effort computation for activity ${id}: no longer exists`);
        return JobStatus.Skipped;
      }

      // This job is itself one of the pipeline's unfinished jobs.
      const busy =
        this.jobRepository.startsDelayedJobsOnTime() &&
        (yield* this.jobRepository.countUnfinished(BEST_EFFORT_PIPELINE, 2)) > 1;
      yield* this.jobRepository.queue(
        { name: JobName.ActivityBestEffortRank, data: { id, userId: computed.userId } },
        { delaySeconds: busy ? RANK_DEFER_SECONDS : 0 },
      );
      this.logger.log(`Computed best efforts for activity ${id}`);
      return JobStatus.Success;
    });
  }

  handleActivityRouteMatchCompute({
    id,
  }: JobOf<JobName.ActivityRouteMatchCompute>): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      // One run does the work of every request that waits. A failure leaves those where they were, and this job then
      // does only its own part: an activity that cannot be matched fails its own job and no other.
      const matched = yield* inTransaction(this.databaseRepository, (trx) =>
        Effect.gen(this, function* () {
          yield* this.activityRepository.lockRouteMatches(trx);
          const waiting = (yield* this.jobRepository.takeQueued(JobName.ActivityRouteMatchCompute, {
            transaction: trx,
            limit: ROUTE_MATCH_BATCH - 1,
          })) as JobOf<JobName.ActivityRouteMatchCompute>[];
          const ids = [...new Set([id, ...waiting.map((job) => job.id)])];
          return yield* this.activityRepository.recomputeRouteMatches(ids, trx);
        }),
      ).pipe(Effect.catchAll(() => this.activityRepository.recomputeRouteMatches([id])));
      if (!matched.includes(id)) {
        this.logger.warn(`Skipping route-match computation for activity ${id}: no longer exists`);
        return JobStatus.Skipped;
      }

      this.logger.log(`Computed route matches for ${matched.length} activities`);
      // Someone may have this activity open, without its matches. The activities of an import are matched many at a time,
      // and an event for each would make every open feed load again.
      if (matched.length === 1) {
        yield* this.announceMatches(id);
      }
      return JobStatus.Success;
    });
  }

  /**
  Tells clients that the matches of an activity are stored. They are whether or not anyone hears of it, so a failure
  is logged and does not run the matching again.
  */
  private announceMatches(id: string): Effect.Effect<void> {
    return Effect.gen(this, function* () {
      const activity = yield* this.activityRepository.getById(id);
      if (activity) {
        yield* this.eventRepository.emit('ActivityUpdate', toActivityDto(activity));
      }
    }).pipe(
      Effect.catchAllCause((cause) =>
        Effect.sync(() =>
          this.logger.warn(`Could not announce the route matches of ${id}: ${String(squashCause(cause))}`),
        ),
      ),
    );
  }

  handleActivityBestEffortRank(job: JobOf<JobName.ActivityBestEffortRank> = {}): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      const now = Date.now();
      const busy =
        this.jobRepository.startsDelayedJobsOnTime() &&
        (yield* this.jobRepository.countUnfinished(BEST_EFFORT_PIPELINE, 1)) > 0;
      // The waiting requests are taken over in the transaction that does their work or queues it again, so a
      // failure in it leaves them where they were.
      const ranked = yield* inTransaction(this.databaseRepository, (trx) =>
        Effect.gen(this, function* () {
          const waiting = (yield* this.jobRepository.takeQueued(JobName.ActivityBestEffortRank, {
            transaction: trx,
          })) as JobOf<JobName.ActivityBestEffortRank>[];
          const requests = [job, ...waiting];
          let batch = mergeRankRequests(requests, now);
          if (busy && now - batch.since < RANK_MAX_DEFER_MS) {
            // The activities people just sent do not wait for an import beside them. Without one they wait for each other.
            const sent = requests.filter((request) => isPrompt(request));
            const others = requests.filter((request) => !isPrompt(request));
            const sentBatch: IBestEffortRankBatch = { ...mergeRankRequests(sent, now), prompt: true };
            const sentIsDue = sent.length > 0 && others.length > 0 && now - sentBatch.since >= RANK_PROMPT_DEFER_MS;
            const deferred = [
              ...(others.length > 0 ? [mergeRankRequests(others, now)] : []),
              ...(sent.length > 0 && !sentIsDue ? [sentBatch] : []),
            ];
            for (const later of deferred) {
              yield* this.jobRepository.queue(
                { name: JobName.ActivityBestEffortRank, data: { batch: later } },
                { transaction: trx, delaySeconds: RANK_DEFER_SECONDS },
              );
            }
            if (!sentIsDue) {
              return;
            }
            batch = sentBatch;
          }
          yield* this.activityRepository.refreshBestEffortRankings(
            batch.userIds ?? undefined,
            trx,
            batch.onlyAdded ? batch.activityIds : undefined,
          );
          return batch;
        }),
      );
      if (!ranked) {
        return JobStatus.Skipped;
      }

      // The ranking is stored by now and the requests it answered are gone, so a failure to tell clients about it must
      // not fail the job: a retry would know only its own request and tell about nothing else.
      for (let start = 0; start < ranked.activityIds.length; start += RANK_EVENT_PAGE) {
        yield* this.announceRankings(ranked.activityIds.slice(start, start + RANK_EVENT_PAGE));
      }
      this.logger.log(
        `Refreshed best-effort rankings for ${ranked.userIds ? `${ranked.userIds.length} user(s)` : 'everyone'}`,
      );
      return JobStatus.Success;
    });
  }

  /**
  Tells clients about activities whose best efforts have just been ranked. A failure is logged and costs only the
  events that were not sent.
  */
  private announceRankings(ids: readonly string[]): Effect.Effect<void> {
    const warn = (what: string) =>
      Effect.catchAllCause((cause: Cause.Cause<unknown>) =>
        Effect.sync(() =>
          this.logger.warn(`Could not announce the new rankings of ${what}: ${String(squashCause(cause))}`),
        ),
      );
    return Effect.gen(this, function* () {
      const [activities, efforts] = yield* Effect.all(
        [this.activityRepository.getByIds(ids), this.activityRepository.getBestEffortsOf(ids)],
        { concurrency: 'unbounded' },
      );
      const effortsByActivity = Map.groupBy(efforts, ({ activity_id }) => activity_id);
      yield* Effect.forEach(
        activities,
        (activity) =>
          Effect.all(
            [
              this.eventRepository.emit('ActivityUpdate', toActivityDto(activity)),
              this.eventRepository.emit('ActivityBestEffortsAvailable', {
                id: activity.id,
                bestEfforts:
                  activity.best_efforts_computed_at === null
                    ? null
                    : this.toDetailBestEfforts(effortsByActivity.get(activity.id) ?? [], activity.sport),
              }),
            ],
            { concurrency: 'unbounded' },
          ).pipe(warn(`activity ${activity.id}`)),
        { concurrency: RANK_EVENT_CONCURRENCY, discard: true },
      );
    }).pipe(warn(`${ids.length} activities`));
  }

  handleActivityDelete({ id }: JobOf<JobName.ActivityDelete>): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      const activity = yield* this.activityRepository.getById(id);
      if (!activity) {
        return JobStatus.Skipped;
      }

      const upload = yield* this.uploadRepository.getById(activity.upload_id);
      const activityImages = yield* this.mediaRepository.listForActivity(activity.id);
      const imageFiles = yield* Effect.forEach(activityImages, (image) => this.mediaRepository.getFiles(image.id), {
        concurrency: 'unbounded',
      });

      yield* inTransaction(this.databaseRepository, (trx) =>
        Effect.gen(this, function* () {
          // Two activities on the same route share a pair of matches. Left to the cascade, each delete would lock the
          // pair in its own order, and two at once could wait for each other.
          yield* this.activityRepository.removeRouteMatches(activity.id, trx);
          // Cascades to the activity, its streams and its laps.
          yield* this.uploadRepository.delete(activity.upload_id, trx);

          if (activity.strength && activity.user_id) {
            yield* this.jobRepository.queue(
              { name: JobName.StrengthRecordsRecompute, data: { userId: activity.user_id } },
              { transaction: trx },
            );
          }

          if (upload) {
            yield* this.jobRepository.queue(
              {
                name: JobName.FileDelete,
                data: {
                  paths: [
                    upload.storage_path,
                    ...imageFiles.flat().map((file) => file.storage_path),
                    ...activityImages.flatMap((image) => uploadChunkPaths(image)),
                  ].filter(Boolean),
                },
              },
              { transaction: trx },
            );
          }

          yield* this.jobRepository.queue(
            { name: JobName.ActivityBestEffortRank, data: { userId: activity.user_id } },
            { transaction: trx },
          );
        }),
      );

      this.logger.log(`Deleted activity ${id}`);

      return JobStatus.Success;
    });
  }

  listRecent(
    {
      cursor,
      limit = 50,
      search,
      tags: tagQuery,
      tagMatch = 'any',
      track,
    }: {
      cursor?: string;
      limit?: number;
      search?: string;
      tags?: string;
      tagMatch?: 'any' | 'all';
      track?: 'none';
    },
    userId?: string,
    feedUserId?: string,
  ) {
    return Effect.gen(this, function* () {
      const normalizedSearch = search?.trim() || undefined;
      const tags = tagQuery
        ?.split(',')
        .map((tag) => tag.trim())
        .filter(Boolean) as ActivityTag[] | undefined;
      if (tags?.some((tag) => !ACTIVITY_TAG_IDS.includes(tag))) {
        return yield* Effect.fail(new BadRequestError({ message: 'Unknown activity tag' }));
      }
      const ownerFilter = feedUserId ? undefined : userId;
      const rows = yield* this.activityRepository.listRecentPage({
        limit: limit + 1,
        cursor: cursor ? yield* this.decodeActivityCursor(cursor) : undefined,
        search: normalizedSearch,
        userId: ownerFilter,
        feedUserId,
        tags,
        tagMatch,
        includeTrack: track !== 'none',
      });
      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      const last = page.at(-1);
      const { topBestEfforts, achievementCounts } = yield* this.topBestEffortsForActivities(page);
      const images = page.length > 0 ? yield* this.mediaRepository.listReadyWithFiles(page.map(({ id }) => id)) : [];
      const imagesByActivity = Map.groupBy(images, ({ activity_id }) => activity_id);

      return {
        activities: page.map((row) => ({
          ...toActivityDto(row),
          track: this.toTrack(row.track_geojson),
          topBestEfforts: row.best_efforts_computed_at === null ? null : (topBestEfforts.get(row.id) ?? []),
          achievementCount: row.best_efforts_computed_at === null ? null : (achievementCounts.get(row.id) ?? 0),
          images: (imagesByActivity.get(row.id) ?? []).map((image) => this.toMediaDto(image, image.files)),
        })),
        nextCursor: hasMore && last ? this.encodeActivityCursor(last.started_at, last.id) : null,
        // A first page that holds everything is its own count.
        total:
          !cursor && !hasMore
            ? rows.length
            : yield* this.activityRepository.count(normalizedSearch, ownerFilter, tags, tagMatch, feedUserId),
      };
    });
  }

  feed(
    viewerId: string,
    query: { cursor?: string; limit?: number; search?: string; tags?: string; tagMatch?: 'any' | 'all' },
  ) {
    return Effect.gen(this, function* () {
      return yield* this.decorateSocialActivities(yield* this.listRecent(query, viewerId, viewerId), viewerId);
    });
  }

  profileActivities(
    viewerId: string,
    targetId: string,
    query: {
      cursor?: string;
      limit?: number;
      search?: string;
      tags?: string;
      tagMatch?: 'any' | 'all';
      track?: 'none';
    },
  ) {
    return Effect.gen(this, function* () {
      if (!(yield* this.socialRepository.canViewUser(viewerId, targetId))) {
        return yield* Effect.fail(new NotFoundError({ message: 'Person does not exist' }));
      }
      return yield* this.decorateSocialActivities(yield* this.listRecent(query, targetId), viewerId, targetId);
    });
  }

  profileTotals(viewerId: string, targetId: string, query: { timeZone: string }) {
    return Effect.gen(this, function* () {
      if (!(yield* this.socialRepository.canViewUser(viewerId, targetId))) {
        return yield* Effect.fail(new NotFoundError({ message: 'Person does not exist' }));
      }
      const rows = yield* this.activityRepository.listMonthTotals(targetId, query.timeZone);
      return {
        months: rows.map((row) => ({
          month: row.month,
          sport: row.sport,
          count: row.count,
          distance: row.distance,
          movingTime: row.moving_time,
          volumeKg: row.volume_kg,
        })),
      };
    });
  }

  /**
  The fastest 5 km and the longest ride of a person the viewer can see.
  */
  profileEnduranceRecords(viewerId: string, targetId: string) {
    return Effect.gen(this, function* () {
      if (!(yield* this.socialRepository.canViewUser(viewerId, targetId))) {
        return yield* Effect.fail(new NotFoundError({ message: 'Person does not exist' }));
      }
      const [[run], [ride]] = yield* Effect.all(
        [
          this.activityRepository.listTopEffortPerType(['5k'], BEST_EFFORT_SPORTS.run, targetId),
          this.activityRepository.listTopEffortPerType(['longest_ride'], BEST_EFFORT_SPORTS.ride, targetId),
        ],
        { concurrency: 'unbounded' },
      );
      const toEffort = (row: typeof run) =>
        row
          ? {
              activityId: row.activity_id,
              activityName: row.name,
              startedAt: this.toIsoString(row.started_at),
              value: row.value,
            }
          : null;
      return { run5k: toEffort(run), longestRide: toEffort(ride) };
    });
  }

  private decorateSocialActivities(
    page: Effect.Effect.Success<ReturnType<ActivityService['listRecent']>>,
    viewerId: string,
    targetId?: string,
  ) {
    return Effect.gen(this, function* () {
      if (page.activities.length === 0) {
        return page;
      }
      const ids = page.activities.map((activity) => activity.id);
      const userIds = targetId
        ? [targetId]
        : [...new Set(page.activities.map((activity) => activity.userId).filter((id): id is string => !!id))];
      const [engagement, users] = yield* Effect.all(
        [this.socialRepository.activityEngagement(ids, viewerId), this.socialRepository.getUsers(userIds)],
        { concurrency: 'unbounded' },
      );
      const userMap = new Map(users.map((user) => [user.id, user]));
      const engagementMap = new Map(engagement.map((row) => [row.activity_id, row]));
      return {
        ...page,
        activities: page.activities.map((activity) => ({
          ...activity,
          athlete: userMap.get(targetId ?? activity.userId ?? ''),
          likeCount: Number(engagementMap.get(activity.id)?.like_count ?? 0),
          commentCount: Number(engagementMap.get(activity.id)?.comment_count ?? 0),
          viewerLiked: !!engagementMap.get(activity.id)?.viewer_liked,
        })),
      };
    });
  }

  /**
  The user's best effort of each running and cycling type they have one of, in the order the types are defined.
  */
  listBestEffortRecords(userId: string) {
    return Effect.gen(this, function* () {
      const records = yield* Effect.all(
        (['run', 'ride'] as const).map((sport) => this.bestEffortRecords(sport, userId)),
        { concurrency: 'unbounded' },
      );
      return { efforts: records.flat() };
    });
  }

  private bestEffortRecords(sport: BestEffortSport, userId: string) {
    return Effect.gen(this, function* () {
      const definitions = SPORT_BEST_EFFORTS[sport];
      const rows = yield* this.activityRepository.listTopEffortPerType(
        definitions.map(({ type }) => type),
        BEST_EFFORT_SPORTS[sport],
        userId,
      );
      const rowByType = new Map(rows.map((row) => [row.type, row]));
      return definitions.flatMap(({ type, valueKind }) => {
        const row = rowByType.get(type);
        return row
          ? [
              {
                sport,
                type,
                valueKind,
                value: row.value,
                activityId: row.activity_id,
                startedAt: this.toIsoString(row.started_at),
              },
            ]
          : [];
      });
    });
  }

  listBestEfforts(sport: BestEffortSport, type: BestEffortType, userId: string) {
    return Effect.gen(this, function* () {
      const definitions = SPORT_BEST_EFFORTS[sport];
      const selected = definitions.find((effort) => effort.type === type);
      if (!selected) {
        return yield* Effect.fail(
          new BadRequestError({ message: `${type} is not a supported ${sport} best-effort distance` }),
        );
      }
      const [rows, records] = yield* Effect.all(
        [
          this.activityRepository.listBestEfforts(type, [...BEST_EFFORT_SPORTS[sport]], userId),
          this.bestEffortRecords(sport, userId),
        ],
        { concurrency: 'unbounded' },
      );

      return {
        sport,
        type: selected.type,
        valueKind: selected.valueKind,
        higherIsBetter: selected.higherIsBetter,
        distance: 'distance' in selected ? selected.distance : null,
        duration: 'duration' in selected ? selected.duration : null,
        options: records.map((record) => ({ type: record.type, valueKind: record.valueKind })),
        efforts: rows.map((row) => {
          return {
            activityId: row.activity_id,
            activityName: row.name,
            sport: row.sport,
            startedAt: this.toIsoString(row.started_at),
            elapsedTime: row.elapsed_time,
            value: row.value,
            overallRank: row.overall_rank,
            year: row.year,
            yearRank: row.year_rank,
          };
        }),
      };
    });
  }

  /**
  An activity as its page shows it. `query` leaves out what the caller does not show, which is then not read either.
  */
  getById(id: string, userId?: string, query: ActivityDetailQueryDto = {}) {
    return Effect.gen(this, function* () {
      const row = yield* this.activityRepository.getDetailById(id, userId, {
        simplifiedTrack: query.track === 'simplified',
      });
      if (!row) {
        return;
      }
      const {
        athlete,
        best_efforts: bestEfforts,
        images,
        track_geojson: trackGeoJson,
        matched_route_count: matchedRouteCount,
        like_count: likeCount,
        comment_count: commentCount,
        viewer_liked: viewerLiked,
        ...activity
      } = row;

      const sendsAnalysis =
        query.analysis !== 'none' &&
        (BEST_EFFORT_SPORTS.run.includes(activity.sport) || CYCLING_ANALYSIS_SPORTS.has(activity.sport));
      // A heatmap needs the time at each point; analysis has it, other sports load it for the map alone.
      const needsHeatmapRoute =
        query.analysis === undefined &&
        !sendsAnalysis &&
        (activity.map_type ?? getActivityTypeSettings(activity.sport).mapType) === ActivityMapType.Heatmap;
      const streamTypes = query.analysis === undefined ? ANALYSIS_STREAMS : SPLIT_AND_PROFILE_STREAMS;
      const streams =
        sendsAnalysis || needsHeatmapRoute
          ? yield* this.activityRepository.getStreams(id, sendsAnalysis ? streamTypes : ROUTE_STREAMS)
          : [];
      const analysis = sendsAnalysis ? buildActivityAnalysis(streams) : null;

      return {
        ...toActivityDto(activity),
        ...(athlete && { athlete: toSocialUser(athlete, this.mediaBaseUrl) }),
        track: this.toTrack(trackGeoJson),
        analysis: analysis && query.analysis === 'splits' ? { ...analysis, profile: [] } : analysis,
        heatmapRoute: needsHeatmapRoute ? buildRoute(streams) : null,
        matchedRouteCount: activity.route_matches_computed_at === null ? null : Number(matchedRouteCount),
        bestEfforts:
          activity.best_efforts_computed_at === null ? null : this.toDetailBestEfforts(bestEfforts, activity.sport),
        images: images.map((image) => this.toMediaDto(image, image.files)),
        ...(userId && {
          likeCount: Number(likeCount),
          commentCount: Number(commentCount),
          viewerLiked: !!viewerLiked,
        }),
      };
    });
  }

  private toMediaDto(image: ActivityMedia, files: readonly Pick<ActivityImageFile, 'variant' | 'storage_path'>[]) {
    return toActivityMediaDto(image, files, (file) =>
      publicMediaUrl(this.mediaBaseUrl, file.storage_path, mediaFileUrl(image.id, file.variant)),
    );
  }

  listMatchedRoutes(id: string, userId?: string) {
    return Effect.gen(this, function* () {
      const activity = yield* this.activityRepository.getById(id, userId);
      if (!activity) {
        return;
      }

      const matches = yield* this.activityRepository.listMatchedRoutes(id, userId);
      return {
        sourceActivityId: id,
        activities: activity.route_matches_computed_at === null ? null : matches.map((match) => toActivityDto(match)),
      };
    });
  }

  updateById(
    id: string,
    userId?: string,
    input: {
      name?: string | null;
      description?: string | null;
      sport?: ActivityType;
      startedAt?: Date;
      excludeFromRankings?: boolean;
      mapType?: ActivityMapType | null;
      tags?: ActivityTag[];
    } = {},
  ) {
    return Effect.gen(this, function* () {
      const updated = yield* inTransaction(this.databaseRepository, (transaction) =>
        this.updateByIdInTransaction(id, userId, input, transaction),
      );
      if (!updated) {
        return;
      }
      const updatedDto = toActivityDto(updated);
      yield* this.eventRepository.emit('ActivityUpdate', updatedDto);
      return updatedDto;
    });
  }

  updateByIdInTransaction(
    id: string,
    userId: string | undefined,
    input: {
      name?: string | null;
      description?: string | null;
      sport?: ActivityType;
      startedAt?: Date;
      excludeFromRankings?: boolean;
      mapType?: ActivityMapType | null;
      tags?: ActivityTag[];
      expectedRevision?: number;
    },
    transaction: KondisTransaction,
  ) {
    return Effect.gen(this, function* () {
      const current = yield* this.activityRepository.getByIdForUpdate(id, userId, transaction);
      if (!current) {
        return;
      }
      if (input.expectedRevision !== undefined && current.revision !== input.expectedRevision) {
        return yield* Effect.fail(
          new ConflictError({ message: 'Activity changed. Fetch it again and retry with its current revision' }),
        );
      }

      // The apps send every field of their editor. Only those that differ are stored and lead to new computations.
      const mapped: UpdateActivityInput = {};
      if (input.name !== undefined && input.name !== current.name) {
        mapped.name = input.name;
      }
      if (input.description !== undefined && input.description !== current.description) {
        mapped.description = input.description;
      }
      if (input.sport !== undefined && input.sport !== current.sport) {
        mapped.sport = input.sport;
      }
      if (input.startedAt !== undefined && input.startedAt.getTime() !== this.toDate(current.started_at).getTime()) {
        mapped.started_at = input.startedAt;
      }
      if (input.excludeFromRankings !== undefined && input.excludeFromRankings !== current.exclude_from_rankings) {
        mapped.exclude_from_rankings = input.excludeFromRankings;
      }
      if (input.mapType !== undefined && input.mapType !== current.map_type) {
        mapped.map_type = input.mapType;
      }
      if (input.tags !== undefined) {
        const tags = [...new Set(input.tags)];
        if (tags.some((tag) => !ACTIVITY_TAG_IDS.includes(tag))) {
          return yield* Effect.fail(new BadRequestError({ message: 'Unknown activity tag' }));
        }
        if (tags.length !== current.tags.length || tags.some((tag) => !current.tags.includes(tag))) {
          mapped.tags = tags;
        }
      }

      yield* validateActivityTags(mapped.sport ?? current.sport, mapped.tags ?? current.tags);

      if (Object.keys(mapped).length === 0) {
        return yield* this.activityRepository.getById(id, userId, transaction);
      }
      const updated = yield* this.activityRepository.update(id, mapped, userId, transaction);
      if (!updated) {
        return;
      }

      const sportChanged = mapped.sport !== undefined;
      const exclusionChanged = mapped.exclude_from_rankings !== undefined;
      const jobs: JobItem[] = [];
      if (sportChanged) {
        // Ends in a ranking of its own.
        jobs.push({ name: JobName.ActivityBestEffortCompute, data: { id } });
      } else if (exclusionChanged || mapped.started_at !== undefined) {
        jobs.push({ name: JobName.ActivityBestEffortRank, data: { id, userId: current.user_id } });
      }
      if (sportChanged || exclusionChanged) {
        jobs.push({ name: JobName.ActivityRouteMatchCompute, data: { id } });
      }
      if (jobs.length > 0) {
        yield* this.jobRepository.queueAll(jobs, { transaction });
      }
      return updated;
    });
  }

  deleteById(id: string, userId?: string): Effect.Effect<boolean, AppError> {
    return Effect.gen(this, function* () {
      if (!(yield* this.activityRepository.getById(id, userId))) {
        return false;
      }
      const status = yield* this.handleActivityDelete({ id });
      return status !== JobStatus.Skipped;
    });
  }

  private toDetailBestEfforts(
    storedEfforts: NonNullable<Awaited<ReturnType<ActivityRepository['getDetailById']>>>['best_efforts'],
    sport: ActivityType,
  ): NonNullable<ActivityDetailDto['bestEfforts']> {
    const allowedTypes = new Set(
      (BEST_EFFORT_SPORTS.run.includes(sport)
        ? RUNNING_BEST_EFFORTS
        : CYCLING_ANALYSIS_SPORTS.has(sport)
          ? CYCLING_BEST_EFFORTS
          : []
      ).map((definition) => definition.type),
    );
    return DETAIL_BEST_EFFORT_DEFINITIONS.flatMap((definition) => {
      if (!allowedTypes.has(definition.type)) {
        return [];
      }
      const effort = storedEfforts.find((candidate) => candidate.type === definition.type);
      return effort
        ? [
            {
              type: definition.type,
              value: effort.value,
              distance: effort.distance,
              elapsedTime: effort.elapsed_time,
              startTime: effort.start_time,
              endTime: effort.end_time,
              avgHr: effort.avg_hr,
              elevationChange: effort.elevation_change,
              overallRank: effort.overall_rank,
              year: effort.year,
              yearRank: effort.year_rank,
            },
          ]
        : [];
    });
  }

  private toTrack(trackGeoJson: string | null): { type: 'LineString'; coordinates: [number, number][] } | null {
    return trackGeoJson ? (JSON.parse(trackGeoJson) as { type: 'LineString'; coordinates: [number, number][] }) : null;
  }

  private toIsoString(value: Timestamp): string {
    return this.toDate(value).toISOString();
  }

  private toDate(value: Timestamp): Date {
    return value instanceof Date ? value : new Date(value);
  }

  private topBestEffortsForActivities(activities: ActivityListRecord[]) {
    return Effect.gen(this, function* () {
      const activityIds = new Set(activities.map(({ id }) => id));
      const result = new Map<
        string,
        { type: BestEffortType; value: number; overallRank: number; yearRank: number }[]
      >();
      const achievementCounts = new Map<string, number>();
      if (activityIds.size === 0) {
        return { topBestEfforts: result, achievementCounts };
      }

      const rows = yield* this.activityRepository.listTopBestEfforts([...activityIds]);
      for (const row of rows) {
        achievementCounts.set(row.activity_id, (achievementCounts.get(row.activity_id) ?? 0) + 1);
        const definition = BEST_EFFORT_DEFINITIONS.get(row.type);
        if (!definition) {
          continue;
        }
        const efforts = result.get(row.activity_id) ?? [];
        efforts.push({
          type: definition.type,
          value: row.value,
          overallRank: row.overall_rank,
          yearRank: row.year_rank,
        });
        result.set(row.activity_id, efforts);
      }

      for (const [activityId, efforts] of result) {
        const seenRanks = new Set<number>();
        result.set(
          activityId,
          efforts
            .sort((left, right) => {
              const leftIsPower = left.type.startsWith('power_');
              const rightIsPower = right.type.startsWith('power_');
              if (leftIsPower !== rightIsPower) {
                return leftIsPower ? -1 : 1;
              }
              if (leftIsPower && rightIsPower) {
                const leftDefinition = BEST_EFFORT_DEFINITIONS.get(left.type);
                const rightDefinition = BEST_EFFORT_DEFINITIONS.get(right.type);
                const leftDuration = leftDefinition && 'duration' in leftDefinition ? leftDefinition.duration : 0;
                const rightDuration = rightDefinition && 'duration' in rightDefinition ? rightDefinition.duration : 0;
                return (
                  rightDuration - leftDuration || left.overallRank - right.overallRank || left.yearRank - right.yearRank
                );
              }
              const leftDefinition = BEST_EFFORT_DEFINITIONS.get(left.type);
              const rightDefinition = BEST_EFFORT_DEFINITIONS.get(right.type);
              const leftDistance =
                leftDefinition && 'distance' in leftDefinition
                  ? leftDefinition.distance
                  : left.type === 'longest_ride'
                    ? Infinity
                    : 0;
              const rightDistance =
                rightDefinition && 'distance' in rightDefinition
                  ? rightDefinition.distance
                  : right.type === 'longest_ride'
                    ? Infinity
                    : 0;
              return (
                rightDistance - leftDistance || left.overallRank - right.overallRank || left.yearRank - right.yearRank
              );
            })
            .filter((effort) => {
              const rank = effort.overallRank <= 3 ? effort.overallRank : effort.yearRank;
              if (seenRanks.has(rank)) {
                return false;
              }
              seenRanks.add(rank);
              return true;
            })
            .slice(0, 3),
        );
      }
      return { topBestEfforts: result, achievementCounts };
    });
  }

  private encodeActivityCursor(startedAt: Timestamp, id: string): string {
    return encodeCursor(JSON.stringify([this.toIsoString(startedAt), id]));
  }

  private decodeActivityCursor(cursor: string): Effect.Effect<{ startedAt: Date; id: string }, BadRequestError> {
    return Effect.try({
      try: () => {
        const value: unknown = JSON.parse(decodeCursor(cursor));
        if (
          !Array.isArray(value) ||
          value.length !== 2 ||
          typeof value[0] !== 'string' ||
          typeof value[1] !== 'string'
        ) {
          throw new Error('Unexpected cursor value');
        }

        const startedAt = new Date(value[0]);
        if (Number.isNaN(startedAt.getTime()) || !z.uuid().safeParse(value[1]).success) {
          throw new Error('Unexpected cursor value');
        }
        return { startedAt, id: value[1] };
      },
      catch: (error) => new BadRequestError({ message: 'Invalid activity cursor', cause: error }),
    });
  }

  private toCreateInput(
    uploadId: string,
    parsed: ParsedActivityStructure,
    userId: string,
    activityName?: string,
    activityDescription?: string,
    activitySport?: ActivityType,
    activityTags: ActivityTag[] = [],
  ): CreateActivityInput {
    return {
      activity: {
        upload_id: uploadId,
        user_id: userId,
        sport: activitySport ?? parsed.sport,
        name: activityName ?? parsed.name,
        description: activityDescription ?? null,
        tags: activityTags,
        started_at: parsed.startedAt,
        timezone_offset_minutes: parsed.timezoneOffset,
      },
      ...this.toStreamsAndLaps(parsed),
    };
  }

  private toStreamsAndLaps(parsed: ParsedActivityStructure): Pick<CreateActivityInput, 'streams' | 'laps'> {
    return {
      streams: parsed.streams.map((stream) => ({ type: stream.type, data: stream.data })),
      laps: parsed.laps.map((lap) => ({
        lap_index: lap.index,
        started_at: lap.startedAt,
        elapsed_time: lap.elapsedTimeS,
        moving_time: lap.movingTimeS,
        distance: lap.distanceM,
        avg_hr: lap.avgHr,
        max_hr: lap.maxHr,
        avg_power: lap.avgPower,
        avg_speed_mps: lap.avgSpeedMps,
      })),
    };
  }

  private toMetrics(parsed: ParsedActivity): ActivityMetrics {
    return {
      elapsed_time: parsed.elapsedTime,
      moving_time: parsed.movingTime,
      distance: parsed.distance,
      elevation_gain: parsed.elevationGain,
      elevation_loss: parsed.elevationLoss,
      avg_speed: parsed.avgSpeed,
      max_speed: parsed.maxSpeed,
      avg_hr: parsed.avgHr,
      max_hr: parsed.maxHr,
      avg_cadence: parsed.avgCadence,
      max_cadence: parsed.maxCadence,
      avg_power: parsed.avgPower,
      max_power: parsed.maxPower,
      normalized_power: parsed.normalizedPower,
      calories: parsed.calories,
    };
  }
}
