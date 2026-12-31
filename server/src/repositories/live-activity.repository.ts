import { sql } from 'kysely';

import { LiveActivityStatus, type ActivityType } from 'src/enum';
import { notBlocked } from 'src/repositories/social.repository';
import type { LiveActivityTable } from 'src/schema/tables/live-activity.table';
import type { KondisDatabase } from 'src/types';
import { roundCoordinate } from 'src/utils/activity-details';

type LivePointInput = {
  sequence: number;
  recordedAt: Date;
  latitude: number;
  longitude: number;
  altitude: number | null;
  accuracyMeters: number;
};

export class LiveActivityRepository {
  constructor(private readonly db: KondisDatabase) {}

  getById(id: string, userId?: string) {
    return this.db
      .selectFrom('live_activity')
      .selectAll()
      .where('id', '=', id)
      .$if(!!userId, (query) => query.where('user_id', '=', userId!))
      .executeTakeFirst();
  }

  getByClientSessionId(userId: string, clientSessionId: string) {
    return this.db
      .selectFrom('live_activity')
      .selectAll()
      .where('user_id', '=', userId)
      .where('client_session_id', '=', clientSessionId)
      .executeTakeFirst();
  }

  /**
   * The viewer's own activities in progress, plus strength workouts of people they follow who share them.
   * GPS activities stay with their owner; a share link is the way to show those.
   * Activities the server has not heard from in three hours are left out, the owner's included: an app
   * that crashed or lost its session never ends its recording, which would otherwise stay on the feed for good.
   */
  listActiveVisible(viewerId: string) {
    return this.db
      .selectFrom('live_activity')
      .selectAll('live_activity')
      .where('status', 'in', [LiveActivityStatus.Recording, LiveActivityStatus.Paused])
      .where(
        sql<boolean>`coalesce(live_activity.last_received_at, live_activity.created_at) >= now() - interval '3 hours'`,
      )
      .where(({ or, and, eb, exists, selectFrom, not }) =>
        or([
          eb('live_activity.user_id', '=', viewerId),
          and([
            eb('live_activity.progress', 'is not', null),
            exists(
              selectFrom('user_follow')
                .select('follower_id')
                .where('follower_id', '=', viewerId)
                .whereRef('followee_id', '=', sql.ref('live_activity.user_id')),
            ),
            not(
              exists(
                selectFrom('strength_preference')
                  .select('user_id')
                  .whereRef('strength_preference.user_id', '=', sql.ref('live_activity.user_id'))
                  .where('share_live', '=', false),
              ),
            ),
            notBlocked(viewerId, sql`live_activity.user_id::uuid`),
          ]),
        ]),
      )
      .orderBy('started_at', 'desc')
      .execute();
  }

  getByShareTokenHash(hash: string) {
    return this.db
      .selectFrom('live_activity')
      .selectAll()
      .where('share_token_hash', '=', hash)
      .where('status', 'in', [LiveActivityStatus.Recording, LiveActivityStatus.Paused, LiveActivityStatus.Ended])
      .where('share_expires_at', '>', new Date())
      .executeTakeFirst();
  }

