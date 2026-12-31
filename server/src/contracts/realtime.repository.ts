import type { ActivityDetailDto, ActivityDto } from 'src/dtos/activity.dto';
import type { LiveActivityProgressEventStatus } from 'src/enum';
import type { LiveStrengthProgress, StrengthWorkoutStatus } from 'src/strength/types';

export type LiveActivityProgressEvent = {
  id: string;
  status: LiveActivityProgressEventStatus;
  elapsedSeconds: number;
  distanceMeters: number;
  lastSequence: number;
  /**
  When and where the point numbered `lastSequence` was recorded. Null while the recording has no points.
  */
  recordedAt: string | null;
  position: [longitude: number, latitude: number] | null;
};

export type ActivityCommentEvent = {
  id: string;
  body: string;
  createdAt: string;
  updatedAt: string;
  user: {
    id: string;
    firstName: string;
    lastName: string;
    avatarUrl: string | null;
  };
};

export type NotificationCreatedEvent = {
  recipientId: string;
  id: string;
  type: 'activity_like' | 'activity_comment' | 'follow_request';
  createdAt: string;
  activityId: string | null;
};

export type NotificationsReadEvent = {
  userId: string;
  readAt: string;
};

/**
Tells the owner's other devices to refetch the workout.
*/
export type StrengthWorkoutEvent = {
  id: string;
  status: StrengthWorkoutStatus;
  revision: number;
};

/**
What the owner's followers see of a workout in progress.
*/
export type LiveStrengthEvent = {
  id: string;
  status: 'recording' | 'paused' | 'ended' | 'discarded';
  startedAt: string;
  activityId: string | null;
  progress: LiveStrengthProgress;
};

export type EventMap = {
  SessionRevoked: [sessionId: string];
  JobUpdated: [];
  ActivityCreate: [activity: ActivityDto];
  ActivityUploadSkipped: [activity: Pick<ActivityDto, 'id' | 'name' | 'sport'>, uploadFileName: string];
  ActivityUpdate: [activity: ActivityDto];
  ActivityCommentCreated: [activity: Pick<ActivityDto, 'id'>, comment: ActivityCommentEvent];
  ActivityCommentUpdated: [activity: Pick<ActivityDto, 'id'>, comment: ActivityCommentEvent];
  ActivityCommentDeleted: [activity: Pick<ActivityDto, 'id'>, commentId: string];
  ActivityLikeUpdated: [activity: { id: string; likeCount: number }];
  ActivityBestEffortsAvailable: [activity: Pick<ActivityDetailDto, 'id' | 'bestEfforts'>];
  NotificationCreated: [notification: NotificationCreatedEvent];
  NotificationsRead: [notification: NotificationsReadEvent];
  LiveActivityUpdated: [userId: string, activity: LiveActivityProgressEvent];
  StrengthWorkoutUpdated: [userId: string, workout: StrengthWorkoutEvent];
  LiveStrengthUpdated: [userId: string, live: LiveStrengthEvent];
};

export type EmitEvent = keyof EventMap;
export type ArgsOf<T extends EmitEvent> = EventMap[T];

export abstract class RealtimeRepository {
  abstract emit<T extends EmitEvent>(event: T, ...args: ArgsOf<T>): Promise<void>;
}
