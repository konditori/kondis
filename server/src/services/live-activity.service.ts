import { Effect } from 'effect';
import { fromPromise } from 'src/effect';
import { LiveActivityProgressEventStatus, LiveActivityStatus, type ActivityType } from 'src/enum';
import { NotFoundError } from 'src/errors';
import { LiveActivityRepository } from 'src/repositories/live-activity.repository';
import type { LiveActivityStatus as StoredLiveActivityStatus } from 'src/schema/tables/live-activity.table';
import { BaseService } from 'src/services/base.service';

type PointInput = {
  sequence: number;
  recordedAt: string;
  latitude: number;
  longitude: number;
  altitude?: number | null;
  accuracyMeters: number;
};
const SHARE_LIFETIME_MS = 24 * 60 * 60 * 1000;

export class LiveService extends BaseService {
  create(userId: string, input: { clientSessionId: string; sport: ActivityType; startedAt: string }) {
    return Effect.gen(this, function* () {
      const existing = yield* fromPromise(() =>
        this.liveActivityRepository.getByClientSessionId(userId, input.clientSessionId),
      );
      const activity =
        existing ??
        (yield* fromPromise(() =>
          this.liveActivityRepository.create({
            userId,
            clientSessionId: input.clientSessionId,
            sport: input.sport,
            startedAt: new Date(input.startedAt),
          }),
        ));
      return yield* this.toDto(activity, userId);
    });
  }

  list(userId: string) {
    return Effect.gen(this, function* () {
      const activities = yield* fromPromise(() => this.liveActivityRepository.listActiveVisible(userId));
      return yield* Effect.forEach(activities, (activity) => this.toDto(activity, userId), {
        concurrency: 'unbounded',
      });
    });
  }

  get(id: string, userId: string) {
    return Effect.gen(this, function* () {
      const activity = yield* fromPromise(() => this.liveActivityRepository.getById(id, userId));
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: 'Live activity not found' }));
      }
      return yield* this.toDto(activity, userId);
    });
  }

  getShared(token: string) {
    return Effect.gen(this, function* () {
      const tokenHash = yield* this.hashToken(token);
      const activity = yield* fromPromise(() => this.liveActivityRepository.getByShareTokenHash(tokenHash));
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: 'This live tracking link has expired or was revoked' }));
      }
      return yield* this.toDto(activity);
    });
  }

  appendPoints(
    id: string,
    userId: string,
    input: { points: PointInput[]; elapsedSeconds: number; distanceMeters: number },
  ) {
    return Effect.gen(this, function* () {
      const activity = yield* fromPromise(() => this.liveActivityRepository.getById(id, userId));
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: 'Live activity not found' }));
      }
      if (activity.status === LiveActivityStatus.Ended || activity.status === LiveActivityStatus.Discarded) {
        return { id: activity.id, lastSequence: activity.last_sequence };
      }
      yield* fromPromise(() =>
        this.liveActivityRepository.appendPoints(
          id,
          input.points.map((point) => ({
            ...point,
            altitude: point.altitude ?? null,
            recordedAt: new Date(point.recordedAt),
          })),
        ),
      );
      const updated = yield* fromPromise(() =>
        this.liveActivityRepository.updateProgress(id, activity.status, input.elapsedSeconds, input.distanceMeters),
      );
      const acknowledged = updated ?? activity;
      let latestPoint = input.points[0]!;
      for (const point of input.points.slice(1)) {
        if (point.sequence > latestPoint.sequence) {
          latestPoint = point;
        }
      }
      if (acknowledged.status !== LiveActivityStatus.Discarded) {
        yield* fromPromise(() =>
          this.eventRepository.emit('LiveActivityUpdated', userId, {
            id: acknowledged.id,
            status: acknowledged.status as LiveActivityProgressEventStatus,
            elapsedSeconds: acknowledged.elapsed_seconds,
            distanceMeters: acknowledged.distance_meters,
            lastSequence: acknowledged.last_sequence,
            recordedAt: latestPoint.recordedAt,
            position: [latestPoint.longitude, latestPoint.latitude],
          }),
        );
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
      const activity = yield* fromPromise(() => this.liveActivityRepository.getById(id, userId));
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: 'Live activity not found' }));
      }
      if (activity.status === LiveActivityStatus.Discarded) {
        return yield* this.toDto(activity, userId);
      }
      const updated = yield* fromPromise(() =>
        this.liveActivityRepository.updateProgress(id, input.status, input.elapsedSeconds, input.distanceMeters),
      );
      return yield* this.toDto(updated ?? activity, userId);
    });
  }

  createShare(id: string, userId: string) {
    return Effect.gen(this, function* () {
      const activity = yield* fromPromise(() => this.liveActivityRepository.getById(id, userId));
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: 'Live activity not found' }));
      }
      const token = this.cryptoRepository.randomToken(24);
      const expiresAt = new Date(Date.now() + SHARE_LIFETIME_MS);
      const tokenHash = yield* this.hashToken(token);
      yield* fromPromise(() => this.liveActivityRepository.setShareToken(id, tokenHash, expiresAt));
      return { token, expiresAt: expiresAt.toISOString() };
    });
  }

  revokeShare(id: string, userId: string): Effect.Effect<void, Error> {
    return Effect.gen(this, function* () {
      const activity = yield* fromPromise(() => this.liveActivityRepository.getById(id, userId));
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: 'Live activity not found' }));
      }
      yield* fromPromise(() => this.liveActivityRepository.clearShareToken(id));
    });
  }

  discard(id: string, userId: string): Effect.Effect<void, Error> {
    return Effect.gen(this, function* () {
      const activity = yield* fromPromise(() => this.liveActivityRepository.getById(id, userId));
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: 'Live activity not found' }));
      }
      yield* fromPromise(() => this.liveActivityRepository.clearShareToken(id));
      yield* fromPromise(() =>
        this.liveActivityRepository.updateProgress(
          id,
          LiveActivityStatus.Discarded,
          activity.elapsed_seconds,
          activity.distance_meters,
        ),
      );
    });
  }

  // The public demo has one simulated device. This cleanup is deliberately
  // separate from discard(), which preserves a user's own activity history.
  deleteOtherSessions(userId: string, clientSessionId: string): Effect.Effect<void, Error> {
    return Effect.gen(this, function* () {
      yield* fromPromise(() => this.liveActivityRepository.deleteOtherSessions(userId, clientSessionId));
    });
  }

  delete(id: string, userId: string): Effect.Effect<void, Error> {
    return Effect.gen(this, function* () {
      const activity = yield* fromPromise(() => this.liveActivityRepository.getById(id, userId));
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: 'Live activity not found' }));
      }
      yield* fromPromise(() => this.liveActivityRepository.deleteById(id, userId));
    });
  }

  private toDto(activity: Awaited<ReturnType<LiveActivityRepository['getById']>> & {}, viewerId?: string) {
    return Effect.gen(this, function* () {
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: 'Live activity not found' }));
      }
      // Strength workouts have no points; the athlete is shown to signed-in viewers only.
      const [points, athlete] = yield* Effect.all(
        [
          activity.progress
            ? Effect.succeed([])
            : fromPromise(() => this.liveActivityRepository.listPoints(activity.id)),
          viewerId ? fromPromise(() => this.socialRepository.getUser(activity.user_id)) : Effect.succeed(undefined),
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
        route: points.map((point) => [point.longitude, point.latitude] as [number, number]),
        athlete: athlete ?? null,
        strength: activity.progress,
      };
    });
  }

  private hashToken(token: string) {
    return fromPromise(() => this.cryptoRepository.sha256(token));
  }
}