  /**
  Starts a recording, or returns the one that another request of the same session started in the meantime. The update
  changes nothing; without it the statement would not return that row.
  */
  create(input: { userId: string; clientSessionId: string; sport: ActivityType; startedAt: Date }) {
    return this.db
      .insertInto('live_activity')
      .values({
        user_id: input.userId,
        client_session_id: input.clientSessionId,
        sport: input.sport,
        started_at: input.startedAt,
        status: LiveActivityStatus.Recording,
        elapsed_seconds: 0,
        distance_meters: 0,
        last_sequence: 0,
      })
      .onConflict((conflict) =>
        conflict.columns(['user_id', 'client_session_id']).doUpdateSet({ client_session_id: input.clientSessionId }),
      )
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  deleteById(id: string, userId: string) {
    return this.db.deleteFrom('live_activity').where('id', '=', id).where('user_id', '=', userId).execute();
  }

  deleteOtherSessions(userId: string, clientSessionId: string) {
    return this.db
      .deleteFrom('live_activity')
      .where('user_id', '=', userId)
      .where('client_session_id', '!=', clientSessionId)
      .execute();
  }

  /**
  Deletes the points of activities the server has heard nothing of for a week. The activity itself stays, and so does
  the finished workout, which the app uploads with a track of its own.
  */
  deleteOldPoints() {
    return this.db
      .deleteFrom('live_activity_point')
      .using('live_activity')
      .whereRef('live_activity.id', '=', 'live_activity_point.live_activity_id')
      .where(sql<boolean>`live_activity.last_received_at < now() - interval '7 days'`)
      .execute();
  }

  /**
  Stores a batch and moves the activity on in one statement, whatever the length of the recording. A batch the phone
  sends again changes neither the points nor `last_point_at`, and the status is left to whoever set it last.
  */
  appendPoints(id: string, points: LivePointInput[], elapsedSeconds: number, distanceMeters: number) {
    const last = points.toSorted((a, b) => b.sequence - a.sequence)[0]!;
    return this.db
      .with('stored', (db) =>
        db
          .insertInto('live_activity_point')
          .values(
            points.map((point) => ({
              live_activity_id: id,
              sequence: point.sequence,
              recorded_at: point.recordedAt,
              latitude: point.latitude,
              longitude: point.longitude,
              altitude: point.altitude,
              accuracy_meters: point.accuracyMeters,
            })),
          )
          .onConflict((conflict) => conflict.doNothing()),
      )
      .updateTable('live_activity')
      .set({
        last_sequence: sql<number>`greatest(last_sequence, ${last.sequence})`,
        last_point_at: sql<Date>`CASE WHEN last_sequence < ${last.sequence} THEN ${last.recordedAt} ELSE last_point_at END`,
        last_received_at: new Date(),
        elapsed_seconds: elapsedSeconds,
        distance_meters: distanceMeters,
      })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  updateProgress(id: string, status: LiveActivityTable['status'], elapsedSeconds: number, distanceMeters: number) {
    return this.db
      .updateTable('live_activity')
      .set({ status, elapsed_seconds: elapsedSeconds, distance_meters: distanceMeters, last_received_at: new Date() })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
  }

  setShareToken(id: string, tokenHash: string, expiresAt: Date) {
    return this.db
      .updateTable('live_activity')
      .set({ share_token_hash: tokenHash, share_expires_at: expiresAt })
      .where('id', '=', id)
      .execute();
  }

  clearShareToken(id: string) {
    return this.db
      .updateTable('live_activity')
      .set({ share_token_hash: null, share_expires_at: null })
      .where('id', '=', id)
      .execute();
  }

  /**
  One point, as the phone sent it.
  */
  getPoint(id: string, sequence: number) {
    return this.db
      .selectFrom('live_activity_point')
      .select(['recorded_at', 'longitude', 'latitude'])
      .where('live_activity_id', '=', id)
      .where('sequence', '=', sequence)
      .executeTakeFirst();
  }

  /**
  The positions numbered after `afterSequence`, up to and including `lastSequence`, as [longitude, latitude]. Two
  arrays in one row: a row per point costs several times as much to read. The points are stored as the phone sent them;
  only the route is rounded.
  */
  async getRoute(id: string, afterSequence: number, lastSequence: number): Promise<[number, number][]> {
    const { longitudes, latitudes } = await this.db
      .selectFrom('live_activity_point')
      .select([
        sql<number[] | null>`array_agg(longitude ORDER BY sequence)`.as('longitudes'),
        sql<number[] | null>`array_agg(latitude ORDER BY sequence)`.as('latitudes'),
      ])
      .where('live_activity_id', '=', id)
      .where('sequence', '>', afterSequence)
      .where('sequence', '<=', lastSequence)
      .executeTakeFirstOrThrow();
    return (longitudes ?? []).map((longitude, index) => [
      roundCoordinate(longitude),
      roundCoordinate(latitudes![index]!),
    ]);
  }
}
