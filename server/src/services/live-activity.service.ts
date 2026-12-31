import { Effect } from 'effect';
import { squashCause } from 'src/effect';
import { LiveActivityProgressEventStatus, LiveActivityStatus, type ActivityType } from 'src/enum';
import { NotFoundError, type AppError } from 'src/errors';
import { LiveActivityRepository } from 'src/repositories/live-activity.repository';
import type { LiveActivityStatus as StoredLiveActivityStatus } from 'src/schema/tables/live-activity.table';
import { BaseService } from 'src/services/base.service';
import { cardRoute } from 'src/utils/card-route';

type PointInput = {
  sequence: number;
  recordedAt: string;
  latitude: number;
  longitude: number;
  altitude?: number | null;
  accuracyMeters: number;
};
type StoredLiveActivity = NonNullable<Awaited<ReturnType<LiveActivityRepository['updateProgress']>>>;
const SHARE_LIFETIME_MS = 24 * 60 * 60 * 1000;

export class LiveService extends BaseService {
  create(userId: string, input: { clientSessionId: string; sport: ActivityType; startedAt: string }) {
    return Effect.gen(this, function* () {
      const existing = yield* this.liveActivityRepository.getByClientSessionId(userId, input.clientSessionId);
      const activity =
        existing ??
        (yield* this.liveActivityRepository.create({
          userId,
          clientSessionId: input.clientSessionId,
          sport: input.sport,
          startedAt: new Date(input.startedAt),
        }));
      // The route is left out here and in updateState: whoever records has the points, and the route only grows.
      return yield* this.toDto(activity, userId, activity.last_sequence);
    });
  }

  /**
  The activities to show in a list. Their routes are for a small map; `get` and `getShared` return every point.
  */
  list(userId: string) {
    return Effect.gen(this, function* () {
      const activities = yield* this.liveActivityRepository.listActiveVisible(userId);
      return yield* Effect.forEach(
        activities,
        (activity) => this.toDto(activity, userId).pipe(Effect.map((dto) => ({ ...dto, route: cardRoute(dto.route) }))),
        { concurrency: 'unbounded' },
      );
    });
  }

