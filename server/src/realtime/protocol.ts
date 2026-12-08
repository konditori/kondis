import type {
  ActivityCommentEvent,
  ArgsOf,
  EmitEvent,
  LiveActivityProgressEvent,
  LiveStrengthEvent,
  NotificationCreatedEvent,
  StrengthWorkoutEvent,
} from 'src/contracts/realtime.repository';
import type { ActivityDetailDto, ActivityDto } from 'src/dtos/activity.dto';

export type WebsocketEvent =
  | { type: 'session.revoked'; sessionId: string }
  | { type: 'job.updated' }
  | { type: 'activity.created' | 'activity.updated'; activity: ActivityDto }
  | { type: 'activity.upload.skipped'; activity: Pick<ActivityDto, 'id' | 'name' | 'sport'>; uploadFileName: string }
  | {
      type: 'activity.comment.created' | 'activity.comment.updated';
      activity: Pick<ActivityDto, 'id'>;
      comment: ActivityCommentEvent;
    }
  | { type: 'activity.comment.deleted'; activity: Pick<ActivityDto, 'id'>; commentId: string }
  | { type: 'activity.like.updated'; activity: { id: string; likeCount: number } }
  | { type: 'activity.best-efforts.available'; activity: Pick<ActivityDetailDto, 'id' | 'bestEfforts'> }
  | { type: 'notification.created'; notification: NotificationCreatedEvent }
  | { type: 'notifications.read'; userId: string; readAt: string }
  | { type: 'live-activity.updated'; userId: string; activity: LiveActivityProgressEvent }
  | { type: 'strength-workout.updated'; userId: string; workout: StrengthWorkoutEvent }
  | { type: 'live-strength.updated'; userId: string; live: LiveStrengthEvent };

type EventSerializers = { [T in EmitEvent]: (...args: ArgsOf<T>) => WebsocketEvent };

export const eventSerializers: EventSerializers = {
  SessionRevoked: (sessionId) => ({ type: 'session.revoked', sessionId }),
  JobUpdated: () => ({ type: 'job.updated' }),
  ActivityCreate: (activity) => ({ type: 'activity.created', activity }),
  ActivityUploadSkipped: (activity, uploadFileName) => ({ type: 'activity.upload.skipped', activity, uploadFileName }),
  ActivityUpdate: (activity) => ({ type: 'activity.updated', activity }),
  ActivityCommentCreated: (activity, comment) => ({ type: 'activity.comment.created', activity, comment }),
  ActivityCommentUpdated: (activity, comment) => ({ type: 'activity.comment.updated', activity, comment }),
  ActivityCommentDeleted: (activity, commentId) => ({ type: 'activity.comment.deleted', activity, commentId }),
  ActivityLikeUpdated: (activity) => ({ type: 'activity.like.updated', activity }),
  ActivityBestEffortsAvailable: (activity) => ({ type: 'activity.best-efforts.available', activity }),
  NotificationCreated: (notification) => ({ type: 'notification.created', notification }),
  NotificationsRead: (notification) => ({ type: 'notifications.read', ...notification }),
  LiveActivityUpdated: (userId, activity) => ({ type: 'live-activity.updated', userId, activity }),
  StrengthWorkoutUpdated: (userId, workout) => ({ type: 'strength-workout.updated', userId, workout }),
  LiveStrengthUpdated: (userId, live) => ({ type: 'live-strength.updated', userId, live }),
};

export const serializeRealtimeEvent = <T extends EmitEvent>(event: T, ...args: ArgsOf<T>): WebsocketEvent =>
  (eventSerializers[event] as (...values: ArgsOf<T>) => WebsocketEvent)(...args);

const hasStringId = (value: unknown) =>
  typeof value === 'object' && value !== null && typeof (value as { id?: unknown }).id === 'string';

/**
The user whose followers receive this event, besides the owner.
*/
export const followerBroadcastOwner = (event: WebsocketEvent): string | undefined =>
  event.type === 'live-strength.updated' ? event.userId : undefined;

/**
Events only their owner receives.
*/
const OWNER_ONLY_EVENTS = new Set<WebsocketEvent['type']>([
  'live-activity.updated',
  'strength-workout.updated',
  'notifications.read',
]);

export const ownerOnlyEventUser = (event: WebsocketEvent): string | undefined =>
  OWNER_ONLY_EVENTS.has(event.type) && 'userId' in event ? event.userId : undefined;

/**
The author of a comment event that carries the comment body. Users in a block relation with the author must not
receive it, matching the filter on the REST comment list.
*/
export const commentAuthorId = (event: WebsocketEvent): string | undefined =>
  event.type === 'activity.comment.created' || event.type === 'activity.comment.updated'
    ? event.comment.user.id
    : undefined;

export const isWebsocketEvent = (value: unknown): value is WebsocketEvent => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const event = value as Record<string, unknown>;
  if (event.type === 'job.updated') {
    return true;
  }
  if (event.type === 'session.revoked') {
    return typeof event.sessionId === 'string';
  }
  if (event.type === 'notification.created') {
    return typeof event.notification === 'object' && event.notification !== null;
  }
  if (event.type === 'notifications.read') {
    return typeof event.userId === 'string' && typeof event.readAt === 'string';
  }
  if (event.type === 'live-activity.updated') {
    return (
      typeof event.userId === 'string' &&
      typeof event.activity === 'object' &&
      event.activity !== null &&
      typeof (event.activity as { id?: unknown }).id === 'string'
    );
  }
  if (event.type === 'strength-workout.updated') {
    return typeof event.userId === 'string' && hasStringId(event.workout);
  }
  if (event.type === 'live-strength.updated') {
    return typeof event.userId === 'string' && hasStringId(event.live);
  }
  if (
    ![
      'activity.created',
      'activity.updated',
      'activity.upload.skipped',
      'activity.comment.created',
      'activity.comment.updated',
      'activity.comment.deleted',
      'activity.like.updated',
      'activity.best-efforts.available',
    ].includes(String(event.type))
  ) {
    return false;
  }
  if (
    (event.type === 'activity.comment.created' || event.type === 'activity.comment.updated') &&
    !(hasStringId(event.comment) && hasStringId((event.comment as { user?: unknown }).user))
  ) {
    return false;
  }
  return (
    typeof event.activity === 'object' &&
    event.activity !== null &&
    typeof (event.activity as { id?: unknown }).id === 'string'
  );
};

export { type NotificationsReadEvent } from 'src/contracts/realtime.repository';
