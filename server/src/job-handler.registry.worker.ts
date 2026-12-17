import { Effect } from 'effect';
import { JobName } from 'src/enum';
import { JobError } from 'src/errors';
import { createJobHandlers, type AnyJobHandlerDescriptor, type JobHandlers } from 'src/jobs/job-handler';
import { JOB_QUEUE } from 'src/jobs/job-semantics';
import type { ActivityService } from 'src/services/activity.service';
import type { AuthService } from 'src/services/auth.service';
import type { StravaService } from 'src/services/strava.service';
import type { StrengthService } from 'src/services/strength.service';
import type { WorkerUploadService } from 'src/services/worker-upload.service';

const unavailableWorkerStorage = () =>
  Effect.fail(new JobError({ message: 'STORAGE_BUCKET is required for activity processing' }));

type WorkerServices = {
  authService: Pick<AuthService, 'handleCredentialCleanup'>;
  activityService?: Pick<
    ActivityService,
    | 'handleActivityBestEffortCompute'
    | 'handleActivityBestEffortRank'
    | 'handleActivityMetricCompute'
    | 'handleActivityManualCreate'
    | 'handleActivityParse'
    | 'handleActivityRouteMatchCompute'
  >;
  uploadService?: Pick<WorkerUploadService, 'handleActivityUpload'>;
  strengthService?: Pick<StrengthService, 'handleStrengthLogImport' | 'handleRecordsRecompute'>;
  stravaService?: Pick<StravaService, 'handleExport'>;
};

export const createWorkerJobHandlers = ({
  authService,
  activityService,
  uploadService,
  strengthService,
  stravaService,
}: WorkerServices): JobHandlers => {
  const handlers: JobHandlers = {
    [JobName.StrengthLogImport]:
      strengthService?.handleStrengthLogImport.bind(strengthService) ?? unavailableWorkerStorage,
    [JobName.StrengthRecordsRecompute]:
      strengthService?.handleRecordsRecompute.bind(strengthService) ?? unavailableWorkerStorage,
    [JobName.StravaExport]: stravaService?.handleExport.bind(stravaService) ?? unavailableWorkerStorage,
    [JobName.AuthCredentialCleanup]: authService.handleCredentialCleanup.bind(authService),
    [JobName.ActivityUpload]: uploadService?.handleActivityUpload.bind(uploadService) ?? unavailableWorkerStorage,
    [JobName.ActivityParse]: activityService?.handleActivityParse.bind(activityService) ?? unavailableWorkerStorage,
    [JobName.ActivityMetricCompute]:
      activityService?.handleActivityMetricCompute.bind(activityService) ?? unavailableWorkerStorage,
    [JobName.ActivityBestEffortCompute]:
      activityService?.handleActivityBestEffortCompute.bind(activityService) ?? unavailableWorkerStorage,
    [JobName.ActivityBestEffortRank]:
      activityService?.handleActivityBestEffortRank.bind(activityService) ?? unavailableWorkerStorage,
    [JobName.ActivityRouteMatchCompute]:
      activityService?.handleActivityRouteMatchCompute.bind(activityService) ?? unavailableWorkerStorage,
    [JobName.ActivityManualCreate]:
      activityService?.handleActivityManualCreate.bind(activityService) ?? unavailableWorkerStorage,
  };
  return createJobHandlers(
    Object.entries(handlers).map(([name, handler]) => ({
      jobName: name as JobName,
      queueName: JOB_QUEUE[name as JobName],
      handler,
      label: `Worker.${name}`,
      cloudConsumer: 'worker',
    })) as AnyJobHandlerDescriptor[],
    ['worker'],
  );
};
