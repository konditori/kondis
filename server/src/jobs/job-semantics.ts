import { JobName, QueueName } from 'src/enum';
import type { JobItem } from 'src/types/jobs';

export type CloudJobConsumer = 'node' | 'worker';
export type QueuePolicy = 'exclusive' | 'standard';

export const CLOUD_JOB_CONSUMER: Record<JobName, CloudJobConsumer> = {
  [JobName.AuthCredentialCleanup]: 'worker',
  [JobName.ActivityUpload]: 'worker',
  [JobName.ActivityMetricCompute]: 'worker',
  [JobName.ActivityBestEffortCompute]: 'worker',
  [JobName.ActivityBestEffortRank]: 'worker',
  [JobName.ActivityRouteMatchCompute]: 'worker',
  [JobName.ActivityParse]: 'worker',
  [JobName.ActivityManualCreate]: 'worker',
  [JobName.StrengthLogImport]: 'worker',
  [JobName.StrengthRecordsRecompute]: 'worker',
  [JobName.StravaExport]: 'worker',
  [JobName.ActivityParseQueueAll]: 'node',
  [JobName.ActivityDelete]: 'node',
  [JobName.ActivityImageIngest]: 'node',
  [JobName.ActivityImageAttach]: 'node',
  [JobName.ActivityVideoIngest]: 'node',
  [JobName.ActivityVideoCollect]: 'node',
  [JobName.ActivityImageGenerateThumbnails]: 'node',
  [JobName.ActivityImageGenerateQueueAll]: 'node',
  [JobName.UserAvatarUpload]: 'node',
  [JobName.FileDelete]: 'node',
  [JobName.TemporaryFileCleanup]: 'node',
  [JobName.TakeoutArchiveExtract]: 'node',
  [JobName.DataExportBuild]: 'node',
  [JobName.DataExportCleanup]: 'node',
  [JobName.StrengthTakeoutImport]: 'node',
};

export const JOB_QUEUE: Record<JobName, QueueName> = {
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
  [JobName.StravaExport]: QueueName.BackgroundTask,
  [JobName.ActivityParseQueueAll]: QueueName.BackgroundTask,
  [JobName.ActivityDelete]: QueueName.BackgroundTask,
  [JobName.ActivityImageIngest]: QueueName.ImageProcessing,
  [JobName.ActivityImageAttach]: QueueName.ImageProcessing,
  [JobName.ActivityVideoIngest]: QueueName.VideoProcessing,
  [JobName.ActivityVideoCollect]: QueueName.VideoProcessing,
  [JobName.ActivityImageGenerateThumbnails]: QueueName.ImageProcessing,
  [JobName.ActivityImageGenerateQueueAll]: QueueName.BackgroundTask,
  [JobName.UserAvatarUpload]: QueueName.ImageProcessing,
  [JobName.FileDelete]: QueueName.Storage,
  [JobName.TemporaryFileCleanup]: QueueName.Storage,
  [JobName.TakeoutArchiveExtract]: QueueName.BackgroundTask,
  [JobName.DataExportBuild]: QueueName.Storage,
  [JobName.DataExportCleanup]: QueueName.Storage,
  [JobName.StrengthTakeoutImport]: QueueName.BackgroundTask,
};

const singleton = (singletonKey: string): { singletonKey: string; singletonSeconds: number } => ({
  singletonKey,
  singletonSeconds: 60,
});

const jobKey = (singletonKey: string): { singletonKey: string } => ({ singletonKey });

