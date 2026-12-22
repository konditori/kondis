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
The response header in which the realtime object says how many sockets are connected. A publisher that sees
listeners works out the audience of its next events itself, on the database connection it already has.
*/
export const REALTIME_LISTENERS_HEADER = 'kondis-realtime-listeners';

/**
The most recipients a publisher sends along with an event. Past this the realtime object looks them up.
*/
export const MAX_PUBLISHED_AUDIENCE = 1000;

/**
The most events one publication may carry.
*/
export const MAX_PUBLISHED_EVENTS = 50;

export const eventActivityId = (event: WebsocketEvent): string | undefined =>
  'activity' in event ? event.activity.id : undefined;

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
Events addressed by what they carry: a role, a session or a named recipient.
*/
const ADDRESSED_EVENTS = new Set<WebsocketEvent['type']>(['job.updated', 'session.revoked', 'notification.created']);

/**
Whether the event goes to an audience that has to be looked up: the owner of its activity, or the broadcasting
user, and their followers.
*/
export const hasAudience = (event: WebsocketEvent): boolean =>
  !ADDRESSED_EVENTS.has(event.type) && !ownerOnlyEventUser(event);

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

/**
A publication that names its recipients, so the realtime object does not have to look them up.
*/
export type AddressedPublication = { event: WebsocketEvent; audience: string[] };

export const isAddressedPublication = (value: unknown): value is AddressedPublication => {
  if (typeof value !== 'object' || value === null || 'type' in value) {
    return false;
  }
  const { event, audience } = value as { event?: unknown; audience?: unknown };
  return (
    isWebsocketEvent(event) &&
    hasAudience(event) &&
    Array.isArray(audience) &&
    audience.length <= MAX_PUBLISHED_AUDIENCE &&
    audience.every((id) => typeof id === 'string')
  );
};
