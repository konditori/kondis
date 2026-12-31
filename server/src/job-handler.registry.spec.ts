import { Effect } from 'effect';
import { describe, expect, it, vi } from 'vitest';

import { JobName, JobStatus } from 'src/enum';
import { createJobHandlerRegistry } from 'src/job-handler.registry';
import { handlersFor } from 'src/jobs/job-handler';
import type { ActivityImageService } from 'src/services/activity-image.service';
import type { ActivityService } from 'src/services/activity.service';
import type { AuthService } from 'src/services/auth.service';
import type { StorageService } from 'src/services/storage.service';
import type { UploadService } from 'src/services/upload.service';
import type { UserService } from 'src/services/user.service';

const success = () => vi.fn(() => Effect.succeed(JobStatus.Success));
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
      liveActivityService: { handlePointCleanup: success() },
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
  it('returns bound service handlers', async () => {
    const { handlers, uploadService } = setup();
    const data = { originalName: 'activity.fit', storagePath: 'temporary/activity.fit' };

    await Effect.runPromise(handlers[JobName.ActivityUpload](data as never));

    expect(uploadService.handleActivityUpload).toHaveBeenCalledWith(data);
  });

  it('builds a Node cloud registry without Worker-owned handlers', () => {
    const jobNames = Object.keys(handlersFor(['node'], setup().handlers));

    expect(jobNames).toContain(JobName.ActivityImageIngest);
    expect(jobNames).not.toContain(JobName.ActivityParse);
  });
});
