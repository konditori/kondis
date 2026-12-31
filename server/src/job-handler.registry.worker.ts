import { Effect } from 'effect';
import { JobName } from 'src/enum';
import { JobError } from 'src/errors';
import type { JobHandlers } from 'src/jobs/job-handler';
import type { ActivityService } from 'src/services/activity.service';
import type { AuthService } from 'src/services/auth.service';
import type { LiveService } from 'src/services/live-activity.service';
import type { StravaService } from 'src/services/strava.service';
import type { StrengthService } from 'src/services/strength.service';
import type { UploadService } from 'src/services/upload.service';

const unavailableWorkerStorage = () =>
  Effect.fail(new JobError({ message: 'STORAGE_BUCKET is required for activity processing' }));

type WorkerServices = {
  authService: Pick<AuthService, 'handleCredentialCleanup'>;
  activityService: Pick<
    ActivityService,
    | 'handleActivityBestEffortCompute'
    | 'handleActivityBestEffortRank'
    | 'handleActivityMetricCompute'
    | 'handleActivityManualCreate'
    | 'handleActivityParse'
    | 'handleActivityRouteMatchCompute'
  >;
  liveActivityService: Pick<LiveService, 'handlePointCleanup'>;
  uploadService?: Pick<UploadService, 'handleActivityUpload'>;
  strengthService: Pick<StrengthService, 'handleStrengthLogImport' | 'handleRecordsRecompute'>;
  stravaService?: Pick<StravaService, 'handleExport'>;
};

export const createWorkerJobHandlers = ({
  authService,
  activityService,
  liveActivityService,
  uploadService,
  strengthService,
  stravaService,
}: WorkerServices): JobHandlers => ({
  [JobName.StrengthLogImport]: strengthService.handleStrengthLogImport.bind(strengthService),
  [JobName.StrengthRecordsRecompute]: strengthService.handleRecordsRecompute.bind(strengthService),
  [JobName.StravaExport]: stravaService?.handleExport.bind(stravaService) ?? unavailableWorkerStorage,
  [JobName.AuthCredentialCleanup]: authService.handleCredentialCleanup.bind(authService),
  [JobName.LiveActivityPointCleanup]: liveActivityService.handlePointCleanup.bind(liveActivityService),
  [JobName.ActivityUpload]: uploadService?.handleActivityUpload.bind(uploadService) ?? unavailableWorkerStorage,
  [JobName.ActivityParse]: activityService.handleActivityParse.bind(activityService),
  [JobName.ActivityMetricCompute]: activityService.handleActivityMetricCompute.bind(activityService),
  [JobName.ActivityBestEffortCompute]: activityService.handleActivityBestEffortCompute.bind(activityService),
  [JobName.ActivityBestEffortRank]: activityService.handleActivityBestEffortRank.bind(activityService),
  [JobName.ActivityRouteMatchCompute]: activityService.handleActivityRouteMatchCompute.bind(activityService),
  [JobName.ActivityManualCreate]: activityService.handleActivityManualCreate.bind(activityService),
});