  /**
  With `after`, the route holds only the points numbered after it.
  */
  get(id: string, userId: string, after?: number) {
    return Effect.gen(this, function* () {
      const activity = yield* this.liveActivityRepository.getById(id, userId);
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: 'Live activity not found' }));
      }
      return yield* this.toDto(activity, userId, after);
    });
  }

  getShared(token: string, after?: number) {
    return Effect.gen(this, function* () {
      const tokenHash = yield* this.hashToken(token);
      const activity = yield* this.liveActivityRepository.getByShareTokenHash(tokenHash);
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: 'This live tracking link has expired or was revoked' }));
      }
      return yield* this.toDto(activity, undefined, after);
    });
  }

  appendPoints(
    id: string,
    userId: string,
    input: { points: PointInput[]; elapsedSeconds: number; distanceMeters: number },
  ) {
    return Effect.gen(this, function* () {
      const activity = yield* this.liveActivityRepository.getById(id, userId);
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: 'Live activity not found' }));
      }
      if (activity.status === LiveActivityStatus.Ended || activity.status === LiveActivityStatus.Discarded) {
        return { id: activity.id, lastSequence: activity.last_sequence };
      }
      const acknowledged = yield* this.liveActivityRepository.appendPoints(
        id,
        input.points.map((point) => ({
          ...point,
          altitude: point.altitude ?? null,
          recordedAt: new Date(point.recordedAt),
        })),
        input.elapsedSeconds,
        input.distanceMeters,
      );
      let latestPoint = input.points[0]!;
      for (const point of input.points.slice(1)) {
        if (point.sequence > latestPoint.sequence) {
          latestPoint = point;
        }
      }
      if (acknowledged.status !== LiveActivityStatus.Discarded) {
        yield* this.eventRepository.emit('LiveActivityUpdated', userId, {
          id: acknowledged.id,
          status: acknowledged.status as LiveActivityProgressEventStatus,
          elapsedSeconds: acknowledged.elapsed_seconds,
          distanceMeters: acknowledged.distance_meters,
          lastSequence: acknowledged.last_sequence,
          recordedAt: latestPoint.recordedAt,
          position: [latestPoint.longitude, latestPoint.latitude],
        });
      }
      return { id: acknowledged.id, lastSequence: acknowledged.last_sequence };
    });
  }

  updateState(
    id: string,
    userId: string,
    input: { status: Exclude<StoredLiveActivityStatus, 'discarded'>; elapsedSeconds: number; distanceMeters: number },
  ) {
    return Effect.gen(this, function* () {
      const activity = yield* this.liveActivityRepository.getById(id, userId);
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: 'Live activity not found' }));
      }
      if (activity.status === LiveActivityStatus.Discarded) {
        return yield* this.toDto(activity, userId, activity.last_sequence);
      }
      const updated = yield* this.liveActivityRepository.updateProgress(
        id,
        input.status,
        input.elapsedSeconds,
        input.distanceMeters,
      );
      if (!updated) {
        return yield* this.toDto(activity, userId, activity.last_sequence);
      }
      const [dto] = yield* Effect.all(
        [this.toDto(updated, userId, updated.last_sequence), this.announceState(updated, input.status)],
        { concurrency: 'unbounded' },
      );
      return dto;
    });
  }

  // The state is stored, so the phone gets its answer whether or not anyone hears of it. Strength workouts have
  // events of their own.
  private announceState(
    activity: StoredLiveActivity,
    status: Exclude<StoredLiveActivityStatus, 'discarded'>,
  ): Effect.Effect<void> {
    if (activity.progress) {
      return Effect.void;
    }
    return Effect.gen(this, function* () {
      const point =
        activity.last_sequence > 0
          ? yield* this.liveActivityRepository.getPoint(activity.id, activity.last_sequence)
          : undefined;
      yield* this.eventRepository.emit('LiveActivityUpdated', activity.user_id, {
        id: activity.id,
        status: status as LiveActivityProgressEventStatus,
        elapsedSeconds: activity.elapsed_seconds,
        distanceMeters: activity.distance_meters,
        lastSequence: activity.last_sequence,
        recordedAt: point ? new Date(point.recorded_at).toISOString() : null,
        position: point ? [point.longitude, point.latitude] : null,
      });
    }).pipe(
      Effect.catchAllCause((cause) =>
        Effect.sync(() =>
          this.logger.warn(`Could not announce the state of ${activity.id}: ${String(squashCause(cause))}`),
        ),
      ),
    );
  }

  createShare(id: string, userId: string) {
    return Effect.gen(this, function* () {
      const activity = yield* this.liveActivityRepository.getById(id, userId);
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: 'Live activity not found' }));
      }
      const token = this.cryptoRepository.randomToken(24);
      const expiresAt = new Date(Date.now() + SHARE_LIFETIME_MS);
      const tokenHash = yield* this.hashToken(token);
      yield* this.liveActivityRepository.setShareToken(id, tokenHash, expiresAt);
      return { token, expiresAt: expiresAt.toISOString() };
    });
  }

  revokeShare(id: string, userId: string): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      const activity = yield* this.liveActivityRepository.getById(id, userId);
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: 'Live activity not found' }));
      }
      yield* this.liveActivityRepository.clearShareToken(id);
    });
  }

  discard(id: string, userId: string): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      const activity = yield* this.liveActivityRepository.getById(id, userId);
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: 'Live activity not found' }));
      }
      yield* this.liveActivityRepository.clearShareToken(id);
      yield* this.liveActivityRepository.updateProgress(
        id,
        LiveActivityStatus.Discarded,
        activity.elapsed_seconds,
        activity.distance_meters,
      );
    });
  }

  // The public demo has one simulated device. This cleanup is deliberately
  // separate from discard(), which preserves a user's own activity history.
  deleteOtherSessions(userId: string, clientSessionId: string): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      yield* this.liveActivityRepository.deleteOtherSessions(userId, clientSessionId);
    });
  }

  delete(id: string, userId: string): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      const activity = yield* this.liveActivityRepository.getById(id, userId);
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: 'Live activity not found' }));
      }
      yield* this.liveActivityRepository.deleteById(id, userId);
    });
  }

  private toDto(activity: Awaited<ReturnType<LiveActivityRepository['getById']>> & {}, viewerId?: string, after = 0) {
    return Effect.gen(this, function* () {
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: 'Live activity not found' }));
      }
      // Strength workouts have no points; the athlete is shown to signed-in viewers only. The route stops at the
      // last_sequence read above, so that a viewer who asks for what follows it gets every point once.
      const [route, athlete] = yield* Effect.all(
        [
          activity.progress || activity.last_sequence <= after
            ? Effect.succeed([])
            : this.liveActivityRepository.getRoute(activity.id, after, activity.last_sequence),
          viewerId ? this.socialRepository.getUser(activity.user_id) : Effect.succeed(undefined),
        ],
        { concurrency: 'unbounded' },
      );
      return {
        id: activity.id,
        sport: activity.sport,
        startedAt: new Date(activity.started_at).toISOString(),
        status: activity.status,
        canShare: viewerId === activity.user_id,
        elapsedSeconds: activity.elapsed_seconds,
        distanceMeters: activity.distance_meters,
        lastSequence: activity.last_sequence,
        lastPointAt: activity.last_point_at ? new Date(activity.last_point_at).toISOString() : null,
        lastReceivedAt: activity.last_received_at ? new Date(activity.last_received_at).toISOString() : null,
        answeredAt: new Date().toISOString(),
        route,
        athlete: athlete ?? null,
        strength: activity.progress,
      };
    });
  }

  private hashToken(token: string) {
    return this.cryptoRepository.sha256(token);
  }
}
