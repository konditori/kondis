import { Effect } from 'effect';
import type { ActivityCommentEvent } from 'src/contracts/realtime.repository';
import { fromPromise } from 'src/effect';
import { BadRequestError, NotFoundError } from 'src/errors';
import { BaseService } from 'src/services/base.service';
import { publicMediaUrl } from 'src/utils/media';

export class SocialService extends BaseService {
  people(viewerId: string, query?: string) {
    return Effect.gen(this, function* () {
      const users = yield* fromPromise(() => this.socialRepository.searchUsers(viewerId, query));
      return yield* fromPromise(() =>
        Promise.all(
          users.map(async (user) => ({ user, relation: await this.socialRepository.relation(viewerId, user.id) })),
        ),
      );
    });
  }

  person(viewerId: string, id: string) {
    return Effect.gen(this, function* () {
      const user = yield* fromPromise(() => this.socialRepository.getUser(id));
      if (!user) {
        return yield* Effect.fail(new NotFoundError({ message: 'Person does not exist' }));
      }
      const relation = yield* fromPromise(() => this.socialRepository.relation(viewerId, id));
      if (relation.blockedViewer) {
        return yield* Effect.fail(new NotFoundError({ message: 'Person does not exist' }));
      }
      return { user, relation };
    });
  }

  sendRequest(viewerId: string, targetId: string) {
    return Effect.gen(this, function* () {
      if (viewerId === targetId) {
        return yield* Effect.fail(new BadRequestError({ message: 'You cannot follow yourself' }));
      }
      if (!(yield* fromPromise(() => this.socialRepository.getUser(targetId)))) {
        return yield* Effect.fail(new NotFoundError({ message: 'Person does not exist' }));
      }
      const before = yield* fromPromise(() => this.socialRepository.relation(viewerId, targetId));
      const relation = yield* fromPromise(() => this.socialRepository.sendRequest(viewerId, targetId));
      if (relation.blockedByViewer || relation.blockedViewer) {
        return yield* Effect.fail(new NotFoundError({ message: 'Person does not exist' }));
      }
      if (!before.outgoingRequest && relation.outgoingRequest) {
        yield* this.notify(targetId, viewerId, 'follow_request', null);
      }
      return relation;
    });
  }

  acceptRequest(viewerId: string, requestId: string) {
    return Effect.gen(this, function* () {
      if (!(yield* fromPromise(() => this.socialRepository.acceptRequest(requestId, viewerId)))) {
        return yield* Effect.fail(new NotFoundError({ message: 'Follow request does not exist' }));
      }
      return { accepted: true };
    });
  }

  ignoreRequest(viewerId: string, requestId: string): Effect.Effect<void, Error> {
    return Effect.gen(this, function* () {
      const result = yield* fromPromise(() => this.socialRepository.ignoreRequest(requestId, viewerId));
      if (Number(result[0]?.numDeletedRows ?? 0) === 0) {
        return yield* Effect.fail(new NotFoundError({ message: 'Follow request does not exist' }));
      }
    });
  }

  cancelRequest(viewerId: string, targetId: string): Effect.Effect<void, Error> {
    return Effect.gen(this, function* () {
      const result = yield* fromPromise(() => this.socialRepository.cancelRequest(viewerId, targetId));
      if (Number(result[0]?.numDeletedRows ?? 0) === 0) {
        return yield* Effect.fail(new NotFoundError({ message: 'Follow request does not exist' }));
      }
    });
  }

  unfollow(viewerId: string, targetId: string): Effect.Effect<void, Error> {
    return Effect.gen(this, function* () {
      yield* fromPromise(() => this.socialRepository.unfollow(viewerId, targetId));
    });
  }

  requests(viewerId: string, direction: 'incoming' | 'outgoing') {
    return Effect.gen(this, function* () {
      const rows = yield* fromPromise(() => this.socialRepository.listRequests(viewerId, direction));
      return rows.map((row) => ({
        id: row.id,
        createdAt: new Date(row.created_at).toISOString(),
        user: {
          id: row.user_id,
          firstName: row.first_name,
          lastName: row.last_name,
          avatarUrl: this.avatarUrl(row.user_id, row.avatar_path),
        },
      }));
    });
  }

