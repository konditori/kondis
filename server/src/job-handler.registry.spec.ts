import { Effect } from 'effect';
import { describe, expect, it, vi } from 'vitest';

import { JobName, JobStatus, QueueName } from 'src/enum';
import { createJobHandlerRegistry } from 'src/job-handler.registry';
import { createJobHandlers } from 'src/jobs/job-handler';
import { CLOUD_JOB_CONSUMER, JOB_QUEUE } from 'src/jobs/job-semantics';
import type { ActivityImageService } from 'src/services/activity-image.service';
import type { ActivityService } from 'src/services/activity.service';
import type { AuthService } from 'src/services/auth.service';
import type { StorageService } from 'src/services/storage.service';
import type { UploadService } from 'src/services/upload.service';
import type { UserService } from 'src/services/user.service';

const success = () => vi.fn(() => Effect.succeed(JobStatus.Success));
const WORKER_JOB_NAMES = [
  JobName.AuthCredentialCleanup,
  JobName.ActivityUpload,
  JobName.ActivityParse,
  JobName.ActivityManualCreate,
  JobName.StrengthLogImport,
  JobName.StrengthRecordsRecompute,
  JobName.StravaExport,
  JobName.ActivityMetricCompute,
  JobName.ActivityBestEffortCompute,
  JobName.ActivityBestEffortRank,
  JobName.ActivityRouteMatchCompute,
];

const setup = () => {
  const activityService = {
    handleActivityMetricCompute: success(),
    handleActivityBestEffortCompute: success(),
    handleActivityBestEffortRank: success(),
    handleActivityRouteMatchCompute: success(),
    handleActivityParse: success(),
    handleActivityManualCreate: success(),
    handleActivityParseQueueAll: success(),
    handleActivityDelete: success(),
  } as unknown as ActivityService;
  const activityImageService = {
    handleIngest: success(),
    handleAttach: success(),
    handleGenerateThumbnails: success(),
    handleQueueAll: success(),
  } as unknown as ActivityImageService;
  const authService = { handleCredentialCleanup: success() } as unknown as AuthService;
  const storageService = {
    handleFileDelete: success(),
    handleTemporaryFileCleanup: success(),
  } as unknown as StorageService;
  const uploadService = {
    handleActivityUpload: success(),
    handleTakeoutArchiveExtract: success(),
  } as unknown as UploadService;
  const userService = { handleAvatarUpload: success() } as unknown as UserService;

  return {
    handlers: createJobHandlerRegistry({
      activityService,
      activityImageService,
      activityVideoService: { handleIngest: success(), handleCollect: success() },
      authService,
      exportService: { handleBuild: success(), handleCleanup: success() } as never,
      storageService,
      stravaService: { handleExport: success() },
      strengthService: {
        handleStrengthLogImport: success(),
        handleStrengthTakeoutImport: success(),
        handleRecordsRecompute: success(),
      },
      uploadService,
      userService,
    }),
    uploadService,
  };
};

describe('createJobHandlerRegistry', () => {
  it('registers every job exactly once with its queue', () => {
    const { handlers } = setup();
    const queues = Object.fromEntries(handlers.map(({ jobName, queueName }) => [jobName, queueName]));

    expect(handlers.map(({ jobName }) => jobName).sort()).toEqual(Object.values(JobName).sort());
    for (const handler of handlers) {
      expect(handler.queueName).toBe(JOB_QUEUE[handler.jobName]);
      expect(handler.cloudConsumer ?? 'node').toBe(CLOUD_JOB_CONSUMER[handler.jobName]);
    }
    for (const jobName of WORKER_JOB_NAMES) {
      expect(handlers.find((handler) => handler.jobName === jobName)?.cloudConsumer).toBe('worker');
    }
    expect(queues).toEqual({
      [JobName.AuthCredentialCleanup]: QueueName.BackgroundTask,
      [JobName.ActivityUpload]: QueueName.BackgroundTask,
      [JobName.ActivityMetricCompute]: QueueName.ActivityEnrichment,
      [JobName.ActivityBestEffortCompute]: QueueName.ActivityEnrichment,
      [JobName.ActivityBestEffortRank]: QueueName.ActivityRanking,
      [JobName.ActivityRouteMatchCompute]: QueueName.ActivityEnrichment,
      [JobName.ActivityParse]: QueueName.ActivityParsing,
      [JobName.ActivityManualCreate]: QueueName.ActivityParsing,
      [JobName.StrengthLogImport]: QueueName.BackgroundTask,
      [JobName.StrengthRecordsRecompute]: QueueName.BackgroundTask,
      [JobName.ActivityParseQueueAll]: QueueName.BackgroundTask,
      [JobName.ActivityDelete]: QueueName.BackgroundTask,
      [JobName.ActivityImageIngest]: QueueName.ImageProcessing,
      [JobName.ActivityImageAttach]: QueueName.ImageProcessing,
      [JobName.ActivityImageGenerateThumbnails]: QueueName.ImageProcessing,
      [JobName.ActivityVideoIngest]: QueueName.VideoProcessing,
      [JobName.ActivityVideoCollect]: QueueName.VideoProcessing,
      [JobName.ActivityImageGenerateQueueAll]: QueueName.BackgroundTask,
      [JobName.UserAvatarUpload]: QueueName.ImageProcessing,
      [JobName.FileDelete]: QueueName.Storage,
      [JobName.TemporaryFileCleanup]: QueueName.Storage,
      [JobName.TakeoutArchiveExtract]: QueueName.BackgroundTask,
      [JobName.StravaExport]: QueueName.BackgroundTask,
      [JobName.StrengthTakeoutImport]: QueueName.BackgroundTask,
      [JobName.DataExportBuild]: QueueName.Storage,
      [JobName.DataExportCleanup]: QueueName.Storage,
    });
  });

  it('returns bound service handlers', async () => {
    const { handlers, uploadService } = setup();
    const descriptor = handlers.find(({ jobName }) => jobName === JobName.ActivityUpload)!;
    const data = { originalName: 'activity.fit', storagePath: 'temporary/activity.fit' };

    await Effect.runPromise(descriptor.handler(data as never));

    expect(uploadService.handleActivityUpload).toHaveBeenCalledWith(data);
  });

  it('builds a Node cloud registry without Worker-owned handlers', () => {
    const { handlers } = setup();
    const pollingHandlers = createJobHandlers(handlers, ['node']);

    for (const jobName of WORKER_JOB_NAMES) {
      expect(pollingHandlers[jobName]).toBeUndefined();
    }
    expect(Object.keys(pollingHandlers).sort()).toEqual(
      Object.values(JobName)
        .filter((jobName) => CLOUD_JOB_CONSUMER[jobName] === 'node')
        .sort(),
    );
  });

  it('builds a demo polling registry with both cloud consumer classes', () => {
    const { handlers } = setup();
    const pollingHandlers = createJobHandlers(handlers, ['node', 'worker']);

    expect(Object.keys(pollingHandlers).sort()).toEqual(Object.values(JobName).sort());
  });
});
