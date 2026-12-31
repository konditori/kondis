import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import type { JobRepository } from 'src/contracts/job.repository';
import { ActivityMapType, ActivityType, JobName, JobStatus, StreamType } from 'src/enum';
import { JobError } from 'src/errors';
import { type ActivityRepository } from 'src/repositories/activity.repository';
import { type DatabaseRepository } from 'src/repositories/database.repository';
import { FitDecodeError, type FitRepository } from 'src/repositories/fit.repository';
import { type GpxRepository } from 'src/repositories/gpx.repository';
import { type MediaRepository } from 'src/repositories/media.repository';
import { type FileSystemStorageRepository } from 'src/repositories/node/filesystem-storage.repository';
import { type PostgresRealtimeRepository } from 'src/repositories/node/postgres-realtime.repository';
import { type TakeoutRepository } from 'src/repositories/takeout.repository';
import { type TcxRepository } from 'src/repositories/tcx.repository';
import { type UploadRepository } from 'src/repositories/upload.repository';
import { ActivityService } from 'src/services/activity.service';
import { newServiceDeps, newTestService } from 'test/utils';

const UPLOAD_ID = '00000000-0000-4000-8000-000000000001';
const ACTIVITY_ID = '00000000-0000-4000-8000-000000000002';
const USER_ID = '00000000-0000-4000-8000-000000000003';
const OTHER_USER_ID = '00000000-0000-4000-8000-000000000004';

const anUpload = (overrides: Record<string, unknown> = {}) => ({
  id: UPLOAD_ID,
  checksum: 'sha1:abcd',
  storage_path: 'ab/cd/abcd.fit',
  ...overrides,
});