export const getJobOptions = (
  item: JobItem,
): { singletonKey?: string; singletonSeconds?: number; priority?: number } => {
  switch (item.name) {
    case JobName.AuthCredentialCleanup: {
      return singleton(item.name);
    }
    case JobName.ActivityUpload: {
      // A takeout item is one job however often the same file is imported; throttling it by
      // checksum would drop a re-import's job and leave its item waiting for ever.
      if (item.data.takeoutImportId && item.data.takeoutItemKey) {
        return jobKey(`${item.name}:${item.data.takeoutImportId}:${item.data.takeoutItemKey}`);
      }
      return singleton(`${item.name}:${item.data.checksum ?? item.data.storagePath}`);
    }
    case JobName.ActivityMetricCompute: {
      return jobKey(`${item.name}:${item.data.id}`);
    }
    case JobName.ActivityBestEffortCompute: {
      return jobKey(`${item.name}:${item.data.id}`);
    }
    // No key. Matching takes over the waiting requests, so with one an edit would wait for the matching that waits for
    // the edited activity. It would also drop a request made while the job of the same activity runs on its old route.
    case JobName.ActivityRouteMatchCompute: {
      return {};
    }
    // The activities of an import share their queue with the ones people upload, and let those go first. So do the
    // uploads that are parsed again.
    case JobName.ActivityParse: {
      return {
        ...singleton(`${item.name}:${item.data.id}`),
        ...((item.data.takeoutImportId || item.data.force) && { priority: -1 }),
      };
    }
    case JobName.ActivityManualCreate: {
      return { ...jobKey(`${item.name}:${item.data.id}`), ...(item.data.takeoutImportId && { priority: -1 }) };
    }
    case JobName.ActivityDelete: {
      return jobKey(`${item.name}:${item.data.id}`);
    }
    case JobName.StrengthLogImport:
    case JobName.StrengthRecordsRecompute: {
      return {};
    }
    case JobName.ActivityBestEffortRank: {
      return {
        singletonKey: `${item.name}:${crypto.randomUUID()}`,
        priority: -1,
      };
    }
    // The photos of an import share their queue with the photos people add by hand, and let those go first.
    case JobName.ActivityImageIngest: {
      return { ...jobKey(`${item.name}:${item.data.imageId}`), ...(item.data.imported && { priority: -1 }) };
    }
    case JobName.ActivityImageAttach: {
      return { ...jobKey(`${item.name}:${item.data.uploadId}`), priority: -1 };
    }
    case JobName.ActivityVideoIngest: {
      return {
        ...jobKey(`${item.name}:${item.data.videoId}:${item.data.resubmits ?? 0}`),
        ...(item.data.imported && { priority: -1 }),
      };
    }
    case JobName.ActivityVideoCollect: {
      return jobKey(`${item.name}:${item.data.videoId}:${item.data.resubmits ?? 0}:${item.data.polls}`);
    }
    // Queued for many stored photos at once, and lets the photos people add go first.
    case JobName.ActivityImageGenerateThumbnails: {
      return { ...jobKey(`${item.name}:${item.data.id}`), priority: -1 };
    }
    case JobName.ActivityImageGenerateQueueAll: {
      return singleton(item.data.medium ? `${item.name}:medium` : item.name);
    }
    case JobName.ActivityParseQueueAll: {
      return singleton(item.name);
    }
    case JobName.TemporaryFileCleanup: {
      return singleton(item.name);
    }
    case JobName.StravaExport: {
      return jobKey(`${item.name}:${item.data.activityId}`);
    }
    case JobName.TakeoutArchiveExtract: {
      return jobKey(`${item.name}:${item.data.importId}:${item.data.pass}`);
    }
    case JobName.DataExportBuild: {
      return jobKey(`${item.name}:${item.data.exportId}:${item.data.pass}`);
    }
    case JobName.DataExportCleanup: {
      return singleton(item.name);
    }
    case JobName.StrengthTakeoutImport: {
      return jobKey(`${item.name}:${item.data.storagePath}`);
    }
    case JobName.UserAvatarUpload: {
      return item.data.storagePath ? {} : { ...jobKey(`${item.name}:${item.data.userId}`), priority: -1 };
    }
    case JobName.FileDelete: {
      return {};
    }
  }
};

export const QUEUE_POLICY: Record<QueueName, QueuePolicy> = {
  [QueueName.ActivityParsing]: 'standard',
  [QueueName.ActivityEnrichment]: 'standard',
  [QueueName.ActivityRanking]: 'exclusive',
  [QueueName.BackgroundTask]: 'standard',
  [QueueName.ImageProcessing]: 'standard',
  [QueueName.Storage]: 'standard',
  [QueueName.VideoProcessing]: 'standard',
};

export const CRON_JOBS: { item: JobItem; cron: string }[] = [
  {
    item: { name: JobName.AuthCredentialCleanup, data: {} },
    cron: '15 * * * *',
  },
  { item: { name: JobName.TemporaryFileCleanup, data: {} }, cron: '0 4 * * *' },
  { item: { name: JobName.DataExportCleanup, data: {} }, cron: '30 * * * *' },
];

export const JOB_CONCURRENCY = {
  [QueueName.ActivityParsing]: 3,
  [QueueName.ActivityEnrichment]: 3,
  [QueueName.ActivityRanking]: 1,
  [QueueName.BackgroundTask]: 3,
  [QueueName.ImageProcessing]: 2,
  [QueueName.Storage]: 2,
  // A video job streams a large file between storage and the video processor; two at once keep the disk busy enough.
  [QueueName.VideoProcessing]: 2,
} satisfies Record<QueueName, number>;

/**
Queues whose jobs only build rows from what is already stored: the uploaded file and other rows. They write no file
and call no other service, so if a crash loses their last commits the jobs simply run again. The self-hosted server
does not wait for the disk on each of their commits.
*/
export const DERIVED_DATA_QUEUES: ReadonlySet<QueueName> = new Set([
  QueueName.ActivityParsing,
  QueueName.ActivityEnrichment,
  QueueName.ActivityRanking,
]);

export const JOB_BATCH_SIZE = {
  [QueueName.ActivityParsing]: 25,
  [QueueName.ActivityEnrichment]: 25,
  [QueueName.ActivityRanking]: 1,
  [QueueName.BackgroundTask]: 25,
  [QueueName.ImageProcessing]: 25,
  [QueueName.Storage]: 25,
  [QueueName.VideoProcessing]: 25,
} satisfies Record<QueueName, number>;
export const JOB_RETRY_LIMIT = 3;
export const JOB_RETRY_DELAY_SECONDS = 5;
// A file too large for the server's memory kills the server each time it is parsed. A parse whose server died this
// many times in a row is given up, and before that the lost parses start this far apart.
export const JOB_LOST_PARSE_LIMIT = 3;
export const JOB_LOST_PARSE_SPACING_SECONDS = 60;
export const JOB_EXPIRE_SECONDS = 900;
export const JOB_RETENTION_SECONDS = 7 * 24 * 60 * 60;
export const JOB_CRON = true;

export type JobFailureTransition = {
  delaySeconds: number;
  exhausted: boolean;
  retryCount: number;
};

export const getJobFailureTransition = (retryCount: number, retryLimit: number): JobFailureTransition => {
  const nextRetryCount = retryCount + 1;
  return {
    delaySeconds: JOB_RETRY_DELAY_SECONDS * 2 ** retryCount,
    exhausted: nextRetryCount > retryLimit,
    retryCount: nextRetryCount,
  };
};
