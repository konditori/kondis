import type { ActivityType } from 'src/enum';
import { JobName, QueueName } from 'src/enum';
import type { ActivityTag } from 'src/types';

export interface IBaseJob {
  force?: boolean;
}

export interface IEntityJob extends IBaseJob {
  id: string;
}

export interface IActivityUploadJob {
  userId?: string;
  originalName: string;
  storagePath: string;
  checksum?: string;
  activityName?: string;
  activityDescription?: string;
  activitySport?: ActivityType;
  activityTags?: ActivityTag[];
  takeoutImportId?: string;
  takeoutItemKey?: string;
  images?: IActivityImageStage[];
  /**
  The upload_request row of a POST /upload/activity; the job records there what it did with the file.
  */
  uploadRequestId?: string;
  /**
  The app that sent the file, kept on the upload.
  */
  source?: string;
}

export interface IActivityImageStage {
  originalName: string;
  storagePath: string;
  checksum: string;
  caption?: string;
  sortOrder: number;
  // A video from a takeout, staged whole in storage. Without it the stage is a photo.
  kind?: 'video';
  size?: number;
}

export interface IActivityParseJob extends IEntityJob {
  activityName?: string;
  activityDescription?: string;
  activitySport?: ActivityType;
  activityTags?: ActivityTag[];
  takeoutImportId?: string;
  takeoutItemKey?: string;
  images?: IActivityImageStage[];
}

export interface IManualActivityJob extends IEntityJob {
  userId?: string;
  sourceId?: string;
  activityName?: string;
  activityDescription?: string;
  activitySport: ActivityType;
  activityTags?: ActivityTag[];
  startedAt: string;
  elapsedTime: number;
  movingTime?: number | null;
  distance?: number | null;
  elevationGain?: number | null;
  elevationLoss?: number | null;
  avgSpeed?: number | null;
  maxSpeed?: number | null;
  avgHr?: number | null;
  maxHr?: number | null;
  calories?: number | null;
  takeoutImportId?: string;
  takeoutItemKey?: string;
  images?: IActivityImageStage[];
}

export interface IActivityImageIngestJob {
  imageId: string;
  uploadId: string;
  storagePath: string;
  originalName: string;
  checksum: string;
  /*
  Set for the photos of an import, which let photos added by hand go first.
  */
  imported?: boolean;
}

export interface IActivityImageAttachJob {
  uploadId: string;
  images: IActivityImageStage[];
}

export interface IActivityVideoIngestJob {
  videoId: string;
  /*
  The stored files that make up a video that has not been put together yet, in order: the chunks of an upload, or
  the one file a takeout staged. They are joined into the video's original and deleted. Without them the original is
  already stored, and the job only hands it to the video processor again.
  */
  parts?: string[];
  // How many times the video was handed over again because the processor had lost it.
  resubmits?: number;
  // Set for the videos of an import, which let videos added by hand go first.
  imported?: boolean;
}

export interface IActivityVideoCollectJob {
  videoId: string;
  // How many times the job has asked how the conversion is going.
  polls: number;
  resubmits?: number;
  imported?: boolean;
}

export interface ITakeoutArchiveExtractJob {
  importId: string;
  userId: string;
  // Each run unpacks for a few minutes and queues the next pass, so no run outlives the job expiry.
  pass: number;
}

export interface IStravaExportJob {
  activityId: string;
  userId: string;
}

export interface IStrengthTakeoutImportJob {
  userId: string;
  // A temporary file with the strength files of a Kondis takeout, which the job deletes once it is done.
  storagePath: string;
}

export interface IDataExportBuildJob {
  exportId: string;
  // Each pass writes one zip part and queues the next, so no run outlives the job expiry.
  pass: number;
}

/**
What a put-off ranking carries: everything it and the requests it took over asked for.
*/
export interface IBestEffortRankBatch {
  // The activities to announce once their ranks are in.
  activityIds: string[];
  // Whose efforts to rank; null ranks everyone's.
  userIds: string[] | null;
  // When the oldest of the requests was first seen, in milliseconds since the epoch.
  since: number;
  // Whether every request was for a new activity, so that only the kinds of effort these have need new ranks.
  onlyAdded?: boolean;
  // Whether every request was, as below.
  prompt?: boolean;
}