describe('ActivityService', () => {
  const getUploadById = vi.fn();
  const setStatus = vi.fn(async () => {});
  const deleteUpload = vi.fn(async () => {});
  const getIdsToParse = vi.fn<(options: { force: boolean; after?: string; limit: number }) => Promise<string[]>>();

  const readLimited = vi.fn<(relativePath: string, maximumBytes: number) => Promise<Buffer>>();

  const getActivityById = vi.fn();
  const getActivityByIdForUpdate = vi.fn();
  const getByUploadId = vi.fn();
  const createActivity = vi.fn<(input: unknown, executor?: unknown) => Promise<string>>();
  const replaceRecording = vi.fn(async () => {});
  const setMetrics = vi.fn<(id: string, metrics: unknown, executor?: unknown) => Promise<boolean>>();
  const recomputeBestEfforts = vi.fn<(id: string) => Promise<'missing' | 'pending' | { userId: string }>>();
  const lockRouteMatches = vi.fn(async () => {});
  const removeRouteMatches = vi.fn(async () => {});
  const completeItem = vi.fn(async () => {});
  const recomputeRouteMatches = vi.fn<(ids: readonly string[], transaction?: unknown) => Promise<string[]>>();
  const refreshBestEffortRankings = vi.fn(async () => {});
  const getStreams = vi.fn();
  const getByIds = vi.fn<(ids: readonly string[]) => Promise<unknown[]>>();
  const getBestEffortsOf = vi.fn<(ids: readonly string[]) => Promise<unknown[]>>();
  const updateActivity = vi.fn();

  const withTransaction = vi.fn(async (fn: (trx: unknown) => Promise<unknown>) => fn('trx'));
  const emitEvent = vi.fn(async () => {});

  const queue = vi.fn(async () => {});
  const queueAll = vi.fn(async () => {});
  const takeQueued = vi.fn<(name: JobName, options?: unknown) => Promise<unknown[]>>();
  const countUnfinished = vi.fn<(names: readonly JobName[], limit: number) => Promise<number>>();

  const decode = vi.fn();
  const decodeGpx = vi.fn();
  const decodeTcx = vi.fn();

  const uploadRepository = {
    getById: getUploadById,
    setStatus,
    delete: deleteUpload,
    getIdsToParse,
  } as unknown as UploadRepository;

  const storageRepository = { readLimited } as unknown as FileSystemStorageRepository;

  const activityRepository = {
    getById: getActivityById,
    getByIdForUpdate: getActivityByIdForUpdate,
    getByUploadId,
    create: createActivity,
    replaceRecording,
    setMetrics,
    recomputeBestEfforts,
    lockRouteMatches,
    removeRouteMatches,
    recomputeRouteMatches,
    refreshBestEffortRankings,
    getStreams,
    getByIds,
    getBestEffortsOf,
    update: updateActivity,
  } as unknown as ActivityRepository;

  const databaseRepository = { withTransaction } as unknown as DatabaseRepository;
  const eventRepository = { emit: emitEvent } as unknown as PostgresRealtimeRepository;
  const startsDelayedJobsOnTime = vi.fn(() => true);
  const jobRepository = {
    queue,
    queueAll,
    takeQueued,
    countUnfinished,
    startsDelayedJobsOnTime,
  } as unknown as JobRepository;
  const fitRepository = { decode } as unknown as FitRepository;
  const gpxRepository = { decode: decodeGpx } as unknown as GpxRepository;
  const tcxRepository = { decode: decodeTcx } as unknown as TcxRepository;
  const mediaRepository = {
    listForActivity: vi.fn(() => Promise.resolve([])),
    getFiles: vi.fn(() => Promise.resolve([])),
  } as unknown as MediaRepository;

  const serviceDependencies = newServiceDeps({
    uploadRepository,
    storageRepository,
    activityRepository,
    databaseRepository,
    eventRepository,
    jobRepository,
    fitRepository,
    gpxRepository,
    tcxRepository,
    mediaRepository,
    takeoutRepository: { completeItem } as unknown as TakeoutRepository,
  });
  const setup = () =>
    newTestService(ActivityService, [serviceDependencies], {
      uploadRepository,
      storageRepository,
      activityRepository,
      databaseRepository,
      eventRepository,
      jobRepository,
      fitRepository,
      gpxRepository,
      tcxRepository,
    });
  const makeService = () => setup().sut;

  const decodesTo = (startedAt = new Date('2024-03-01T06:00:00.000Z')) => {
    decode.mockReturnValue({ recordMesgs: [{ timestamp: startedAt, heartRate: 120 }] });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    getUploadById.mockResolvedValue(anUpload());
    getByUploadId.mockImplementation(() =>
      Promise.resolve(
        createActivity.mock.calls.length > 0
          ? {
              id: ACTIVITY_ID,
              upload_id: UPLOAD_ID,
              sport: 'run',
              name: null,
              description: null,
              started_at: new Date('2024-03-01T06:00:00.000Z'),
              timezone_offset_minutes: null,
              location: null,
              tags: [],
              metrics_computed_at: null,
              best_efforts_computed_at: null,
              exclude_from_rankings: false,
              map_type: null,
              route_matches_computed_at: null,
              metrics: null,
              created_at: new Date('2024-03-01T06:00:01.000Z'),
              updated_at: new Date('2024-03-01T06:00:01.000Z'),
            }
          : undefined,
      ),
    );
    getActivityById.mockResolvedValue(undefined);
    getActivityByIdForUpdate.mockResolvedValue(undefined);
    getIdsToParse.mockResolvedValue([]);
    createActivity.mockResolvedValue(ACTIVITY_ID);
    setMetrics.mockResolvedValue(true);
    recomputeBestEfforts.mockResolvedValue({ userId: USER_ID });
    takeQueued.mockResolvedValue([]);
    // The job that asks is itself one of the unfinished jobs.
    countUnfinished.mockResolvedValue(1);
    startsDelayedJobsOnTime.mockReturnValue(true);
    recomputeRouteMatches.mockImplementation((ids) => Promise.resolve([...ids]));
    getByIds.mockResolvedValue([]);
    getBestEffortsOf.mockResolvedValue([]);
    updateActivity.mockResolvedValue(undefined);
    readLimited.mockResolvedValue(Buffer.from('not actually a fit file'));
    decodesTo();
    decodeGpx.mockReturnValue({ recordMesgs: [{ timestamp: new Date('2024-03-01T06:00:00.000Z'), heartRate: 120 }] });
    decodeTcx.mockReturnValue({ recordMesgs: [{ timestamp: new Date('2024-03-01T06:00:00.000Z'), heartRate: 120 }] });
  });

  describe('activity ownership', () => {
    it('emits browser activity updates only after the mutation transaction succeeds', async () => {
      const order: string[] = [];
      getActivityByIdForUpdate.mockResolvedValue({ sport: ActivityType.Run, tags: [], revision: 1 });
      updateActivity.mockResolvedValue({
        id: ACTIVITY_ID,
        upload_id: UPLOAD_ID,
        sport: ActivityType.Run,
        name: 'changed',
        description: null,
        started_at: new Date('2026-09-17T12:00:00.000Z'),
        timezone_offset_minutes: null,
        location: null,
        tags: [],
        metrics_computed_at: null,
        best_efforts_computed_at: null,
        exclude_from_rankings: false,
        map_type: null,
        route_matches_computed_at: null,
        metrics: null,
        revision: 2,
        created_at: new Date('2026-09-17T12:00:00.000Z'),
        updated_at: new Date('2026-09-17T12:00:00.000Z'),
      });
      withTransaction.mockImplementationOnce(async (callback) => {
        const result = await callback('trx');
        order.push('committed');
        return result;
      });
      emitEvent.mockImplementationOnce(() => {
        order.push('event');
        return Promise.resolve();
      });

      await makeService().updateById(ACTIVITY_ID, 'another-user', { name: 'changed' });

      expect(order).toEqual(['committed', 'event']);
      expect(emitEvent).toHaveBeenCalledWith(
        'ActivityUpdate',
        expect.objectContaining({ id: ACTIVITY_ID, name: 'changed' }),
      );
    });

    const stored = {
      user_id: USER_ID,
      name: 'Morning run',
      description: null,
      sport: ActivityType.Run,
      started_at: new Date('2026-09-17T06:00:00.000Z'),
      exclude_from_rankings: false,
      map_type: null,
      tags: ['race', 'commute'],
      revision: 1,
    };
    // What the web, Android and iOS editors send on every save, with nothing changed.
    const editor = {
      name: 'Morning run',
      description: null,
      sport: ActivityType.Run,
      excludeFromRankings: false,
      mapType: null,
      tags: ['commute', 'race'] as Array<'commute' | 'race'>,
    };
    const bestEffortCompute = { name: JobName.ActivityBestEffortCompute, data: { id: ACTIVITY_ID } };
    const routeMatchCompute = { name: JobName.ActivityRouteMatchCompute, data: { id: ACTIVITY_ID } };
    const rank = { name: JobName.ActivityBestEffortRank, data: { id: ACTIVITY_ID, userId: USER_ID } };
    const startedAt = new Date('2026-09-17T12:00:00.000Z');

    it.each([
      ['sport', { sport: ActivityType.Ride }, { sport: ActivityType.Ride }, [bestEffortCompute, routeMatchCompute]],
      ['ranking exclusion', { excludeFromRankings: true }, { exclude_from_rankings: true }, [rank, routeMatchCompute]],
      ['start date', { startedAt }, { started_at: startedAt }, [rank]],
      [
        'sport and start date',
        { sport: ActivityType.TrailRun, startedAt },
        { sport: ActivityType.TrailRun, started_at: startedAt },
        [bestEffortCompute, routeMatchCompute],
      ],
    ])('stores a changed %s and queues what depends on it', async (_change, input, expected, expectedJobs) => {
      getActivityByIdForUpdate.mockResolvedValue(stored);
      updateActivity.mockResolvedValue({ revision: 2 });

      await makeService().updateByIdInTransaction(ACTIVITY_ID, USER_ID, { ...editor, ...input }, 'trx' as never);

      expect(updateActivity).toHaveBeenCalledExactlyOnceWith(ACTIVITY_ID, expected, USER_ID, 'trx');
      expect(queueAll).toHaveBeenCalledExactlyOnceWith(expectedJobs, { transaction: 'trx' });
      expect(queue).not.toHaveBeenCalled();
    });

    it.each([
      ['name', { name: 'Evening run' }, { name: 'Evening run' }],
      ['description', { description: 'Wet' }, { description: 'Wet' }],
      ['map type', { mapType: ActivityMapType.Heatmap }, { map_type: ActivityMapType.Heatmap }],
      ['tag list', { tags: ['race'] as Array<'race'> }, { tags: ['race'] }],
    ])('stores a changed %s without computing anything again', async (_change, input, expected) => {
      getActivityByIdForUpdate.mockResolvedValue(stored);
      updateActivity.mockResolvedValue({ revision: 2 });

      await makeService().updateByIdInTransaction(ACTIVITY_ID, USER_ID, { ...editor, ...input }, 'trx' as never);

      expect(updateActivity).toHaveBeenCalledExactlyOnceWith(ACTIVITY_ID, expected, USER_ID, 'trx');
      expect(queueAll).not.toHaveBeenCalled();
      expect(queue).not.toHaveBeenCalled();
    });

    it('answers a save that changes nothing with the activity as it is', async () => {
      const activity = { id: ACTIVITY_ID, revision: 1 };
      getActivityByIdForUpdate.mockResolvedValue(stored);
      getActivityById.mockResolvedValue(activity);

      await expect(
        makeService().updateByIdInTransaction(
          ACTIVITY_ID,
          USER_ID,
          { ...editor, startedAt: new Date(stored.started_at) },
          'trx' as never,
        ),
      ).resolves.toBe(activity);

      expect(getActivityById).toHaveBeenCalledWith(ACTIVITY_ID, USER_ID, 'trx');
      expect(updateActivity).not.toHaveBeenCalled();
      expect(queueAll).not.toHaveBeenCalled();
      expect(queue).not.toHaveBeenCalled();
    });
  });

  describe('handleActivityParse', () => {
    it('skips an upload that no longer exists', async () => {
      getUploadById.mockResolvedValue(undefined);

      await expect(makeService().handleActivityParse({ id: UPLOAD_ID })).resolves.toBe(JobStatus.Skipped);
      expect(readLimited).not.toHaveBeenCalled();
    });

    it('skips an upload that already produced an activity', async () => {
      getByUploadId.mockResolvedValue({
        id: 'activity-1',
        metrics_computed_at: new Date(),
        best_efforts_computed_at: new Date(),
        exclude_from_rankings: false,
        map_type: null,
        route_matches_computed_at: new Date(),
      });

      await expect(makeService().handleActivityParse({ id: UPLOAD_ID })).resolves.toBe(JobStatus.Skipped);
      expect(replaceRecording).not.toHaveBeenCalled();
      expect(createActivity).not.toHaveBeenCalled();
      expect(queueAll).not.toHaveBeenCalled();
      expect(setStatus).toHaveBeenCalledWith(UPLOAD_ID, 'parsed');
    });

    it('repairs missing analysis jobs for an existing activity', async () => {
      getByUploadId.mockResolvedValue({
        id: ACTIVITY_ID,
        metrics_computed_at: null,
        best_efforts_computed_at: null,
        exclude_from_rankings: false,
        map_type: null,
        route_matches_computed_at: null,
      });

      await expect(makeService().handleActivityParse({ id: UPLOAD_ID })).resolves.toBe(JobStatus.Skipped);

      expect(queueAll).toHaveBeenCalledWith([
        { name: JobName.ActivityMetricCompute, data: { id: ACTIVITY_ID } },
        { name: JobName.ActivityRouteMatchCompute, data: { id: ACTIVITY_ID } },
      ]);
      expect(readLimited).not.toHaveBeenCalled();
    });

    it('replaces only what came from the file when forced', async () => {
      getByUploadId.mockResolvedValue({ id: ACTIVITY_ID });
      getActivityByIdForUpdate.mockResolvedValue({ sport: ActivityType.RollerSki, user_id: USER_ID });

      await expect(makeService().handleActivityParse({ id: UPLOAD_ID, force: true })).resolves.toBe(JobStatus.Success);

      expect(createActivity).not.toHaveBeenCalled();
      expect(replaceRecording).toHaveBeenCalledExactlyOnceWith(
        ACTIVITY_ID,
        expect.objectContaining({
          sport: ActivityType.RollerSki,
          metrics: expect.objectContaining({ elapsed_time: expect.any(Number) }),
        }),
        'trx',
      );
      // The old efforts may be of types the new ones are not, so the ranking is not told that this one was only added.
      expect(queueAll).toHaveBeenCalledExactlyOnceWith(
        [
          { name: JobName.ActivityBestEffortRank, data: { id: ACTIVITY_ID, userId: USER_ID } },
          { name: JobName.ActivityRouteMatchCompute, data: { id: ACTIVITY_ID } },
        ],
        { transaction: 'trx' },
      );
    });

    it('leaves the activity and its upload alone when a forced parse cannot read the file', async () => {
      getByUploadId.mockResolvedValue({ id: ACTIVITY_ID });
      readLimited.mockRejectedValue(new Error('no such file'));

      await expect(makeService().handleActivityParse({ id: UPLOAD_ID, force: true })).rejects.toThrow('no such file');

      expect(withTransaction).not.toHaveBeenCalled();
      expect(replaceRecording).not.toHaveBeenCalled();
      expect(setStatus).not.toHaveBeenCalled();
    });

    it('skips a forced parse of an activity that is deleted meanwhile', async () => {
      getByUploadId.mockResolvedValue({ id: ACTIVITY_ID });

      await expect(makeService().handleActivityParse({ id: UPLOAD_ID, force: true })).resolves.toBe(JobStatus.Skipped);

      expect(replaceRecording).not.toHaveBeenCalled();
      expect(queueAll).not.toHaveBeenCalled();
    });

    it('reads, decodes and stores the activity, then marks the upload parsed', async () => {
      const contents = Buffer.from('fit bytes');
      readLimited.mockResolvedValue(contents);

      await expect(makeService().handleActivityParse({ id: UPLOAD_ID })).resolves.toBe(JobStatus.Success);

      expect(readLimited).toHaveBeenCalledWith('ab/cd/abcd.fit', UPLOAD_LIMITS.activityFileBytes);
      expect(decode).toHaveBeenCalledWith(contents);
      expect(decode).toHaveBeenCalledTimes(1);
      expect(decodeTcx).not.toHaveBeenCalled();
      // The statement that creates the activity also stores its metrics and best efforts and completes the upload.
      expect(createActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          activity: expect.objectContaining({ upload_id: UPLOAD_ID }),
          metrics: expect.objectContaining({ elapsed_time: expect.any(Number) }),
          completesUpload: true,
        }),
        'trx',
      );
      expect(setMetrics).not.toHaveBeenCalled();
      expect(setStatus).not.toHaveBeenCalled();
      expect(queueAll).toHaveBeenCalledExactlyOnceWith(
        expect.toSatisfy((jobs: { name: JobName }[]) => {
          const names = jobs.map(({ name }) => name).toSorted();
          return names.join(',') === [JobName.ActivityBestEffortRank, JobName.ActivityRouteMatchCompute].join(',');
        }),
        { transaction: 'trx', delaySeconds: 0 },
      );
      expect(emitEvent).toHaveBeenCalledWith('ActivityCreate', expect.objectContaining({ id: ACTIVITY_ID }));
    });

    it('puts the analysis of an imported activity off, so that one run does it for many', async () => {
      const job = { id: UPLOAD_ID, takeoutImportId: 'import', takeoutItemKey: 'activity:1.fit' };

      await expect(makeService().handleActivityParse(job)).resolves.toBe(JobStatus.Success);
      expect(queueAll).toHaveBeenCalledExactlyOnceWith(expect.any(Array), { transaction: 'trx', delaySeconds: 3 });

      queueAll.mockClear();
      createActivity.mockClear();
      startsDelayedJobsOnTime.mockReturnValue(false);
      await expect(makeService().handleActivityParse(job)).resolves.toBe(JobStatus.Success);
      expect(queueAll).toHaveBeenCalledExactlyOnceWith(expect.any(Array), { transaction: 'trx', delaySeconds: 0 });
    });

    it('uses an activity name supplied by an import job', async () => {
      await expect(
        makeService().handleActivityParse({
          id: UPLOAD_ID,
          activityName: 'Forest walk',
          activityDescription: 'A walk in the woods',
          activitySport: ActivityType.RollerSki,
        }),
      ).resolves.toBe(JobStatus.Success);

      expect(createActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          activity: expect.objectContaining({
            name: 'Forest walk',
            description: 'A walk in the woods',
            sport: ActivityType.RollerSki,
          }),
        }),
        'trx',
      );
    });

    it.each([
      ['tcx', decodeTcx],
      ['gpx', decodeGpx],
    ])('uses the matching decoder for .%s uploads', async (extension, decoder) => {
      getUploadById.mockResolvedValue(anUpload({ storage_path: `ab/cd/abcd.${extension}` }));
      const contents = Buffer.from(`<${extension} />`);
      readLimited.mockResolvedValue(contents);

      await expect(makeService().handleActivityParse({ id: UPLOAD_ID })).resolves.toBe(JobStatus.Success);

      expect(readLimited).toHaveBeenCalledWith(`ab/cd/abcd.${extension}`, UPLOAD_LIMITS.activityFileBytes);
      expect(decode).not.toHaveBeenCalled();
      expect(decoder).toHaveBeenCalledWith(contents);
      expect(createActivity).toHaveBeenCalledOnce();
    });

    it('records the failure on the upload and rethrows so the queue can retry', async () => {
      decode.mockImplementation(() => {
        throw new FitDecodeError('File is not a valid FIT file: Incorrect header size');
      });

      const failure = makeService().handleActivityParse({ id: UPLOAD_ID });
      await expect(failure).rejects.toBeInstanceOf(JobError);
      await expect(failure).rejects.toMatchObject({
        message: 'File is not a valid FIT file: Incorrect header size',
        cause: expect.any(FitDecodeError),
      });

      expect(setStatus).toHaveBeenCalledWith(
        UPLOAD_ID,
        'failed',
        'File is not a valid FIT file: Incorrect header size',
      );
      expect(createActivity).not.toHaveBeenCalled();
    });

    it('records a non-Error throw as a string rather than losing it', async () => {
      decode.mockImplementation(() => {
        throw 'kaboom';
      });

      await expect(makeService().handleActivityParse({ id: UPLOAD_ID })).rejects.toMatchObject({
        _tag: 'JobError',
        message: 'kaboom',
        cause: 'kaboom',
      });
      expect(setStatus).toHaveBeenCalledWith(UPLOAD_ID, 'failed', 'kaboom');
    });

    it('rejects decoded activities with too many records before writing them', async () => {
      decode.mockReturnValue({ recordMesgs: { length: UPLOAD_LIMITS.activityRecords + 1 } });

      await expect(makeService().handleActivityParse({ id: UPLOAD_ID })).rejects.toThrow('too many records');
      expect(createActivity).not.toHaveBeenCalled();
    });
  });

  describe('handleActivityParseQueueAll', () => {
    it('enqueues nothing when there is nothing to parse', async () => {
      await expect(makeService().handleActivityParseQueueAll({})).resolves.toBe(JobStatus.Success);
      expect(queueAll).not.toHaveBeenCalled();
    });

    it('pages until the repository runs dry, resuming after the last id of each page', async () => {
      getIdsToParse.mockResolvedValueOnce(['a', 'b']).mockResolvedValueOnce(['c']).mockResolvedValueOnce([]);

      await expect(makeService().handleActivityParseQueueAll({})).resolves.toBe(JobStatus.Success);

      expect(getIdsToParse).toHaveBeenCalledTimes(3);
      expect(getIdsToParse.mock.calls[0][0]).toMatchObject({ after: undefined });
      expect(getIdsToParse.mock.calls[1][0]).toMatchObject({ after: 'b' });
      expect(getIdsToParse.mock.calls[2][0]).toMatchObject({ after: 'c' });
      expect(queueAll).toHaveBeenCalledTimes(2);
    });

    // getJobOptions puts a forced parse behind the uploads that people wait for.
    it('passes force on to every queued job', async () => {
      getIdsToParse.mockResolvedValueOnce(['a']).mockResolvedValueOnce([]);

      await makeService().handleActivityParseQueueAll({ force: true });

      expect(queueAll).toHaveBeenCalledWith([{ name: JobName.ActivityParse, data: { id: 'a', force: true } }]);
      expect(getIdsToParse.mock.calls[0][0]).toMatchObject({ force: true });
    });
  });

  describe('handleActivityMetricCompute', () => {
    it('persists metrics independently and queues best-effort computation', async () => {
      getActivityById.mockResolvedValueOnce({ id: ACTIVITY_ID, upload_id: UPLOAD_ID });

      await expect(makeService().handleActivityMetricCompute({ id: ACTIVITY_ID })).resolves.toBe(JobStatus.Success);

      expect(setMetrics).toHaveBeenCalledWith(
        ACTIVITY_ID,
        expect.objectContaining({ elapsed_time: expect.any(Number) }),
        'trx',
      );
      expect(queue).toHaveBeenCalledWith(
        { name: JobName.ActivityBestEffortCompute, data: { id: ACTIVITY_ID } },
        { transaction: 'trx' },
      );
    });

    it('skips an activity that no longer exists', async () => {
      await expect(makeService().handleActivityMetricCompute({ id: ACTIVITY_ID })).resolves.toBe(JobStatus.Skipped);
      expect(readLimited).not.toHaveBeenCalled();
    });

    it('computes metrics from backend-owned streams when the demo has no source file', async () => {
      getUploadById.mockResolvedValueOnce(anUpload({ storage_path: '' }));
      getActivityById.mockResolvedValueOnce({
        id: ACTIVITY_ID,
        upload_id: UPLOAD_ID,
        started_at: new Date('2024-03-01T06:00:00.000Z'),
      });
      getStreams.mockResolvedValueOnce([
        { type: StreamType.Time, data: [0, 10, 20] },
        { type: StreamType.Distance, data: [0, 100, 250] },
        { type: StreamType.Speed, data: [10, 10, 15] },
        { type: StreamType.Altitude, data: [10, 12, 11] },
        { type: StreamType.Heartrate, data: [120, 130, 125] },
      ]);

      await expect(makeService().handleActivityMetricCompute({ id: ACTIVITY_ID })).resolves.toBe(JobStatus.Success);

      expect(readLimited).not.toHaveBeenCalled();
      expect(setMetrics).toHaveBeenCalledWith(
        ACTIVITY_ID,
        expect.objectContaining({ elapsed_time: 20, distance: 250, avg_hr: 125, max_hr: 130 }),
        'trx',
      );
    });
  });

  describe('handleActivityBestEffortCompute', () => {
    it('computes persisted efforts in the activity parsing queue handler', async () => {
      await expect(makeService().handleActivityBestEffortCompute({ id: ACTIVITY_ID })).resolves.toBe(JobStatus.Success);
      expect(recomputeBestEfforts).toHaveBeenCalledWith(ACTIVITY_ID);
      expect(queue).toHaveBeenCalledWith(
        { name: JobName.ActivityBestEffortRank, data: { id: ACTIVITY_ID, userId: USER_ID } },
        { delaySeconds: 0 },
      );
    });

    it('asks for the ranking a little later while other activities are still being computed', async () => {
      countUnfinished.mockResolvedValue(2);

      await expect(makeService().handleActivityBestEffortCompute({ id: ACTIVITY_ID })).resolves.toBe(JobStatus.Success);
      expect(queue).toHaveBeenCalledWith(
        { name: JobName.ActivityBestEffortRank, data: { id: ACTIVITY_ID, userId: USER_ID } },
        { delaySeconds: 3 },
      );
    });

    it('asks for the ranking at once where a delayed job would only start at the next sweep', async () => {
      countUnfinished.mockResolvedValue(2);
      startsDelayedJobsOnTime.mockReturnValue(false);

      await expect(makeService().handleActivityBestEffortCompute({ id: ACTIVITY_ID })).resolves.toBe(JobStatus.Success);
      expect(queue).toHaveBeenCalledWith(
        { name: JobName.ActivityBestEffortRank, data: { id: ACTIVITY_ID, userId: USER_ID } },
        { delaySeconds: 0 },
      );
    });

    it('skips an activity that no longer exists', async () => {
      recomputeBestEfforts.mockResolvedValue('missing');

      await expect(makeService().handleActivityBestEffortCompute({ id: ACTIVITY_ID })).resolves.toBe(JobStatus.Skipped);
      expect(queue).not.toHaveBeenCalled();
    });

    it('skips an activity whose metrics are not computed yet', async () => {
      recomputeBestEfforts.mockResolvedValue('pending');

      await expect(makeService().handleActivityBestEffortCompute({ id: ACTIVITY_ID })).resolves.toBe(JobStatus.Skipped);
      expect(queue).not.toHaveBeenCalled();
    });
  });

  describe('handleActivityRouteMatchCompute', () => {
    const matched = {
      id: ACTIVITY_ID,
      upload_id: UPLOAD_ID,
      sport: 'run',
      name: null,
      description: null,
      started_at: new Date('2024-03-01T06:00:00.000Z'),
      timezone_offset_minutes: null,
      location: null,
      tags: [],
      metrics_computed_at: null,
      best_efforts_computed_at: new Date(),
      exclude_from_rankings: false,
      map_type: null,
      route_matches_computed_at: null,
      metrics: null,
      created_at: new Date('2024-03-01T06:00:01.000Z'),
      updated_at: new Date('2024-03-01T06:00:01.000Z'),
    };

    it('matches the activities of the waiting requests along with its own', async () => {
      takeQueued.mockResolvedValue([{ id: 'second' }, { id: 'third' }, { id: ACTIVITY_ID }]);

      await expect(makeService().handleActivityRouteMatchCompute({ id: ACTIVITY_ID })).resolves.toBe(JobStatus.Success);

      expect(takeQueued).toHaveBeenCalledWith(JobName.ActivityRouteMatchCompute, { transaction: 'trx', limit: 99 });
      expect(recomputeRouteMatches).toHaveBeenCalledExactlyOnceWith(expect.any(Array), 'trx');
      expect([...recomputeRouteMatches.mock.calls[0][0]].toSorted()).toEqual(
        [ACTIVITY_ID, 'second', 'third'].toSorted(),
      );
    });

    it('matches its own activity alone when the batch fails, leaving the others to their own jobs', async () => {
      takeQueued.mockResolvedValue([{ id: 'broken' }]);
      recomputeRouteMatches.mockRejectedValueOnce(new Error('invalid geometry'));

      await expect(makeService().handleActivityRouteMatchCompute({ id: ACTIVITY_ID })).resolves.toBe(JobStatus.Success);

      expect(recomputeRouteMatches).toHaveBeenCalledTimes(2);
      expect(recomputeRouteMatches.mock.calls[1][0]).toEqual([ACTIVITY_ID]);
    });

    it('tells about an activity matched alone, once its matches can be read', async () => {
      const steps: string[] = [];
      withTransaction.mockImplementationOnce(async (callback) => {
        const result = await callback('trx');
        steps.push('committed');
        return result;
      });
      getActivityById.mockImplementationOnce(() => {
        steps.push('read');
        return Promise.resolve(matched);
      });
      emitEvent.mockImplementationOnce(() => {
        steps.push('told');
        return Promise.resolve();
      });

      await expect(makeService().handleActivityRouteMatchCompute({ id: ACTIVITY_ID })).resolves.toBe(JobStatus.Success);

      expect(steps).toEqual(['committed', 'read', 'told']);
      expect(emitEvent).toHaveBeenCalledExactlyOnceWith('ActivityUpdate', expect.objectContaining({ id: ACTIVITY_ID }));
    });

    it('sends no events about activities matched together, as those of an import are', async () => {
      takeQueued.mockResolvedValue([{ id: 'second' }]);
      getActivityById.mockResolvedValue(matched);

      await expect(makeService().handleActivityRouteMatchCompute({ id: ACTIVITY_ID })).resolves.toBe(JobStatus.Success);

      expect(emitEvent).not.toHaveBeenCalled();
    });

    it('does not match again because the event about it failed', async () => {
      getActivityById.mockResolvedValue(matched);
      emitEvent.mockRejectedValueOnce(new Error('the socket server is away'));

      await expect(makeService().handleActivityRouteMatchCompute({ id: ACTIVITY_ID })).resolves.toBe(JobStatus.Success);

      expect(emitEvent).toHaveBeenCalledOnce();
      expect(recomputeRouteMatches).toHaveBeenCalledOnce();
    });

    it('skips an activity that no longer exists', async () => {
      recomputeRouteMatches.mockResolvedValue([]);

      await expect(makeService().handleActivityRouteMatchCompute({ id: ACTIVITY_ID })).resolves.toBe(JobStatus.Skipped);
      expect(emitEvent).not.toHaveBeenCalled();
    });
  });

  describe('handleActivityBestEffortRank', () => {
    it('refreshes persisted rankings in the activity parsing queue handler', async () => {
      countUnfinished.mockResolvedValue(0);

      await expect(makeService().handleActivityBestEffortRank()).resolves.toBe(JobStatus.Success);
      expect(takeQueued).toHaveBeenCalledWith(JobName.ActivityBestEffortRank, { transaction: 'trx' });
      // A request that names no user ranks everyone.
      expect(refreshBestEffortRankings).toHaveBeenCalledExactlyOnceWith(undefined, 'trx', undefined);
    });

    it('ranks once for every waiting request, for the users they name', async () => {
      countUnfinished.mockResolvedValue(0);
      takeQueued.mockResolvedValue([{ userId: OTHER_USER_ID }, { userId: USER_ID }]);

      await expect(makeService().handleActivityBestEffortRank({ userId: USER_ID })).resolves.toBe(JobStatus.Success);
      expect(refreshBestEffortRankings).toHaveBeenCalledTimes(1);
      const [userIds] = refreshBestEffortRankings.mock.calls[0] as unknown as [string[]];
      expect(userIds.toSorted()).toEqual([OTHER_USER_ID, USER_ID].toSorted());
    });

    const added = { id: ACTIVITY_ID, userId: USER_ID, added: true };
    const addedBatch = {
      batch: { activityIds: ['second', 'third'], userIds: [USER_ID, OTHER_USER_ID], since: 0, onlyAdded: true },
    };

    it('ranks only the efforts like those of new activities when that is all it was asked for', async () => {
      countUnfinished.mockResolvedValue(0);
      takeQueued.mockResolvedValue([addedBatch]);

      await expect(makeService().handleActivityBestEffortRank(added)).resolves.toBe(JobStatus.Success);
      expect(refreshBestEffortRankings).toHaveBeenCalledExactlyOnceWith([USER_ID, OTHER_USER_ID], 'trx', [
        ACTIVITY_ID,
        'second',
        'third',
      ]);
    });

    it.each([
      ['an edit', { id: 'edited', userId: USER_ID }],
      ['a deletion', { userId: USER_ID }],
      ['a request for everyone', {}],
      ['a batch with other changes', { batch: { ...addedBatch.batch, onlyAdded: false } }],
      ['a batch of an older version', { batch: { activityIds: ['old'], userIds: [USER_ID], since: 0 } }],
    ])('ranks everything when %s waits among new activities', async (_what, request) => {
      countUnfinished.mockResolvedValue(0);
      takeQueued.mockResolvedValue([addedBatch, request, addedBatch]);

      await expect(makeService().handleActivityBestEffortRank(added)).resolves.toBe(JobStatus.Success);
      expect(refreshBestEffortRankings).toHaveBeenCalledExactlyOnceWith(
        expect.toBeOneOf([undefined, expect.any(Array)]),
        'trx',
        undefined,
      );
    });

    it.each([
      [added, true],
      [{ id: ACTIVITY_ID, userId: USER_ID }, false],
    ])('remembers in a ranking it puts off whether only activities were added', async (job, onlyAdded) => {
      countUnfinished.mockResolvedValue(1);

      await expect(makeService().handleActivityBestEffortRank(job)).resolves.toBe(JobStatus.Skipped);
      expect(queue).toHaveBeenCalledWith(
        { name: JobName.ActivityBestEffortRank, data: { batch: expect.objectContaining({ onlyAdded }) } },
        { transaction: 'trx', delaySeconds: 3 },
      );
    });

    it('waits while activities are still being computed, keeping what it was asked to rank', async () => {
      countUnfinished.mockResolvedValue(1);

      await expect(makeService().handleActivityBestEffortRank({ id: ACTIVITY_ID, userId: USER_ID })).resolves.toBe(
        JobStatus.Skipped,
      );
      expect(refreshBestEffortRankings).not.toHaveBeenCalled();
      expect(queue).toHaveBeenCalledWith(
        {
          name: JobName.ActivityBestEffortRank,
          data: { batch: expect.objectContaining({ userIds: [USER_ID], activityIds: [ACTIVITY_ID] }) },
        },
        { transaction: 'trx', delaySeconds: 3 },
      );
    });

    describe('of activities people just sent, while an import goes on', () => {
      const now = 1_800_000_000_000;
      const sent = { id: ACTIVITY_ID, userId: OTHER_USER_ID, added: true, prompt: true };
      const imported = {
        batch: { activityIds: ['imported'], userIds: [USER_ID], since: now - 30_000, onlyAdded: true },
      };
      const sentBatch = (since: number, activityIds = [ACTIVITY_ID], userId = OTHER_USER_ID) => ({
        batch: { activityIds, userIds: [userId], since, onlyAdded: true, prompt: true },
      });
      const later = { transaction: 'trx', delaySeconds: 3 };

      beforeEach(() => {
        vi.spyOn(Date, 'now').mockReturnValue(now);
        countUnfinished.mockResolvedValue(1);
      });

      afterEach(() => vi.mocked(Date.now).mockRestore());

      it.each([
        ['the sent one', sent, imported],
        ['the import', imported, sent],
      ])('collects them apart from the import when %s runs first', async (_which, first, second) => {
        takeQueued.mockResolvedValue([second]);

        await expect(makeService().handleActivityBestEffortRank(first)).resolves.toBe(JobStatus.Skipped);
        expect(refreshBestEffortRankings).not.toHaveBeenCalled();
        expect(queue.mock.calls).toEqual([
          [{ name: JobName.ActivityBestEffortRank, data: imported }, later],
          [{ name: JobName.ActivityBestEffortRank, data: sentBatch(now) }, later],
        ]);
      });

      it.each([
        ['them', sentBatch(now - 3000), imported],
        ['the import', imported, sentBatch(now - 3000)],
      ])('ranks them after three seconds and leaves the import waiting, asked by %s', async (_which, first, second) => {
        takeQueued.mockResolvedValue([second]);

        await expect(makeService().handleActivityBestEffortRank(first)).resolves.toBe(JobStatus.Success);
        expect(refreshBestEffortRankings).toHaveBeenCalledExactlyOnceWith([OTHER_USER_ID], 'trx', [ACTIVITY_ID]);
        expect(queue).toHaveBeenCalledExactlyOnceWith({ name: JobName.ActivityBestEffortRank, data: imported }, later);
      });

      it('ranks once for all that came in those seconds, also those of the importer', async () => {
        const own = { id: 'own', userId: USER_ID, added: true, prompt: true };
        takeQueued.mockResolvedValue([imported, { ...sent, id: 'second' }, own]);

        await expect(makeService().handleActivityBestEffortRank(sentBatch(now - 3000))).resolves.toBe(
          JobStatus.Success,
        );
        expect(refreshBestEffortRankings).toHaveBeenCalledExactlyOnceWith([OTHER_USER_ID, USER_ID], 'trx', [
          ACTIVITY_ID,
          'second',
          'own',
        ]);
      });

      it('lets many sent in a row wait for each other without an import', async () => {
        takeQueued.mockResolvedValue([{ ...sent, id: 'second' }]);

        await expect(makeService().handleActivityBestEffortRank(sentBatch(now - 59_000))).resolves.toBe(
          JobStatus.Skipped,
        );
        expect(refreshBestEffortRankings).not.toHaveBeenCalled();
        expect(queue).toHaveBeenCalledExactlyOnceWith(
          { name: JobName.ActivityBestEffortRank, data: sentBatch(now - 59_000, [ACTIVITY_ID, 'second']) },
          later,
        );
      });

      it('lets a request of an older version, which does not say who sent it, wait like an import', async () => {
        await expect(
          makeService().handleActivityBestEffortRank({ id: ACTIVITY_ID, userId: OTHER_USER_ID, added: true }),
        ).resolves.toBe(JobStatus.Skipped);
        expect(refreshBestEffortRankings).not.toHaveBeenCalled();
      });

      it('ranks everything together once the import has waited a minute', async () => {
        takeQueued.mockResolvedValue([{ batch: { ...imported.batch, since: now - 60_000 } }]);

        await expect(makeService().handleActivityBestEffortRank(sent)).resolves.toBe(JobStatus.Success);
        expect(refreshBestEffortRankings).toHaveBeenCalledExactlyOnceWith([OTHER_USER_ID, USER_ID], 'trx', [
          ACTIVITY_ID,
          'imported',
        ]);
        expect(queue).not.toHaveBeenCalled();
      });
    });

    it('ranks at once where a delayed job would only start at the next sweep', async () => {
      countUnfinished.mockResolvedValue(1);
      startsDelayedJobsOnTime.mockReturnValue(false);

      await expect(makeService().handleActivityBestEffortRank({ id: ACTIVITY_ID, userId: USER_ID })).resolves.toBe(
        JobStatus.Success,
      );
      expect(refreshBestEffortRankings).toHaveBeenCalledExactlyOnceWith([USER_ID], 'trx', undefined);
      expect(queue).not.toHaveBeenCalled();
    });

    it('succeeds when clients cannot be told about an activity: the ranking is stored', async () => {
      countUnfinished.mockResolvedValue(0);
      getActivityById.mockRejectedValue(new Error('the database went away'));

      await expect(makeService().handleActivityBestEffortRank({ id: ACTIVITY_ID, userId: USER_ID })).resolves.toBe(
        JobStatus.Success,
      );
      expect(refreshBestEffortRankings).toHaveBeenCalledOnce();
      expect(emitEvent).not.toHaveBeenCalled();
    });

    it('notifies clients after rankings are refreshed for a computed activity', async () => {
      const ranked = {
        id: ACTIVITY_ID,
        upload_id: UPLOAD_ID,
        sport: 'run',
        name: null,
        description: null,
        started_at: new Date('2024-03-01T06:00:00.000Z'),
        timezone_offset_minutes: null,
        location: null,
        tags: [],
        metrics_computed_at: null,
        best_efforts_computed_at: new Date(),
        exclude_from_rankings: false,
        map_type: null,
        route_matches_computed_at: null,
        metrics: null,
        created_at: new Date('2024-03-01T06:00:01.000Z'),
        updated_at: new Date('2024-03-01T06:00:01.000Z'),
      };
      getByIds.mockResolvedValue([ranked]);

      countUnfinished.mockResolvedValue(0);

      await expect(makeService().handleActivityBestEffortRank({ id: ACTIVITY_ID })).resolves.toBe(JobStatus.Success);

      expect(emitEvent).toHaveBeenCalledWith('ActivityUpdate', expect.objectContaining({ id: ACTIVITY_ID }));
      expect(emitEvent).toHaveBeenCalledWith('ActivityBestEffortsAvailable', {
        id: ACTIVITY_ID,
        bestEfforts: [],
      });
    });
  });

  describe('handleActivityDelete', () => {
    it('skips an activity that no longer exists', async () => {
      await expect(makeService().handleActivityDelete({ id: 'activity-1' })).resolves.toBe(JobStatus.Skipped);
      expect(withTransaction).not.toHaveBeenCalled();
    });

    it('deletes the upload and enqueues the file delete in one transaction', async () => {
      getActivityById.mockResolvedValue({ id: 'activity-1', upload_id: UPLOAD_ID });
      getUploadById.mockResolvedValue(anUpload({ storage_path: 'ab/cd/abcd.fit' }));

      await expect(makeService().handleActivityDelete({ id: 'activity-1' })).resolves.toBe(JobStatus.Success);

      expect(withTransaction).toHaveBeenCalledTimes(1);
      expect(deleteUpload).toHaveBeenCalledWith(UPLOAD_ID, 'trx');
      expect(queue).toHaveBeenCalledWith(
        { name: JobName.FileDelete, data: { paths: ['ab/cd/abcd.fit'] } },
        { transaction: 'trx' },
      );
    });

    it('removes the route matches before the delete that cascades to them', async () => {
      getActivityById.mockResolvedValue({ id: 'activity-1', upload_id: UPLOAD_ID });
      getUploadById.mockResolvedValue(anUpload());

      await expect(makeService().handleActivityDelete({ id: 'activity-1' })).resolves.toBe(JobStatus.Success);

      expect(removeRouteMatches).toHaveBeenCalledWith('activity-1', 'trx');
      expect(removeRouteMatches).toHaveBeenCalledBefore(deleteUpload);
    });

    it('still deletes the rows when the upload row is already gone', async () => {
      getActivityById.mockResolvedValue({ id: 'activity-1', upload_id: UPLOAD_ID });
      getUploadById.mockResolvedValue(undefined);

      await expect(makeService().handleActivityDelete({ id: 'activity-1' })).resolves.toBe(JobStatus.Success);

      expect(deleteUpload).toHaveBeenCalledWith(UPLOAD_ID, 'trx');
      expect(queue).toHaveBeenCalledWith({ name: JobName.ActivityBestEffortRank, data: {} }, { transaction: 'trx' });
    });
  });
});
