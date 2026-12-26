import type { Insertable, Selectable, Updateable } from 'kysely';
import { ActivityBestEffortTable } from 'src/schema/tables/activity-best-effort.table';
import { ActivityCommentTable } from 'src/schema/tables/activity-comment.table';
import { ActivityImageFileTable } from 'src/schema/tables/activity-image-file.table';
import { ActivityImageTable } from 'src/schema/tables/activity-image.table';
import { ActivityLikeTable } from 'src/schema/tables/activity-like.table';
import { ActivityMetricTable } from 'src/schema/tables/activity-metric.table';
import { ActivityStreamTable } from 'src/schema/tables/activity-stream.table';
import { ActivityTable } from 'src/schema/tables/activity.table';
import { AuthBootstrapTable } from 'src/schema/tables/auth-bootstrap.table';
import { AuthRateLimitTable } from 'src/schema/tables/auth-rate-limit.table';
import { AuthSessionTable } from 'src/schema/tables/auth-session.table';
import { AuthTicketTable } from 'src/schema/tables/auth-ticket.table';
import { BackgroundJobTable } from 'src/schema/tables/background-job.table';
import { DataExportTable } from 'src/schema/tables/data-export.table';
import { ExerciseTable } from 'src/schema/tables/exercise.table';
import { FollowRequestTable } from 'src/schema/tables/follow-request.table';
import { LapTable } from 'src/schema/tables/lap.table';
import { LiveActivityPointTable } from 'src/schema/tables/live-activity-point.table';
import { LiveActivityTable } from 'src/schema/tables/live-activity.table';
import { McpAuditTable } from 'src/schema/tables/mcp-audit.table';
import { McpCredentialTable } from 'src/schema/tables/mcp-credential.table';
import { McpOAuthClientTable } from 'src/schema/tables/mcp-oauth-client.table';
import { McpOAuthCodeTable } from 'src/schema/tables/mcp-oauth-code.table';
import { McpOperationTable } from 'src/schema/tables/mcp-operation.table';
import { McpPreferenceTable } from 'src/schema/tables/mcp-preference.table';
import { McpUploadTable } from 'src/schema/tables/mcp-upload.table';
import { NotificationTable } from 'src/schema/tables/notification.table';
import { StravaConnectionTable } from 'src/schema/tables/strava-connection.table';
import { StravaExportTable } from 'src/schema/tables/strava-export.table';
import { StrengthBlockTable } from 'src/schema/tables/strength-block.table';
import { StrengthExercisePreferenceTable } from 'src/schema/tables/strength-exercise-preference.table';
import { StrengthImportTable } from 'src/schema/tables/strength-import.table';
import { StrengthOpTable } from 'src/schema/tables/strength-op.table';
import { StrengthPreferenceTable } from 'src/schema/tables/strength-preference.table';
import { StrengthRecordStateTable } from 'src/schema/tables/strength-record-state.table';
import { StrengthRecordTable } from 'src/schema/tables/strength-record.table';
import { StrengthRoutineTable } from 'src/schema/tables/strength-routine.table';
import { StrengthSetTable } from 'src/schema/tables/strength-set.table';
import { StrengthWorkoutTable } from 'src/schema/tables/strength-workout.table';
import { TakeoutImportItemTable } from 'src/schema/tables/takeout-import-item.table';
import { TakeoutImportTable } from 'src/schema/tables/takeout-import.table';
import { UploadRequestTable } from 'src/schema/tables/upload-request.table';
import { UploadTable } from 'src/schema/tables/upload.table';
import { UserBlockTable } from 'src/schema/tables/user-block.table';
import { UserFollowTable } from 'src/schema/tables/user-follow.table';
import { UserTable } from 'src/schema/tables/user.table';

