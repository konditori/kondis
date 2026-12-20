import { JobName, QueueName } from 'src/enum';
import type { JobHandlerDescriptor } from 'src/jobs/job-handler';
import type { ActivityImageService } from 'src/services/activity-image.service';
import type { ActivityVideoService } from 'src/services/activity-video.service';
import type { ActivityService } from 'src/services/activity.service';
import type { AuthService } from 'src/services/auth.service';
import type { ExportService } from 'src/services/export.service';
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
  storageService,
  stravaService,
  strengthService,
  uploadService,
  userService,
}: JobHandlerRegistryServices) => {
  const handlers: { [T in JobName]: JobHandlerDescriptor<T> } = {
    [JobName.StrengthLogImport]: {
      jobName: JobName.StrengthLogImport,
      queueName: QueueName.BackgroundTask,
      handler: strengthService.handleStrengthLogImport.bind(strengthService),
      label: 'StrengthService.handleStrengthLogImport',
      cloudConsumer: 'worker',
    },
    [JobName.StrengthTakeoutImport]: {
      jobName: JobName.StrengthTakeoutImport,
      queueName: QueueName.BackgroundTask,
      handler: strengthService.handleStrengthTakeoutImport.bind(strengthService),
      label: 'StrengthService.handleStrengthTakeoutImport',
      cloudConsumer: 'node',
    },
    [JobName.StrengthRecordsRecompute]: {
      jobName: JobName.StrengthRecordsRecompute,
      queueName: QueueName.BackgroundTask,
      handler: strengthService.handleRecordsRecompute.bind(strengthService),
      label: 'StrengthService.handleRecordsRecompute',
      cloudConsumer: 'worker',
    },
    [JobName.StravaExport]: {
      jobName: JobName.StravaExport,
      queueName: QueueName.BackgroundTask,
      handler: stravaService.handleExport.bind(stravaService),
      label: 'StravaService.handleExport',
      cloudConsumer: 'worker',
    },
    [JobName.AuthCredentialCleanup]: {
      jobName: JobName.AuthCredentialCleanup,
      queueName: QueueName.BackgroundTask,
      handler: authService.handleCredentialCleanup.bind(authService),
      label: 'AuthService.handleCredentialCleanup',
      cloudConsumer: 'worker',
    },
    [JobName.ActivityUpload]: {
      jobName: JobName.ActivityUpload,
      queueName: QueueName.BackgroundTask,
      handler: uploadService.handleActivityUpload.bind(uploadService),
      label: 'UploadService.handleActivityUpload',
      cloudConsumer: 'worker',
    },
    [JobName.ActivityMetricCompute]: {
      jobName: JobName.ActivityMetricCompute,
      queueName: QueueName.ActivityEnrichment,
      handler: activityService.handleActivityMetricCompute.bind(activityService),
      label: 'ActivityService.handleActivityMetricCompute',
      cloudConsumer: 'worker',
    },
    [JobName.ActivityBestEffortCompute]: {
      jobName: JobName.ActivityBestEffortCompute,
      queueName: QueueName.ActivityEnrichment,
      handler: activityService.handleActivityBestEffortCompute.bind(activityService),
      label: 'ActivityService.handleActivityBestEffortCompute',
      cloudConsumer: 'worker',
    },
    [JobName.ActivityBestEffortRank]: {
      jobName: JobName.ActivityBestEffortRank,
      queueName: QueueName.ActivityRanking,
      handler: activityService.handleActivityBestEffortRank.bind(activityService),
      label: 'ActivityService.handleActivityBestEffortRank',
      cloudConsumer: 'worker',
    },
    [JobName.ActivityRouteMatchCompute]: {
      jobName: JobName.ActivityRouteMatchCompute,
      queueName: QueueName.ActivityEnrichment,
      handler: activityService.handleActivityRouteMatchCompute.bind(activityService),
      label: 'ActivityService.handleActivityRouteMatchCompute',
      cloudConsumer: 'worker',
    },
    [JobName.ActivityParse]: {
      jobName: JobName.ActivityParse,
      queueName: QueueName.ActivityParsing,
      handler: activityService.handleActivityParse.bind(activityService),
      label: 'ActivityService.handleActivityParse',
      cloudConsumer: 'worker',
    },
    [JobName.ActivityManualCreate]: {
      jobName: JobName.ActivityManualCreate,
      queueName: QueueName.ActivityParsing,
      handler: activityService.handleActivityManualCreate.bind(activityService),
      label: 'ActivityService.handleActivityManualCreate',
      cloudConsumer: 'worker',
    },
    [JobName.ActivityParseQueueAll]: {
      jobName: JobName.ActivityParseQueueAll,
      queueName: QueueName.BackgroundTask,
      handler: activityService.handleActivityParseQueueAll.bind(activityService),
      label: 'ActivityService.handleActivityParseQueueAll',
    },
    [JobName.ActivityDelete]: {
      jobName: JobName.ActivityDelete,
      queueName: QueueName.BackgroundTask,
      handler: activityService.handleActivityDelete.bind(activityService),
      label: 'ActivityService.handleActivityDelete',
    },
    [JobName.ActivityImageIngest]: {
      jobName: JobName.ActivityImageIngest,
      queueName: QueueName.ImageProcessing,
      handler: activityImageService.handleIngest.bind(activityImageService),
      label: 'ActivityImageService.handleIngest',
    },
    [JobName.ActivityImageAttach]: {
      jobName: JobName.ActivityImageAttach,
      queueName: QueueName.ImageProcessing,
      handler: activityImageService.handleAttach.bind(activityImageService),
      label: 'ActivityImageService.handleAttach',
    },
    [JobName.ActivityVideoIngest]: {
      jobName: JobName.ActivityVideoIngest,
      queueName: QueueName.VideoProcessing,
      handler: activityVideoService.handleIngest.bind(activityVideoService),
      label: 'ActivityVideoService.handleIngest',
    },
    [JobName.ActivityVideoCollect]: {
      jobName: JobName.ActivityVideoCollect,
      queueName: QueueName.VideoProcessing,
      handler: activityVideoService.handleCollect.bind(activityVideoService),
      label: 'ActivityVideoService.handleCollect',
    },
    [JobName.ActivityImageGenerateThumbnails]: {
      jobName: JobName.ActivityImageGenerateThumbnails,
      queueName: QueueName.ImageProcessing,
      handler: activityImageService.handleGenerateThumbnails.bind(activityImageService),
      label: 'ActivityImageService.handleGenerateThumbnails',
    },
    [JobName.ActivityImageGenerateQueueAll]: {
      jobName: JobName.ActivityImageGenerateQueueAll,
      queueName: QueueName.BackgroundTask,
      handler: activityImageService.handleQueueAll.bind(activityImageService),
      label: 'ActivityImageService.handleQueueAll',
    },
    [JobName.UserAvatarUpload]: {
      jobName: JobName.UserAvatarUpload,
      queueName: QueueName.ImageProcessing,
      handler: userService.handleAvatarUpload.bind(userService),
      label: 'UserService.handleAvatarUpload',
    },
    [JobName.FileDelete]: {
      jobName: JobName.FileDelete,
      queueName: QueueName.Storage,
      handler: storageService.handleFileDelete.bind(storageService),
      label: 'StorageService.handleFileDelete',
    },
    [JobName.TemporaryFileCleanup]: {
      jobName: JobName.TemporaryFileCleanup,
      queueName: QueueName.Storage,
      handler: storageService.handleTemporaryFileCleanup.bind(storageService),
      label: 'StorageService.handleTemporaryFileCleanup',
    },
    [JobName.TakeoutArchiveExtract]: {
      jobName: JobName.TakeoutArchiveExtract,
      queueName: QueueName.BackgroundTask,
      handler: uploadService.handleTakeoutArchiveExtract.bind(uploadService),
      label: 'UploadService.handleTakeoutArchiveExtract',
    },
    [JobName.DataExportBuild]: {
      jobName: JobName.DataExportBuild,
      queueName: QueueName.Storage,
      handler: exportService.handleBuild.bind(exportService),
      label: 'ExportService.handleBuild',
    },
    [JobName.DataExportCleanup]: {
      jobName: JobName.DataExportCleanup,
      queueName: QueueName.Storage,
      handler: exportService.handleCleanup.bind(exportService),
      label: 'ExportService.handleCleanup',
    },
  };

  return Object.values(handlers);
};
