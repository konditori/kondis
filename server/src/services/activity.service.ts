import { Effect } from 'effect';
import { ACTIVITY_TAG_IDS, ACTIVITY_TYPES, CYCLING_BEST_EFFORTS, RUNNING_BEST_EFFORTS } from 'src/constants';
import { inTransaction } from 'src/contracts/transaction.repository';
import { ActivityImage } from 'src/db/schema';
import { ActivitySchema, type ActivityDetailDto, type DirectActivityCreateDto } from 'src/dtos/activity.dto';
import type { SocialUser } from 'src/dtos/social.dto';
import { fromPromise, squashCause } from 'src/effect';
import {
  ActivityType,
  BestEffortGroup,
  JobName,
  JobStatus,
  StreamType,
  TakeoutImportItemTerminalStatus,
} from 'src/enum';
import { BadRequestError, ConflictError, NotFoundError } from 'src/errors';
import { ActivityRepository } from 'src/repositories/activity.repository';
import { Timestamp } from 'src/schema/decorators';
import { ActivityFileReader } from 'src/services/activity-file-reader';
import type { BaseServiceDeps } from 'src/services/base.service';
import { STRENGTH_CHECKSUM_PREFIX } from 'src/strength/types';
import {
  ActivityListRecord,
  ActivityMetrics,
  ActivityRecord,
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
import { JobItem, JobOf } from 'src/types/jobs';
import { buildActivityAnalysis } from 'src/utils/activity-details';
import { parseFitMessages, parseFitStructure } from 'src/utils/fit';
import { publicMediaUrl } from 'src/utils/media';

const QUEUE_ALL_PAGE_SIZE = 1000;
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
  protected readonly activityRepository: BaseServiceDeps['activityRepository'];
  protected readonly databaseRepository: BaseServiceDeps['databaseRepository'];
  protected readonly eventRepository: BaseServiceDeps['eventRepository'];
  protected readonly jobRepository: BaseServiceDeps['jobRepository'];
  protected readonly logger: BaseServiceDeps['logger'];
  protected readonly mediaBaseUrl?: BaseServiceDeps['mediaBaseUrl'];
  protected readonly mediaRepository: BaseServiceDeps['mediaRepository'];
  protected readonly socialRepository: BaseServiceDeps['socialRepository'];
  protected readonly takeoutRepository: BaseServiceDeps['takeoutRepository'];
  protected readonly uploadRepository: BaseServiceDeps['uploadRepository'];
  private readonly activityFiles: ActivityFileReader;

  constructor(deps: ActivityServiceDeps & ConstructorParameters<typeof ActivityFileReader>[0]) {
    this.activityRepository = deps.activityRepository;
    this.databaseRepository = deps.databaseRepository;
    this.eventRepository = deps.eventRepository;
    this.jobRepository = deps.jobRepository;
    this.logger = deps.logger.withContext(this.constructor.name);
    this.mediaBaseUrl = deps.mediaBaseUrl;
    this.mediaRepository = deps.mediaRepository;
    this.socialRepository = deps.socialRepository;
    this.takeoutRepository = deps.takeoutRepository;
    this.uploadRepository = deps.uploadRepository;
    this.activityFiles = new ActivityFileReader(deps);
  }
  private validateTags(sport: ActivityType, tags: readonly string[]) {
    if (
      tags.includes('long_run') &&
      ![ActivityType.Run, ActivityType.TrailRun, ActivityType.VirtualRun].includes(sport)
    ) {
      throw new BadRequestError({ message: 'Long Run is only available for run activities' });
    }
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
  }: JobOf<JobName.ActivityParse>): Effect.Effect<JobStatus, Error> {
    return Effect.gen(this, function* () {
      const upload = yield* fromPromise(() => this.uploadRepository.getById(id));
      if (!upload) {
        this.logger.warn(`Skipping parse of upload ${id}: no longer exists`);
        return JobStatus.Skipped;
      }

      const existing = yield* fromPromise(() => this.activityRepository.getByUploadId(id));
      if (existing) {
        if (!force) {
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
            yield* fromPromise(() => this.jobRepository.queueAll(pendingJobs));
          }
          yield* fromPromise(() => this.uploadRepository.setStatus(id, 'parsed'));
          if (images?.length) {
            yield* fromPromise(() =>
              this.jobRepository.queue({
                name: JobName.ActivityImageAttach,
                data: { uploadId: upload.id, images },
              }),
            );
          }
          if (takeoutImportId && takeoutItemKey) {
            yield* fromPromise(() =>
              this.takeoutRepository.completeItem(
                takeoutImportId,
                takeoutItemKey,
                TakeoutImportItemTerminalStatus.Completed,
              ),
            );
          }
          return JobStatus.Skipped;
        }

        yield* fromPromise(() => this.activityRepository.delete(existing.id));
        yield* fromPromise(() => this.jobRepository.queue({ name: JobName.ActivityBestEffortRank, data: {} }));
      }

      yield* Effect.gen(this, function* () {
        const contents = yield* this.activityFiles.read(upload.storage_path);
        const messages = this.activityFiles.decode(upload.storage_path, contents);
        const parsed = parseFitStructure(messages);
        const metrics = parseFitMessages(messages);
        const activityId = yield* inTransaction(this.databaseRepository, (trx) =>
          Effect.gen(this, function* () {
            const createdId = yield* fromPromise(() =>
              this.activityRepository.create(
                this.toCreateInput(
                  id,
                  parsed,
                  upload.user_id,
                  activityName,
                  activityDescription,
                  activitySport,
                  activityTags,
                ),
                trx,
              ),
            );
            yield* fromPromise(() => this.activityRepository.setMetrics(createdId, this.toMetrics(metrics), trx));
            yield* Effect.all([
              fromPromise(() =>
                this.jobRepository.queue(
                  { name: JobName.ActivityBestEffortCompute, data: { id: createdId } },
                  { transaction: trx },
                ),
              ),
              fromPromise(() =>
                this.jobRepository.queue(
                  { name: JobName.ActivityRouteMatchCompute, data: { id: createdId } },
                  { transaction: trx },
                ),
              ),
            ]);
            if (images?.length) {
              yield* fromPromise(() =>
                this.jobRepository.queue(
                  { name: JobName.ActivityImageAttach, data: { uploadId: id, images } },
                  { transaction: trx },
                ),
              );
            }
            return createdId;
          }),
        );

        yield* fromPromise(() => this.uploadRepository.setStatus(id, 'parsed'));
        const activity = yield* fromPromise(() => this.activityRepository.getByUploadId(id));
        if (!activity) {
          throw new Error(`Activity ${activityId} disappeared immediately after it was created`);
        }
        yield* fromPromise(() =>
          this.eventRepository.emit('ActivityCreate', this.toActivityDto(activity, upload.original_name)),
        );
        if (takeoutImportId && takeoutItemKey) {
          yield* fromPromise(() =>
            this.takeoutRepository.completeItem(
              takeoutImportId,
              takeoutItemKey,
              TakeoutImportItemTerminalStatus.Completed,
            ),
          );
        }
        this.logger.log(`Parsed upload ${id} into activity ${activityId} (${activitySport ?? parsed.sport})`);
      }).pipe(
        Effect.catchAllCause((cause) =>
          Effect.gen(this, function* () {
            const error = squashCause(cause);
            const message = error instanceof Error ? error.message : String(error);

            yield* fromPromise(() => this.uploadRepository.setStatus(id, 'failed', message));
            if (takeoutImportId && takeoutItemKey) {
              yield* fromPromise(() =>
                this.takeoutRepository.completeItem(
                  takeoutImportId,
                  takeoutItemKey,
                  TakeoutImportItemTerminalStatus.Failed,
                  message,
                ),
              );
            }
            return yield* Effect.failCause(cause);
          }),
        ),
      );
      return JobStatus.Success;
    });
  }

  handleActivityManualCreate(job: JobOf<JobName.ActivityManualCreate>): Effect.Effect<JobStatus, Error> {
    return Effect.gen(this, function* () {
      if (!job.userId) {
        return yield* Effect.fail(new Error('Manual activity job has no owner'));
      }
      const userId = job.userId;
      const manualChecksum = job.sourceId ? `strava:${job.sourceId}` : `manual:${job.id}`;
      const existing = yield* fromPromise(() => this.uploadRepository.getByChecksum(manualChecksum, userId));
      const legacyExisting =
        !existing && job.sourceId
          ? yield* fromPromise(() =>
              this.uploadRepository.hasManualActivity(
                { startedAt: new Date(job.startedAt), sport: job.activitySport, elapsedTime: job.elapsedTime },
                userId,
              ),
            )
          : false;
      const { images, takeoutImportId, takeoutItemKey } = job;
      if (existing || legacyExisting) {
        if (existing && images?.length) {
          yield* fromPromise(() =>
            this.jobRepository.queue({
              name: JobName.ActivityImageAttach,
              data: { uploadId: existing.id, images },
            }),
          );
        }
        if (takeoutImportId && takeoutItemKey) {
          yield* fromPromise(() =>
            this.takeoutRepository.completeItem(
              takeoutImportId,
              takeoutItemKey,
              TakeoutImportItemTerminalStatus.Duplicate,
            ),
          );
        }
        return JobStatus.Skipped;
      }

      const movingTime = job.movingTime ?? null;
      const distance = job.distance ?? null;
      const avgSpeed =
        job.avgSpeed ??
        (distance !== null && (movingTime ?? job.elapsedTime) > 0 ? distance / (movingTime ?? job.elapsedTime) : null);
      const createdId = yield* fromPromise(() =>
        this.databaseRepository.withTransaction(async (trx) => {
          await this.uploadRepository.create(
            {
              id: job.id,
              checksum: manualChecksum,
              original_name: 'Strava manual activity',
              byte_size: 0,
              storage_path: '',
              user_id: userId,
              status: 'parsed',
            },
            trx,
          );
          const id = await this.activityRepository.create(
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
            },
            trx,
          );
          await this.activityRepository.setMetrics(
            id,
            {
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
            trx,
          );
          await this.jobRepository.queue(
            { name: JobName.ActivityBestEffortCompute, data: { id } },
            { transaction: trx },
          );
          if (job.images?.length) {
            await this.jobRepository.queue(
              { name: JobName.ActivityImageAttach, data: { uploadId: job.id, images: job.images } },
              { transaction: trx },
            );
          }
          return id;
        }),
      );
      const activity = yield* fromPromise(() => this.activityRepository.getById(createdId));
      if (activity) {
        yield* fromPromise(() => this.eventRepository.emit('ActivityCreate', this.toActivityDto(activity)));
      }
      if (takeoutImportId && takeoutItemKey) {
        yield* fromPromise(() =>
          this.takeoutRepository.completeItem(
            takeoutImportId,
            takeoutItemKey,
            TakeoutImportItemTerminalStatus.Completed,
          ),
        );
      }
      return JobStatus.Success;
    });
  }

  /**
  Tells the owner's and followers' clients about an activity created inside another service's transaction.
  */
  announceCreated(id: string, uploadFileName?: string): Effect.Effect<void, Error> {
    return Effect.gen(this, function* () {
      const activity = yield* fromPromise(() => this.activityRepository.getById(id));
      if (activity) {
        yield* fromPromise(() =>
          this.eventRepository.emit('ActivityCreate', this.toActivityDto(activity, uploadFileName)),
        );
      }
    });
  }

  announceUpdated(id: string): Effect.Effect<void, Error> {
    return Effect.gen(this, function* () {
      const activity = yield* fromPromise(() => this.activityRepository.getById(id));
      if (activity) {
        yield* fromPromise(() => this.eventRepository.emit('ActivityUpdate', this.toActivityDto(activity)));
      }
    });
  }

  createDirectActivity(userId: string, input: DirectActivityCreateDto) {
    return Effect.gen(this, function* () {
      const activityId = yield* inTransaction(this.databaseRepository, (trx) =>
        this.createDirectActivityInTransaction(userId, input, trx),
      );
      const activity = yield* fromPromise(() => this.activityRepository.getById(activityId));
      if (!activity) {
        return yield* Effect.fail(new Error(`Activity ${activityId} disappeared immediately after it was created`));
      }
      const dto = this.toActivityDto(activity, 'Direct activity data');
      yield* fromPromise(() => this.eventRepository.emit('ActivityCreate', dto));
      return dto;
    });
  }

  createDirectActivityInTransaction(
    userId: string,
    input: DirectActivityCreateDto,
    transaction: KondisTransaction,
    source: { originalName?: string; checksumPrefix?: string } = {},
  ): Effect.Effect<string, Error> {
    return Effect.gen(this, function* () {
      this.validateTags(input.sport, input.tags);
      const uploadId = crypto.randomUUID();
      yield* fromPromise(() =>
        this.uploadRepository.create(
          {
            id: uploadId,
            checksum: `${source.checksumPrefix ?? 'direct'}:${uploadId}`,
            original_name: source.originalName ?? 'Direct activity data',
            byte_size: 0,
            storage_path: '',
            user_id: userId,
            status: 'parsed',
          },
          transaction,
        ),
      );
      const id = yield* fromPromise(() =>
        this.activityRepository.create(
          {
            activity: {
              id: crypto.randomUUID(),
              upload_id: uploadId,
              user_id: userId,
              sport: input.sport,
              name: input.name,
              description: input.description,
              tags: input.tags,
              started_at: new Date(input.startedAt),
              timezone_offset_minutes: input.timezoneOffsetMinutes,
            },
            streams: input.streams,
            laps: input.laps.map((lap) => ({
              lap_index: lap.lapIndex,
              started_at: lap.startedAt ? new Date(lap.startedAt) : null,
              elapsed_time: lap.elapsedTime,
              moving_time: lap.movingTime,
              distance: lap.distance,
              avg_hr: lap.avgHr,
              max_hr: lap.maxHr,
              avg_power: lap.avgPower,
              avg_speed_mps: lap.avgSpeedMps,
            })),
          },
          transaction,
        ),
      );
      yield* fromPromise(() =>
        this.activityRepository.setMetrics(
          id,
          {
            elapsed_time: input.metrics.elapsedTime,
            moving_time: input.metrics.movingTime,
            distance: input.metrics.distance,
            elevation_gain: input.metrics.elevationGain,
            elevation_loss: input.metrics.elevationLoss,
            avg_speed: input.metrics.avgSpeed,
            max_speed: input.metrics.maxSpeed,
            avg_hr: input.metrics.avgHr,
            max_hr: input.metrics.maxHr,
            avg_cadence: input.metrics.avgCadence,
            max_cadence: input.metrics.maxCadence,
            avg_power: input.metrics.avgPower,
            max_power: input.metrics.maxPower,
            normalized_power: input.metrics.normalizedPower,
            calories: input.metrics.calories,
          },
          transaction,
        ),
      );
      if (source.checksumPrefix !== STRENGTH_CHECKSUM_PREFIX) {
        yield* fromPromise(() =>
          this.jobRepository.queueAll(
            [
              { name: JobName.ActivityBestEffortCompute, data: { id } },
              { name: JobName.ActivityRouteMatchCompute, data: { id } },
            ],
            { transaction },
          ),
        );
      }
      return id;
    });
  }

  handleActivityMetricCompute({ id }: JobOf<JobName.ActivityMetricCompute>): Effect.Effect<JobStatus, Error> {
    return Effect.gen(this, function* () {
      const activity = yield* fromPromise(() => this.activityRepository.getById(id));
      if (!activity) {
        this.logger.warn(`Skipping metric computation for activity ${id}: no longer exists`);
        return JobStatus.Skipped;
      }

      const upload = yield* fromPromise(() => this.uploadRepository.getById(activity.upload_id));
      if (!upload) {
        this.logger.warn(`Skipping metric computation for activity ${id}: source upload no longer exists`);
        return JobStatus.Skipped;
      }

      // Strength workouts have no file and no streams; their metrics are written once when they finish.
      if (upload.checksum.startsWith(`${STRENGTH_CHECKSUM_PREFIX}:`)) {
        return JobStatus.Skipped;
      }
      const parsed = upload.storage_path
        ? this.activityFiles.compute(upload.storage_path, yield* this.activityFiles.read(upload.storage_path))
        : yield* this.computeStoredActivity(id, activity.started_at);
      const found = yield* fromPromise(() =>
        this.databaseRepository.withTransaction(async (trx) => {
          const activityFound = await this.activityRepository.setMetrics(id, this.toMetrics(parsed), trx);
          if (activityFound) {
            await this.jobRepository.queue(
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

      const updated = yield* fromPromise(() => this.activityRepository.getById(id));
      if (updated) {
        yield* fromPromise(() => this.eventRepository.emit('ActivityUpdate', this.toActivityDto(updated)));
      }
      this.logger.log(`Computed metrics for activity ${id}`);
      return JobStatus.Success;
    });
  }

  private computeStoredActivity(
    activityId: string,
    startedAt: Date | string,
  ): Effect.Effect<ReturnType<typeof parseFitMessages>, Error> {
    return Effect.gen(this, function* () {
      const streams = yield* fromPromise(() => this.activityRepository.getStreams(activityId));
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
  }: JobOf<JobName.ActivityParseQueueAll>): Effect.Effect<JobStatus, Error> {
    return Effect.gen(this, function* () {
      let after: string | undefined;
      let total = 0;

      for (;;) {
        const ids = yield* fromPromise(() =>
          this.uploadRepository.getIdsToParse({ force, after, limit: QUEUE_ALL_PAGE_SIZE }),
        );
        if (ids.length === 0) {
          break;
        }

        const jobs: JobItem[] = ids.map((id) => ({
          name: JobName.ActivityParse,
          data: { id, force },
        }));

        yield* fromPromise(() => this.jobRepository.queueAll(jobs));

        total += ids.length;
        after = ids.at(-1);
      }

      this.logger.log(`Queued ${total} upload(s) for parsing (force=${force})`);

      return JobStatus.Success;
    });
  }

  handleActivityBestEffortCompute({ id }: JobOf<JobName.ActivityBestEffortCompute>): Effect.Effect<JobStatus, Error> {
    return Effect.gen(this, function* () {
      const found = yield* fromPromise(() => this.activityRepository.recomputeBestEfforts(id));
      if (found === null) {
        this.logger.warn(`Skipping best-effort computation for activity ${id}: metrics are still pending`);
        return JobStatus.Skipped;
      }
      if (!found) {
        this.logger.warn(`Skipping best-effort computation for activity ${id}: no longer exists`);
        return JobStatus.Skipped;
      }

      yield* fromPromise(() => this.jobRepository.queue({ name: JobName.ActivityBestEffortRank, data: { id } }));
      this.logger.log(`Computed best efforts for activity ${id}`);
      return JobStatus.Success;
    });
  }

  handleActivityRouteMatchCompute({ id }: JobOf<JobName.ActivityRouteMatchCompute>): Effect.Effect<JobStatus, Error> {
    return Effect.gen(this, function* () {
      const found = yield* fromPromise(() => this.activityRepository.recomputeRouteMatches(id));
      if (!found) {
        this.logger.warn(`Skipping route-match computation for activity ${id}: no longer exists`);
        return JobStatus.Skipped;
      }

      this.logger.log(`Computed route matches for activity ${id}`);
      return JobStatus.Success;
    });
  }

  handleActivityBestEffortRank({ id }: JobOf<JobName.ActivityBestEffortRank> = {}): Effect.Effect<JobStatus, Error> {
    return Effect.gen(this, function* () {
      yield* fromPromise(() => this.jobRepository.discardQueuedDuplicates(JobName.ActivityBestEffortRank));
      yield* fromPromise(() => this.activityRepository.refreshBestEffortRankings());
      if (id) {
        const [updated, storedEfforts] = yield* Effect.all(
          [
            fromPromise(() => this.activityRepository.getById(id)),
            fromPromise(() => this.activityRepository.getBestEfforts(id)),
          ],
          { concurrency: 'unbounded' },
        );
        if (updated) {
          yield* Effect.all(
            [
              fromPromise(() => this.eventRepository.emit('ActivityUpdate', this.toActivityDto(updated))),
              fromPromise(() =>
                this.eventRepository.emit('ActivityBestEffortsAvailable', {
                  id,
                  bestEfforts:
                    updated.best_efforts_computed_at === null
                      ? null
                      : this.toDetailBestEfforts(storedEfforts, updated.sport),
                }),
              ),
            ],
            { concurrency: 'unbounded' },
          );
        }
      }
      this.logger.log('Refreshed best-effort rankings');
      return JobStatus.Success;
    });
  }

  handleActivityDelete({ id }: JobOf<JobName.ActivityDelete>): Effect.Effect<JobStatus, Error> {
    return Effect.gen(this, function* () {
      const activity = yield* fromPromise(() => this.activityRepository.getById(id));
      if (!activity) {
        return JobStatus.Skipped;
      }

      const upload = yield* fromPromise(() => this.uploadRepository.getById(activity.upload_id));
      const activityImages = yield* fromPromise(() => this.mediaRepository.listForActivity(activity.id));
      const imageFiles = yield* fromPromise(() =>
        Promise.all(activityImages.map((image) => this.mediaRepository.getFiles(image.id))),
      );

      yield* fromPromise(() =>
        this.databaseRepository.withTransaction(async (trx) => {
          // Cascades to the activity, its streams and its laps.
          await this.uploadRepository.delete(activity.upload_id, trx);

          if (activity.strength && activity.user_id) {
            await this.jobRepository.queue(
              { name: JobName.StrengthRecordsRecompute, data: { userId: activity.user_id } },
              { transaction: trx },
            );
          }

          if (upload) {
            await this.jobRepository.queue(
              {
                name: JobName.FileDelete,
                data: {
                  paths: [upload.storage_path, ...imageFiles.flat().map((file) => file.storage_path)].filter(Boolean),
                },
              },
              { transaction: trx },
            );
          }

          await this.jobRepository.queue({ name: JobName.ActivityBestEffortRank, data: {} }, { transaction: trx });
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
    }: { cursor?: string; limit?: number; search?: string; tags?: string; tagMatch?: 'any' | 'all' },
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
      const rows = yield* fromPromise(() =>
        this.activityRepository.listRecentPage({
          limit: limit + 1,
          cursor: cursor ? this.decodeActivityCursor(cursor) : undefined,
          search: normalizedSearch,
          userId: ownerFilter,
          feedUserId,
          tags,
          tagMatch,
        }),
      );
      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      const last = page.at(-1);
      const [topBestEfforts, achievementCounts] = yield* Effect.all(
        [
          this.topBestEffortsForActivities(page),
          fromPromise(() =>
            page.length > 0
              ? this.activityRepository.countTopBestEfforts([...new Set(page.map(({ id }) => id))])
              : Promise.resolve([]),
          ),
        ],
        { concurrency: 'unbounded' },
      );
      const achievementCountByActivity = new Map(
        achievementCounts.map(({ activity_id, achievement_count }) => [activity_id, achievement_count]),
      );
      const imagesByActivity = yield* Effect.forEach(
        page,
        (row) => this.listImageDtos(row.id, feedUserId ? undefined : userId),
        { concurrency: 'unbounded' },
      );

      return {
        activities: page.map((row, index) => ({
          ...this.toActivityDto(row),
          track: this.toTrack(row.track_geojson),
          topBestEfforts: row.best_efforts_computed_at === null ? null : (topBestEfforts.get(row.id) ?? []),
          achievementCount:
            row.best_efforts_computed_at === null ? null : (achievementCountByActivity.get(row.id) ?? 0),
          images: imagesByActivity[index],
        })),
        nextCursor: hasMore && last ? this.encodeActivityCursor(last.started_at, last.id) : null,
        total: yield* fromPromise(() =>
          this.activityRepository.count(normalizedSearch, ownerFilter, tags, tagMatch, feedUserId),
        ),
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
    query: { cursor?: string; limit?: number; search?: string; tags?: string; tagMatch?: 'any' | 'all' },
  ) {
    return Effect.gen(this, function* () {
      if (!(yield* fromPromise(() => this.socialRepository.canViewUser(viewerId, targetId)))) {
        return yield* Effect.fail(new NotFoundError({ message: 'Person does not exist' }));
      }
      return yield* this.decorateSocialActivities(yield* this.listRecent(query, targetId), viewerId, targetId);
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
        [
          fromPromise(() => this.socialRepository.activityEngagement(ids, viewerId)),
          Effect.forEach(userIds, (id) => fromPromise(() => this.socialRepository.getUser(id)), {
            concurrency: 'unbounded',
          }),
        ],
        { concurrency: 'unbounded' },
      );
      const userMap = new Map(users.filter((user): user is SocialUser => !!user).map((user) => [user.id, user]));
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

  listBestEfforts(sport: BestEffortSport, type: BestEffortType, userId?: string) {
    return Effect.gen(this, function* () {
      const definitions = sport === 'run' ? RUNNING_BEST_EFFORTS : CYCLING_BEST_EFFORTS;
      const selected = definitions.find((effort) => effort.type === type);
      if (!selected) {
        return yield* Effect.fail(
          new BadRequestError({ message: `${type} is not a supported ${sport} best-effort distance` }),
        );
      }
      const sports = [...BEST_EFFORT_SPORTS[sport]];
      const [rows, availableRows] = yield* Effect.all(
        [
          fromPromise(() => this.activityRepository.listBestEfforts(type, sports, userId)),
          fromPromise(() => this.activityRepository.listAvailableBestEffortTypes(sports, userId)),
        ],
        { concurrency: 'unbounded' },
      );
      const availableTypes = new Set(availableRows.map((row) => row.type));

      return {
        sport,
        type: selected.type,
        valueKind: selected.valueKind,
        higherIsBetter: selected.higherIsBetter,
        distance: 'distance' in selected ? selected.distance : null,
        duration: 'duration' in selected ? selected.duration : null,
        options: definitions
          .filter((definition) => availableTypes.has(definition.type))
          .map((definition) => ({
            type: definition.type,
            valueKind: definition.valueKind,
          })),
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

  getById(id: string, userId?: string) {
    return Effect.gen(this, function* () {
      if (userId && !(yield* fromPromise(() => this.socialRepository.canViewActivity(id, userId)))) {
        return;
      }
      const row = yield* fromPromise(() => this.activityRepository.getDetailById(id));
      if (!row) {
        return;
      }

      const supportsActivityAnalysis =
        BEST_EFFORT_SPORTS.run.includes(row.sport) || CYCLING_ANALYSIS_SPORTS.has(row.sport);
      const [storedEfforts, streams, images] = yield* Effect.all(
        [
          fromPromise(() => this.activityRepository.getBestEfforts(id)),
          fromPromise(() => (supportsActivityAnalysis ? this.activityRepository.getStreams(id) : Promise.resolve([]))),
          fromPromise(() => this.mediaRepository.listForActivity(row.id)),
        ],
        { concurrency: 'unbounded' },
      );
      const track = this.toTrack(row.detail_track_geojson ?? row.track_geojson);
      const athlete = row.user_id ? yield* fromPromise(() => this.socialRepository.getUser(row.user_id)) : undefined;

      const detail = {
        ...this.toActivityDto(row),
        ...(athlete && { athlete }),
        track,
        analysis: supportsActivityAnalysis ? buildActivityAnalysis(streams) : null,
        matchedRouteCount: row.route_matches_computed_at === null ? null : Number(row.matched_route_count),
        bestEfforts: row.best_efforts_computed_at === null ? null : this.toDetailBestEfforts(storedEfforts, row.sport),
        images: yield* Effect.forEach(
          images.filter((image) => image.status === 'ready'),
          (image) => this.toImageDto(image),
          { concurrency: 'unbounded' },
        ),
      };
      if (!userId) {
        return detail;
      }
      const engagements = yield* fromPromise(() => this.socialRepository.activityEngagement([id], userId));
      const engagement = engagements[0];
      return {
        ...detail,
        likeCount: Number(engagement?.like_count ?? 0),
        commentCount: Number(engagement?.comment_count ?? 0),
        viewerLiked: !!engagement?.viewer_liked,
      };
    });
  }

  private listImageDtos(activityId: string, userId?: string) {
    return Effect.gen(this, function* () {
      const images = yield* fromPromise(() => this.mediaRepository.listForActivity(activityId, userId));
      return yield* Effect.forEach(
        images.filter((image) => image.status === 'ready'),
        (image) => this.toImageDto(image),
        { concurrency: 'unbounded' },
      );
    });
  }

  private toImageDto(image: ActivityImage) {
    return Effect.gen(this, function* () {
      const files = yield* fromPromise(() => this.mediaRepository.getFiles(image.id));
      const fileUrl = (variant: 'thumbnail' | 'preview' | 'original'): string | null => {
        const file = files.find((candidate) => candidate.variant === variant);
        return file
          ? publicMediaUrl(this.mediaBaseUrl, file.storage_path, `/api/v1/activity-images/${image.id}/${variant}`)
          : null;
      };
      return {
        id: image.id,
        caption: image.caption,
        sortOrder: image.sort_order,
        width: image.width,
        height: image.height,
        status: image.status,
        thumbnail: fileUrl('thumbnail'),
        preview: fileUrl('preview'),
        original: fileUrl('original'),
      };
    });
  }

  listMatchedRoutes(id: string, userId?: string) {
    return Effect.gen(this, function* () {
      const activity = yield* fromPromise(() => this.activityRepository.getById(id, userId));
      if (!activity) {
        return;
      }

      const matches = yield* fromPromise(() => this.activityRepository.listMatchedRoutes(id, userId));
      return {
        sourceActivityId: id,
        activities:
          activity.route_matches_computed_at === null ? null : matches.map((match) => this.toActivityDto(match)),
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
      const updatedDto = this.toActivityDto(updated);
      yield* fromPromise(() => this.eventRepository.emit('ActivityUpdate', updatedDto));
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
      tags?: ActivityTag[];
      expectedRevision?: number;
    },
    transaction: KondisTransaction,
  ) {
    return Effect.gen(this, function* () {
      const current = yield* fromPromise(() => this.activityRepository.getByIdForUpdate(id, userId, transaction));
      if (!current) {
        return;
      }
      if (input.expectedRevision !== undefined && current.revision !== input.expectedRevision) {
        return yield* Effect.fail(
          new ConflictError({ message: 'Activity changed. Fetch it again and retry with its current revision' }),
        );
      }

      const mapped: UpdateActivityInput = {};

      if (input.name === undefined) {
        // no-op
      } else {
        mapped.name = input.name;
      }

      if (input.description === undefined) {
        // no-op
      } else {
        mapped.description = input.description;
      }

      if (input.sport === undefined) {
        // no-op
      } else {
        mapped.sport = input.sport;
      }

      if (input.startedAt === undefined) {
        // no-op
      } else {
        mapped.started_at = input.startedAt;
      }

      if (input.excludeFromRankings !== undefined) {
        mapped.exclude_from_rankings = input.excludeFromRankings;
      }

      if (input.tags !== undefined) {
        const tags = [...new Set(input.tags)];
        if (tags.some((tag) => !ACTIVITY_TAG_IDS.includes(tag))) {
          return yield* Effect.fail(new BadRequestError({ message: 'Unknown activity tag' }));
        }
        mapped.tags = tags;
      }

      this.validateTags(input.sport ?? current.sport, mapped.tags ?? current.tags);

      const updated = yield* fromPromise(() => this.activityRepository.update(id, mapped, userId, transaction));
      const needsBestEffortCompute =
        updated !== undefined &&
        (input.sport !== undefined || input.tags !== undefined || input.excludeFromRankings !== undefined);
      const needsRouteMatchCompute =
        updated !== undefined && (input.sport !== undefined || input.excludeFromRankings !== undefined);
      const needsRankRefresh =
        updated !== undefined && (input.excludeFromRankings !== undefined || input.startedAt !== undefined);
      if (needsBestEffortCompute || needsRouteMatchCompute) {
        const jobs: JobItem[] = [];
        if (needsBestEffortCompute) {
          jobs.push({ name: JobName.ActivityBestEffortCompute, data: { id } });
        }
        if (needsRouteMatchCompute) {
          jobs.push({ name: JobName.ActivityRouteMatchCompute, data: { id } });
        }
        if (needsRankRefresh && !needsBestEffortCompute) {
          jobs.push({ name: JobName.ActivityBestEffortRank, data: {} });
        }
        yield* fromPromise(() => this.jobRepository.queueAll(jobs, { transaction }));
      } else if (needsRankRefresh) {
        yield* fromPromise(() =>
          this.jobRepository.queue({ name: JobName.ActivityBestEffortRank, data: {} }, { transaction }),
        );
      }
      return updated;
    });
  }

  deleteById(id: string, userId?: string): Effect.Effect<boolean, Error> {
    return Effect.gen(this, function* () {
      if (!(yield* fromPromise(() => this.activityRepository.getById(id, userId)))) {
        return false;
      }
      const status = yield* this.handleActivityDelete({ id });
      return status !== JobStatus.Skipped;
    });
  }

  private toActivityDto(activity: ActivityRecord, uploadFileName?: string) {
    const {
      metrics,
      strength,
      metrics_computed_at: metricsComputedAt,
      best_efforts_computed_at: _bestEffortsComputedAt,
      route_matches_computed_at: _routeMatchesComputedAt,
      ...core
    } = activity;
    const camelCased = Object.fromEntries(
      Object.entries(core).map(([key, value]) => [
        key.replaceAll(/_([a-z0-9])/g, (_, character: string) => character.toUpperCase()),
        value,
      ]),
    );
    const camelCasedMetrics = metrics
      ? Object.fromEntries(
          Object.entries(metrics).map(([key, value]) => [
            key.replaceAll(/_([a-z0-9])/g, (_, character: string) => character.toUpperCase()),
            value,
          ]),
        )
      : null;

    return ActivitySchema.parse({
      ...camelCased,
      ...(strength && { strength }),
      ...(uploadFileName && { uploadFileName }),
      metrics: metricsComputedAt === null ? null : camelCasedMetrics,
      startedAt: this.toIsoString(activity.started_at),
      createdAt: this.toIsoString(activity.created_at),
      updatedAt: this.toIsoString(activity.updated_at),
    });
  }

  private toDetailBestEfforts(
    storedEfforts: Awaited<ReturnType<ActivityRepository['getBestEfforts']>>,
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
      if (activityIds.size === 0) {
        return result;
      }

      const rows = yield* fromPromise(() => this.activityRepository.listTopBestEfforts([...activityIds]));
      for (const row of rows) {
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
      return result;
    });
  }

  private encodeActivityCursor(startedAt: Timestamp, id: string): string {
    return encodeCursor(JSON.stringify([this.toIsoString(startedAt), id]));
  }

  private decodeActivityCursor(cursor: string): { startedAt: Date; id: string } {
    try {
      const value: unknown = JSON.parse(decodeCursor(cursor));
      if (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== 'string' || typeof value[1] !== 'string') {
        throw new Error('Unexpected cursor value');
      }

      const startedAt = new Date(value[0]);
      if (Number.isNaN(startedAt.getTime()) || value[1].length === 0) {
        throw new Error('Unexpected cursor value');
      }
      return { startedAt, id: value[1] };
    } catch (error) {
      throw new BadRequestError({ message: 'Invalid activity cursor', cause: error });
    }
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