export interface DB {
  exercise: ExerciseTable;
  strength_preference: StrengthPreferenceTable;
  strength_exercise_preference: StrengthExercisePreferenceTable;
  strength_routine: StrengthRoutineTable;
  strength_workout: StrengthWorkoutTable;
  strength_block: StrengthBlockTable;
  strength_set: StrengthSetTable;
  strength_op: StrengthOpTable;
  strength_record: StrengthRecordTable;
  strength_record_state: StrengthRecordStateTable;
  strength_import: StrengthImportTable;
  user: UserTable;
  auth_bootstrap: AuthBootstrapTable;
  auth_rate_limit: AuthRateLimitTable;
  auth_session: AuthSessionTable;
  auth_ticket: AuthTicketTable;
  mcp_preference: McpPreferenceTable;
  mcp_audit: McpAuditTable;
  mcp_credential: McpCredentialTable;
  mcp_oauth_client: McpOAuthClientTable;
  mcp_oauth_code: McpOAuthCodeTable;
  mcp_operation: McpOperationTable;
  mcp_upload: McpUploadTable;
  background_job: BackgroundJobTable;
  upload: UploadTable;
  upload_request: UploadRequestTable;
  activity: ActivityTable;
  activity_best_effort: ActivityBestEffortTable;
  activity_metric: ActivityMetricTable;
  activity_image: ActivityImageTable;
  activity_image_file: ActivityImageFileTable;
  activity_stream: ActivityStreamTable;
  activity_route_match: ActivityRouteMatchTable;
  lap: LapTable;
  live_activity: LiveActivityTable;
  live_activity_point: LiveActivityPointTable;
  follow_request: FollowRequestTable;
  user_follow: UserFollowTable;
  user_block: UserBlockTable;
  activity_like: ActivityLikeTable;
  activity_comment: ActivityCommentTable;
  notification: NotificationTable;
  takeout_import: TakeoutImportTable;
  takeout_import_item: TakeoutImportItemTable;
  strava_connection: StravaConnectionTable;
  strava_export: StravaExportTable;
  data_export: DataExportTable;
}

export interface ActivityRouteMatchTable {
  activity_id: string;
  matched_activity_id: string;
}

export type Upload = Selectable<UploadTable>;
export type NewUpload = Insertable<UploadTable>;
export type UploadUpdate = Updateable<UploadTable>;
export type UploadRequest = Selectable<UploadRequestTable>;
export type NewUploadRequest = Insertable<UploadRequestTable>;

export type Activity = Selectable<ActivityTable>;
export type NewActivity = Insertable<ActivityTable>;
export type ActivityUpdate = Updateable<ActivityTable>;

export type ActivityImage = Selectable<ActivityImageTable>;
export type NewActivityImage = Insertable<ActivityImageTable>;
export type ActivityImageUpdate = Updateable<ActivityImageTable>;
export type ActivityImageFile = Selectable<ActivityImageFileTable>;
export type NewActivityImageFile = Insertable<ActivityImageFileTable>;

export type ActivityBestEffort = Selectable<ActivityBestEffortTable>;
export type NewActivityBestEffort = Insertable<ActivityBestEffortTable>;

export type ActivityMetric = Selectable<ActivityMetricTable>;
export type NewActivityMetric = Insertable<ActivityMetricTable>;

export type ActivityStream = Selectable<ActivityStreamTable>;
export type NewActivityStream = Insertable<ActivityStreamTable>;

export type Lap = Selectable<LapTable>;
export type NewLap = Insertable<LapTable>;

export type LiveActivity = Selectable<LiveActivityTable>;
export type NewLiveActivity = Insertable<LiveActivityTable>;
export type LiveActivityPoint = Selectable<LiveActivityPointTable>;
export type NewLiveActivityPoint = Insertable<LiveActivityPointTable>;
export type FollowRequest = Selectable<FollowRequestTable>;
export type UserFollow = Selectable<UserFollowTable>;
export type UserBlock = Selectable<UserBlockTable>;
export type ActivityLike = Selectable<ActivityLikeTable>;
export type ActivityComment = Selectable<ActivityCommentTable>;
export type NewActivityComment = Insertable<ActivityCommentTable>;
export type Notification = Selectable<NotificationTable>;

export { StreamType } from 'src/enum';
export { type UploadStatus } from 'src/types/uploads';

export type Exercise = Selectable<ExerciseTable>;
export type StrengthPreference = Selectable<StrengthPreferenceTable>;
export type StrengthExercisePreference = Selectable<StrengthExercisePreferenceTable>;
export type StrengthRoutine = Selectable<StrengthRoutineTable>;
export type StrengthWorkout = Selectable<StrengthWorkoutTable>;
export type StrengthBlock = Selectable<StrengthBlockTable>;
export type StrengthSet = Selectable<StrengthSetTable>;
export type StrengthRecord = Selectable<StrengthRecordTable>;

export type DataExport = Selectable<DataExportTable>;
export type NewDataExport = Insertable<DataExportTable>;
