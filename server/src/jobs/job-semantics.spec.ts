import { describe, expect, it } from 'vitest';

import { ActivityType, JobName, QueueName } from 'src/enum';
import {
  CLOUD_JOB_CONSUMER,
  JOB_BATCH_SIZE,
  JOB_CONCURRENCY,
  JOB_QUEUE,
  JOB_RETRY_DELAY_SECONDS,
  QUEUE_POLICY,
  getJobFailureTransition,
  getJobOptions,
} from 'src/jobs/job-semantics';

const WORKER_JOB_NAMES = new Set([
  JobName.AuthCredentialCleanup,
  JobName.ActivityUpload,
  JobName.ActivityParse,
  JobName.ActivityManualCreate,
  JobName.ActivityMetricCompute,
  JobName.ActivityBestEffortCompute,
  JobName.ActivityBestEffortRank,
  JobName.ActivityRouteMatchCompute,
  JobName.StrengthLogImport,
  JobName.StrengthRecordsRecompute,
  JobName.StravaExport,
]);

describe('cloud job semantics', () => {
  it('assigns every job to exactly one queue and cloud consumer', () => {
    expect(Object.keys(JOB_QUEUE).sort()).toEqual(Object.values(JobName).sort());
    expect(Object.keys(CLOUD_JOB_CONSUMER).sort()).toEqual(Object.values(JobName).sort());
    expect(new Set(Object.values(JOB_QUEUE))).toEqual(new Set(Object.values(QueueName)));
    for (const name of Object.values(JobName)) {
      expect(CLOUD_JOB_CONSUMER[name]).toBe(WORKER_JOB_NAMES.has(name) ? 'worker' : 'node');
    }
  });

  it('treats the retry limit as retries after the initial attempt', () => {
    expect(getJobFailureTransition(0, 3)).toEqual({
      delaySeconds: JOB_RETRY_DELAY_SECONDS,
      exhausted: false,
      retryCount: 1,
    });
    expect(getJobFailureTransition(2, 3)).toEqual({
      delaySeconds: JOB_RETRY_DELAY_SECONDS * 4,
      exhausted: false,
      retryCount: 3,
    });
    expect(getJobFailureTransition(3, 3)).toEqual({
      delaySeconds: JOB_RETRY_DELAY_SECONDS * 8,
      exhausted: true,
      retryCount: 4,
    });
  });

  it('serializes global ranking refreshes in their own queue', () => {
    expect(JOB_QUEUE[JobName.ActivityBestEffortRank]).toBe(QueueName.ActivityRanking);
    expect(QUEUE_POLICY[QueueName.ActivityRanking]).toBe('exclusive');
    expect(JOB_CONCURRENCY[QueueName.ActivityRanking]).toBe(1);
    expect(JOB_BATCH_SIZE[QueueName.ActivityRanking]).toBe(1);
  });

  it('keys a takeout activity by its import item, not by a checksum throttle', () => {
    const data = { userId: 'user', originalName: 'run.fit', storagePath: 'temporary/a.fit', checksum: 'abc' };
    expect(getJobOptions({ name: JobName.ActivityUpload, data })).toEqual({
      singletonKey: 'ActivityUpload:abc',
      singletonSeconds: 60,
    });
    expect(
      getJobOptions({
        name: JobName.ActivityUpload,
        data: { ...data, takeoutImportId: 'import', takeoutItemKey: 'activity:run.fit' },
      }),
    ).toEqual({ singletonKey: 'ActivityUpload:import:activity:run.fit' });
  });

  it('makes the small copy of a profile picture once and after new pictures, and keeps every new picture', () => {
    const upload = { userId: 'user', storagePath: 'temporary/a.jpg' };
    expect(getJobOptions({ name: JobName.UserAvatarUpload, data: upload })).toEqual({});
    expect(getJobOptions({ name: JobName.UserAvatarUpload, data: { userId: 'user' } })).toEqual({
      singletonKey: 'UserAvatarUpload:user',
      priority: -1,
    });
  });

  it('keeps every request to match the routes of an activity', () => {
    expect(getJobOptions({ name: JobName.ActivityRouteMatchCompute, data: { id: 'activity' } })).toEqual({});
  });

  it('puts imported activities and uploads parsed again behind the uploaded ones, under the same keys', () => {
    const ofImport = { takeoutImportId: 'import', takeoutItemKey: 'activity:run.fit' };
    const parse = { singletonKey: 'ActivityParse:upload', singletonSeconds: 60 };
    expect(getJobOptions({ name: JobName.ActivityParse, data: { id: 'upload' } })).toEqual(parse);
    expect(getJobOptions({ name: JobName.ActivityParse, data: { id: 'upload', force: false } })).toEqual(parse);
    expect(getJobOptions({ name: JobName.ActivityParse, data: { id: 'upload', force: true } })).toEqual({
      ...parse,
      priority: -1,
    });
    expect(getJobOptions({ name: JobName.ActivityParse, data: { id: 'upload', ...ofImport } })).toEqual({
      ...parse,
      priority: -1,
    });

    const manual = {
      id: 'manual',
      activitySport: ActivityType.Run,
      startedAt: '2026-06-01T08:00:00.000Z',
      elapsedTime: 1800,
    };
    expect(getJobOptions({ name: JobName.ActivityManualCreate, data: manual })).toEqual({
      singletonKey: 'ActivityManualCreate:manual',
    });
    expect(getJobOptions({ name: JobName.ActivityManualCreate, data: { ...manual, ...ofImport } })).toEqual({
      singletonKey: 'ActivityManualCreate:manual',
      priority: -1,
    });
  });

  it('puts the photos of an import behind the photos added by hand, under the same keys', () => {
    const data = {
      imageId: 'image',
      uploadId: 'upload',
      storagePath: 'temporary/a.jpg',
      originalName: 'a.jpg',
      checksum: 'abc',
    };
    expect(getJobOptions({ name: JobName.ActivityImageIngest, data })).toEqual({
      singletonKey: 'ActivityImageIngest:image',
    });
    expect(getJobOptions({ name: JobName.ActivityImageIngest, data: { ...data, imported: true } })).toEqual({
      singletonKey: 'ActivityImageIngest:image',
      priority: -1,
    });
    expect(getJobOptions({ name: JobName.ActivityImageAttach, data: { uploadId: 'upload', images: [] } })).toEqual({
      singletonKey: 'ActivityImageAttach:upload',
      priority: -1,
    });
  });

  it('puts stored photos that are processed again behind the photos people add', () => {
    expect(getJobOptions({ name: JobName.ActivityImageGenerateThumbnails, data: { id: 'image' } })).toEqual({
      singletonKey: 'ActivityImageGenerateThumbnails:image',
      priority: -1,
    });
  });

  it('puts the videos of an import behind the videos added by hand, under the same keys', () => {
    const ingest = { videoId: 'video', parts: ['temporary/a.mp4'] };
    expect(getJobOptions({ name: JobName.ActivityVideoIngest, data: ingest })).toEqual({
      singletonKey: 'ActivityVideoIngest:video:0',
    });
    expect(getJobOptions({ name: JobName.ActivityVideoIngest, data: { ...ingest, imported: true } })).toEqual({
      singletonKey: 'ActivityVideoIngest:video:0',
      priority: -1,
    });
    // Asking how a conversion is going is quick, and must not wait behind other videos.
    expect(
      getJobOptions({ name: JobName.ActivityVideoCollect, data: { videoId: 'video', polls: 3, imported: true } }),
    ).toEqual({ singletonKey: 'ActivityVideoCollect:video:0:3' });
  });
});
