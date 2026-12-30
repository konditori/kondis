import type { Insertable, Selectable, Updateable } from 'kysely';
import type { StravaConnectionTable } from 'src/schema/tables/strava-connection.table';
import type { StravaExportStatus, StravaExportTable } from 'src/schema/tables/strava-export.table';
import type { KondisDatabase, KondisExecutor } from 'src/types';

export type StravaConnection = Selectable<StravaConnectionTable>;
export type StravaConnectionUpdate = Omit<Updateable<StravaConnectionTable>, 'user_id' | 'created_at' | 'updated_at'>;
export type StravaExport = Selectable<StravaExportTable>;
export type StravaExportUpdate = Omit<
  Updateable<StravaExportTable>,
  'activity_id' | 'user_id' | 'created_at' | 'updated_at'
>;

const STALE_EXPORT_MS = 60 * 60 * 1000;

/**
Stored Strava credentials and the record of what each activity's export did.
*/
export class StravaConnectionRepository {
  constructor(private readonly db: KondisDatabase) {}

  get(userId: string): Promise<StravaConnection | undefined> {
    return this.db.selectFrom('strava_connection').selectAll().where('user_id', '=', userId).executeTakeFirst();
  }

  async save(userId: string, values: StravaConnectionUpdate): Promise<StravaConnection> {
    const insert: Insertable<StravaConnectionTable> = { ...values, user_id: userId };
    return this.db
      .insertInto('strava_connection')
      .values(insert)
      .onConflict((conflict) => conflict.column('user_id').doUpdateSet(values))
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  /**
  Take the pending authorization with this state, so it can be completed once.
  */
  takeState(userId: string, state: string): Promise<StravaConnection | undefined> {
    return this.db
      .updateTable('strava_connection')
      .set({ oauth_state: null, oauth_state_expires_at: null })
      .where('user_id', '=', userId)
      .where('oauth_state', '=', state)
      .where('oauth_state_expires_at', '>', new Date())
      .returningAll()
      .executeTakeFirst();
  }

  /**
  Save a refreshed cookie unless the user has replaced or removed the one it came from in the meantime.
  */
  async replaceCookie(userId: string, previous: string, cookie: string): Promise<void> {
    await this.db
      .updateTable('strava_connection')
      .set({ session_cookie: cookie })
      .where('user_id', '=', userId)
      .where('session_cookie', '=', previous)
      .execute();
  }

  /**
  Save refreshed tokens unless the user has replaced or removed the connection they came from in the meantime.
  */
  async replaceTokens(
    userId: string,
    previousRefreshToken: string,
    tokens: Pick<StravaConnectionUpdate, 'access_token' | 'refresh_token' | 'token_expires_at'>,
  ): Promise<void> {
    await this.db
      .updateTable('strava_connection')
      .set(tokens)
      .where('user_id', '=', userId)
      .where('refresh_token', '=', previousRefreshToken)
      .execute();
  }

  async deleteIfEmpty(userId: string): Promise<void> {
    await this.db
      .deleteFrom('strava_connection')
      .where('user_id', '=', userId)
      .where('client_id', 'is', null)
      .where('access_token', 'is', null)
      .where('session_cookie', 'is', null)
      .execute();
  }

  getExport(activityId: string, userId: string): Promise<StravaExport | undefined> {
    return this.db
      .selectFrom('strava_export')
      .selectAll()
      .where('activity_id', '=', activityId)
      .where('user_id', '=', userId)
      .executeTakeFirst();
  }

  /**
  Queue an export unless one is already queued or running. Returns the export when it was queued, or nothing when
  another one is under way.
  */
  queueExport(
    activityId: string,
    userId: string,
    executor: KondisExecutor = this.db,
  ): Promise<StravaExport | undefined> {
    const queued = { status: 'queued' as StravaExportStatus, method: null, strava_activity_id: null, error: null };
    return executor
      .insertInto('strava_export')
      .values({ activity_id: activityId, user_id: userId, ...queued })
      .onConflict((conflict) =>
        conflict
          .column('activity_id')
          .doUpdateSet(queued)
          // An export that has said nothing for an hour has died with its job, so it may be tried again.
          .where((eb) =>
            eb.or([
              eb('strava_export.status', 'not in', ['queued', 'uploading']),
              eb('strava_export.updated_at', '<', new Date(Date.now() - STALE_EXPORT_MS)),
            ]),
          ),
      )
      .returningAll()
      .executeTakeFirst();
  }

  async updateExport(activityId: string, values: StravaExportUpdate): Promise<void> {
    await this.db.updateTable('strava_export').set(values).where('activity_id', '=', activityId).execute();
  }
}