  block(viewerId: string, targetId: string) {
    return Effect.gen(this, function* () {
      if (viewerId === targetId) {
        return yield* Effect.fail(new BadRequestError({ message: 'You cannot block yourself' }));
      }
      if (!(yield* fromPromise(() => this.socialRepository.getUser(targetId)))) {
        return yield* Effect.fail(new NotFoundError({ message: 'Person does not exist' }));
      }
      yield* fromPromise(() => this.socialRepository.block(viewerId, targetId));
      return { blocked: true };
    });
  }

  unblock(viewerId: string, targetId: string): Effect.Effect<void, Error> {
    return Effect.gen(this, function* () {
      yield* fromPromise(() => this.socialRepository.unblock(viewerId, targetId));
    });
  }

  like(activityId: string, viewerId: string, liked: boolean) {
    return Effect.gen(this, function* () {
      const activity = yield* fromPromise(() => this.socialRepository.canViewActivity(activityId, viewerId));
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: 'Activity does not exist' }));
      }
      if (liked) {
        const inserted = yield* fromPromise(() => this.socialRepository.addLike(activityId, viewerId));
        if (inserted > 0) {
          yield* this.notify(activity.user_id, viewerId, 'activity_like', activityId);
        }
      } else {
        yield* fromPromise(() => this.socialRepository.removeLike(activityId, viewerId));
      }
      const likeCount = yield* fromPromise(() => this.socialRepository.countLikes(activityId));
      yield* fromPromise(() =>
        this.eventRepository.emit('ActivityLikeUpdated', {
          id: activityId,
          likeCount,
        }),
      );
      return { liked, likeCount };
    });
  }

  comments(activityId: string, userId: string, cursor?: string, limit = 50) {
    return Effect.gen(this, function* () {
      if (!(yield* fromPromise(() => this.socialRepository.canViewActivity(activityId, userId)))) {
        return yield* Effect.fail(new NotFoundError({ message: 'Activity does not exist' }));
      }
      const rows = yield* fromPromise(() => this.socialRepository.listComments(activityId, userId, cursor, limit));
      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      return {
        comments: page.map((row) => ({
          id: row.id,
          body: row.body,
          createdAt: new Date(row.created_at).toISOString(),
          updatedAt: new Date(row.updated_at).toISOString(),
          user: {
            id: row.user_id,
            firstName: row.first_name,
            lastName: row.last_name,
            avatarUrl: this.avatarUrl(row.user_id, row.avatar_path),
          },
        })),
        nextCursor: hasMore ? (page.at(-1)?.id ?? null) : null,
      };
    });
  }

  addComment(activityId: string, userId: string, body: string) {
    return Effect.gen(this, function* () {
      const activity = yield* fromPromise(() => this.socialRepository.canViewActivity(activityId, userId));
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: 'Activity does not exist' }));
      }
      const user = yield* fromPromise(() => this.socialRepository.getUser(userId));
      if (!user) {
        return yield* Effect.fail(new NotFoundError({ message: 'Person does not exist' }));
      }
      const row = yield* fromPromise(() =>
        this.socialRepository.createComment({
          activity_id: activityId,
          user_id: userId,
          body: body.trim(),
        }),
      );
      yield* this.notify(activity.user_id, userId, 'activity_comment', activityId);
      const comment: ActivityCommentEvent = {
        id: row.id,
        body: row.body,
        createdAt: new Date(row.created_at).toISOString(),
        updatedAt: new Date(row.updated_at).toISOString(),
        user,
      };
      yield* fromPromise(() => this.eventRepository.emit('ActivityCommentCreated', { id: activityId }, comment));
      return comment;
    });
  }

  updateComment(activityId: string, commentId: string, userId: string, body: string) {
    return Effect.gen(this, function* () {
      const comment = yield* fromPromise(() => this.socialRepository.getComment(activityId, commentId, userId));
      if (!comment) {
        return yield* Effect.fail(new NotFoundError({ message: 'Comment does not exist' }));
      }
      const row = yield* fromPromise(() => this.socialRepository.updateComment(commentId, body.trim()));
      const user = yield* fromPromise(() => this.socialRepository.getUser(userId));
      if (!user) {
        return yield* Effect.fail(new NotFoundError({ message: 'Person does not exist' }));
      }
      const updatedComment: ActivityCommentEvent = {
        id: row.id,
        body: row.body,
        createdAt: new Date(row.created_at).toISOString(),
        updatedAt: new Date(row.updated_at).toISOString(),
        user,
      };
      yield* fromPromise(() => this.eventRepository.emit('ActivityCommentUpdated', { id: activityId }, updatedComment));
      return updatedComment;
    });
  }

  deleteComment(activityId: string, commentId: string, userId: string): Effect.Effect<void, Error> {
    return Effect.gen(this, function* () {
      const row = yield* fromPromise(() => this.socialRepository.deleteComment(activityId, commentId, userId));
      if (!row) {
        return yield* Effect.fail(new NotFoundError({ message: 'Comment does not exist' }));
      }
      yield* fromPromise(() => this.eventRepository.emit('ActivityCommentDeleted', { id: activityId }, row.id));
    });
  }

  likers(activityId: string, viewerId: string) {
    return Effect.gen(this, function* () {
      if (!(yield* fromPromise(() => this.socialRepository.canViewActivity(activityId, viewerId)))) {
        return yield* Effect.fail(new NotFoundError({ message: 'Activity does not exist' }));
      }
      const rows = yield* fromPromise(() => this.socialRepository.listLikers(activityId));
      return rows.map((user) => ({
        id: user.id,
        firstName: user.first_name,
        lastName: user.last_name,
        avatarUrl: this.avatarUrl(user.id, user.avatar_path),
      }));
    });
  }

  notifications(viewerId: string, limit = 20) {
    return Effect.gen(this, function* () {
      const [rows, unreadCount] = yield* Effect.all(
        [
          fromPromise(() => this.socialRepository.listNotifications(viewerId, Math.min(Math.max(limit, 1), 50))),
          fromPromise(() => this.socialRepository.countUnreadNotifications(viewerId)),
        ],
        { concurrency: 'unbounded' },
      );
      return {
        notifications: rows.map((row) => ({
          id: row.id,
          type: row.type,
          createdAt: new Date(row.created_at).toISOString(),
          activityId: row.activity_id,
          activityName: row.activity_name,
          readAt: row.read_at ? new Date(row.read_at).toISOString() : null,
          actor: {
            id: row.actor_id,
            firstName: row.first_name,
            lastName: row.last_name,
            avatarUrl: this.avatarUrl(row.actor_id, row.avatar_path),
          },
        })),
        unreadCount,
      };
    });
  }

  markNotificationsRead(viewerId: string) {
    return Effect.gen(this, function* () {
      const readAt = new Date();
      yield* fromPromise(() => this.socialRepository.markNotificationsRead(viewerId, readAt));
      yield* fromPromise(() =>
        this.eventRepository.emit('NotificationsRead', { userId: viewerId, readAt: readAt.toISOString() }),
      );
      return { markedRead: true };
    });
  }

  private notify(
    recipientId: string | null,
    actorId: string,
    type: 'activity_like' | 'activity_comment' | 'follow_request',
    activityId: string | null,
  ) {
    return Effect.gen(this, function* () {
      if (!recipientId || recipientId === actorId) {
        return;
      }
      const row = yield* fromPromise(() =>
        this.socialRepository.createNotification({
          user_id: recipientId,
          actor_id: actorId,
          type,
          activity_id: activityId,
        }),
      );
      yield* fromPromise(() =>
        this.eventRepository.emit('NotificationCreated', {
          recipientId,
          id: row.id,
          type: row.type,
          createdAt: new Date(row.created_at).toISOString(),
          activityId: row.activity_id,
        }),
      );
    });
  }

  private avatarUrl(userId: string, path: string | null): string | null {
    return path ? publicMediaUrl(this.mediaBaseUrl, path, `/api/v1/users/${userId}/avatar`) : null;
  }
}