export interface IBestEffortRankJob {
  // The activity whose best efforts were just computed. It is announced once its ranks are in.
  id?: string;
  // Whose efforts to rank. Without it, everyone's are.
  userId?: string;
  // The activity is new. Any other change can also move ranks among efforts of a kind the activity no longer has.
  added?: boolean;
  // Somebody just sent the activity and looks for its ranks, unlike those of an import.
  prompt?: boolean;
  batch?: IBestEffortRankBatch;
}

export interface IUserAvatarUploadJob {
  userId: string;
  // The new picture. Without one the job makes the small copy of the picture the user has.
  storagePath?: string;
  // Where to store it, when the person who sent it was told the address already.
  avatarPath?: string;
}

export type JobItem =
  | { name: JobName.AuthCredentialCleanup; data: Record<string, never> }
  | { name: JobName.ActivityUpload; data: IActivityUploadJob }
  | { name: JobName.ActivityMetricCompute; data: IEntityJob }
  | { name: JobName.ActivityBestEffortCompute; data: IEntityJob }
  | { name: JobName.ActivityBestEffortRank; data: IBestEffortRankJob }
  | { name: JobName.ActivityRouteMatchCompute; data: IEntityJob }
  | { name: JobName.ActivityParse; data: IActivityParseJob }
  | { name: JobName.ActivityManualCreate; data: IManualActivityJob }
  | { name: JobName.StrengthLogImport; data: { userId: string; importId?: string; csv: string } }
  | { name: JobName.StrengthRecordsRecompute; data: { userId: string } }
  | { name: JobName.ActivityParseQueueAll; data: IBaseJob }
  | { name: JobName.ActivityDelete; data: IEntityJob }
  | { name: JobName.ActivityImageIngest; data: IActivityImageIngestJob }
  | { name: JobName.ActivityImageAttach; data: IActivityImageAttachJob }
  | { name: JobName.ActivityVideoIngest; data: IActivityVideoIngestJob }
  | { name: JobName.ActivityVideoCollect; data: IActivityVideoCollectJob }
  | { name: JobName.ActivityImageGenerateThumbnails; data: IEntityJob }
  | { name: JobName.ActivityImageGenerateQueueAll; data: IBaseJob }
  | { name: JobName.UserAvatarUpload; data: IUserAvatarUploadJob }
  | { name: JobName.FileDelete; data: { paths: string[] } }
  | { name: JobName.TemporaryFileCleanup; data: Record<string, never> }
  | { name: JobName.TakeoutArchiveExtract; data: ITakeoutArchiveExtractJob }
  | { name: JobName.StravaExport; data: IStravaExportJob }
  | { name: JobName.DataExportBuild; data: IDataExportBuildJob }
  | { name: JobName.DataExportCleanup; data: Record<string, never> }
  | { name: JobName.StrengthTakeoutImport; data: IStrengthTakeoutImportJob };

export type Jobs = { [K in JobItem['name']]: (JobItem & { name: K })['data'] };
export type JobOf<T extends JobName> = Jobs[T];

export interface JobCounts {
  active: number;
  queued: number;
  deferred: number;
  ready: number;
  failed: number;
  total: number;
}

export interface QueueStatus {
  paused: boolean;
}

export type QueueStatusReport = {
  jobCounts: JobCounts;
  queueStatus: QueueStatus;
};

export type AllJobStatusResponse = Record<QueueName, QueueStatusReport>;

export type JobHistoryStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'skipped';

export interface JobHistoryEntry {
  id: string;
  name: string;
  activityId: string | null;
  queue: QueueName;
  status: JobHistoryStatus;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  attempt: number;
  error: string | null;
}

export interface JobHistoryResponse {
  jobs: JobHistoryEntry[];
  total: number;
}
