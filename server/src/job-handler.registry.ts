import { JobName } from 'src/enum';
import type { JobHandlerRegistry } from 'src/jobs/job-handler';
import type { ActivityImageService } from 'src/services/activity-image.service';
import type { ActivityVideoService } from 'src/services/activity-video.service';
import type { ActivityService } from 'src/services/activity.service';
import type { AuthService } from 'src/services/auth.service';
import type { ExportService } from 'src/services/export.service';
import type { LiveService } from 'src/services/live-activity.service';
import type { StorageService } from 'src/services/storage.service';
import type { StravaService } from 'src/services/strava.service';
import type { StrengthService } from 'src/services/strength.service';
import type { UploadService } from 'src/services/upload.service';
import type { UserService } from 'src/services/user.service';

type JobHandlerRegistryServices = {
  activityService: ActivityService;
  activityImageService: Pick<
    ActivityImageService,
    'handleIngest' | 'handleAttach' | 'handleGenerateThumbnails' | 'handleQueueAll'
  >;
  activityVideoService: Pick<ActivityVideoService, 'handleIngest' | 'handleCollect'>;
  authService: AuthService;
  exportService: Pick<ExportService, 'handleBuild' | 'handleCleanup'>;
  liveActivityService: Pick<LiveService, 'handlePointCleanup'>;
  storageService: StorageService;
  stravaService: Pick<StravaService, 'handleExport'>;
  strengthService: Pick<
    StrengthService,
    'handleStrengthLogImport' | 'handleStrengthTakeoutImport' | 'handleRecordsRecompute'
  >;
  uploadService: Pick<UploadService, 'handleActivityUpload' | 'handleTakeoutArchiveExtract'>;
  userService: Pick<UserService, 'handleAvatarUpload'>;
};

export const createJobHandlerRegistry = ({
  activityService,
  activityImageService,
  activityVideoService,
  authService,
  exportService,
  liveActivityService,
  storageService,
  stravaService,
  strengthService,
  uploadService,
  userService,
}: JobHandlerRegistryServices): JobHandlerRegistry => ({
  [JobName.StrengthLogImport]: strengthService.handleStrengthLogImport.bind(strengthService),
  [JobName.StrengthTakeoutImport]: strengthService.handleStrengthTakeoutImport.bind(strengthService),
  [JobName.StrengthRecordsRecompute]: strengthService.handleRecordsRecompute.bind(strengthService),
  [JobName.StravaExport]: stravaService.handleExport.bind(stravaService),
  [JobName.AuthCredentialCleanup]: authService.handleCredentialCleanup.bind(authService),
  [JobName.ActivityUpload]: uploadService.handleActivityUpload.bind(uploadService),
  [JobName.ActivityMetricCompute]: activityService.handleActivityMetricCompute.bind(activityService),
  [JobName.ActivityBestEffortCompute]: activityService.handleActivityBestEffortCompute.bind(activityService),
  [JobName.ActivityBestEffortRank]: activityService.handleActivityBestEffortRank.bind(activityService),
  [JobName.ActivityRouteMatchCompute]: activityService.handleActivityRouteMatchCompute.bind(activityService),
  [JobName.ActivityParse]: activityService.handleActivityParse.bind(activityService),
  [JobName.ActivityManualCreate]: activityService.handleActivityManualCreate.bind(activityService),
  [JobName.ActivityParseQueueAll]: activityService.handleActivityParseQueueAll.bind(activityService),
  [JobName.ActivityDelete]: activityService.handleActivityDelete.bind(activityService),
  [JobName.ActivityImageIngest]: activityImageService.handleIngest.bind(activityImageService),
  [JobName.ActivityImageAttach]: activityImageService.handleAttach.bind(activityImageService),
  [JobName.ActivityVideoIngest]: activityVideoService.handleIngest.bind(activityVideoService),
  [JobName.ActivityVideoCollect]: activityVideoService.handleCollect.bind(activityVideoService),
  [JobName.ActivityImageGenerateThumbnails]: activityImageService.handleGenerateThumbnails.bind(activityImageService),
  [JobName.ActivityImageGenerateQueueAll]: activityImageService.handleQueueAll.bind(activityImageService),
  [JobName.UserAvatarUpload]: userService.handleAvatarUpload.bind(userService),
  [JobName.FileDelete]: storageService.handleFileDelete.bind(storageService),
  [JobName.TemporaryFileCleanup]: storageService.handleTemporaryFileCleanup.bind(storageService),
  [JobName.LiveActivityPointCleanup]: liveActivityService.handlePointCleanup.bind(liveActivityService),
  [JobName.TakeoutArchiveExtract]: uploadService.handleTakeoutArchiveExtract.bind(uploadService),
  [JobName.DataExportBuild]: exportService.handleBuild.bind(exportService),
  [JobName.DataExportCleanup]: exportService.handleCleanup.bind(exportService),
});
