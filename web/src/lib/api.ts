import { fetchResponse, runRequest } from "#lib/effect.ts";
import { forgettingFeed } from "#lib/kept-feed.ts";
import { withRequestTimeout } from "#lib/request-timeout.ts";
import {
  activityControllerGetById,
  activityControllerDeleteById,
  activityControllerListBestEfforts,
  activityControllerListMatchedRoutes,
  activityControllerListRecent,
  activityControllerListTypes,
  activityControllerUpdateById,
  type ActivityTypeSettingsOutput,
  type ActivityType_Output,
  ActivityMapType,
  ActivityType,
  AverageMetric,
  type BestEffortSport as BestEffortSportInput,
  type BestEffortType,
  uploadControllerUploadActivity,
  socialControllerFeed,
  socialControllerPeople,
  socialControllerPerson,
  socialControllerActivities,
  socialControllerActivityTotals,
  socialControllerRecords,
  socialControllerSend,
  socialControllerCancel,
  socialControllerUnfollow,
  socialControllerBlock,
  socialControllerUnblock,
  socialControllerRequests,
  socialControllerAccept,
  socialControllerIgnore,
  socialControllerLike,
  socialControllerUnlike,
  socialControllerComments,
  socialControllerComment,
  socialControllerUpdateComment,
  socialControllerDeleteComment,
  socialControllerLikers,
  socialControllerNotifications,
  socialControllerMarkNotificationsRead,
  jobControllerCreateJob,
  jobControllerGetAllJobStatus,
  jobControllerGetJobHistory,
  jobControllerRunQueueCommand,
  type AllJobStatusResponseDtoOutput,
  type JobHistoryResponseDtoOutput,
  type QueueCommandDto as JobQueueCommand,
  type QueueName as JobQueueName,
} from "@kondis/sdk/effect";

export const API_BASE = "/api/v1";

/** Activities per page of the home feed. */
export const FEED_PAGE_SIZE = 20;

/** SDK options for browser requests; each request gives up after its time limit. */
export function getSdkRequestOptions(fetchImpl?: typeof fetch) {
  return {
    baseUrl: API_BASE,
    fetch: forgettingFeed(withRequestTimeout(fetchImpl)),
  };
}

export async function activityImageUpload(
  activityId: string,
  file: File,
  caption?: string,
): Promise<unknown> {
  const body = new FormData();
  body.append("file", file);
  if (caption?.trim()) body.append("caption", caption.trim());
  const response = await runRequest(
    fetchResponse(fetch, `${API_BASE}/activities/${activityId}/images`, {
      method: "POST",
      body,
    }),
  );
  if (!response.ok) throw new Error(`Image upload failed (${response.status})`);
  return response.json();
}

export async function activityImageDelete(
  activityId: string,
  imageId: string,
): Promise<void> {
  const response = await runRequest(
    fetchResponse(
      fetch,
      `${API_BASE}/activities/${activityId}/images/${imageId}`,
      { method: "DELETE" },
    ),
  );
  if (!response.ok) throw new Error(`Image delete failed (${response.status})`);
}

export {
  activityControllerGetById,
  activityControllerDeleteById,
  activityControllerListBestEfforts,
  activityControllerListMatchedRoutes,
  activityControllerListRecent,
  activityControllerListTypes,
  activityControllerUpdateById,
  type ActivityTypeSettingsOutput,
  type ActivityType_Output,
  ActivityMapType,
  ActivityType as ActivityUpdateSport,
  ActivityType as Sport,
  AverageMetric,
  type BestEffortSportInput,
  type BestEffortType,
  uploadControllerUploadActivity,
  socialControllerFeed,
  socialControllerPeople,
  socialControllerPerson,
  socialControllerActivities,
  socialControllerActivityTotals,
  socialControllerRecords,
  socialControllerSend,
  socialControllerCancel,
  socialControllerUnfollow,
  socialControllerBlock,
  socialControllerUnblock,
  socialControllerRequests,
  socialControllerAccept,
  socialControllerIgnore,
  socialControllerLike,
  socialControllerUnlike,
  socialControllerComments,
  socialControllerComment,
  socialControllerUpdateComment,
  socialControllerDeleteComment,
  socialControllerLikers,
  socialControllerNotifications,
  socialControllerMarkNotificationsRead,
  jobControllerCreateJob,
  jobControllerGetAllJobStatus,
  jobControllerGetJobHistory,
  jobControllerRunQueueCommand,
  type AllJobStatusResponseDtoOutput,
  type JobHistoryResponseDtoOutput,
  type JobQueueCommand,
  type JobQueueName,
};
