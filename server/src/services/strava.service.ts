import { Effect } from 'effect';
import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import { inTransaction } from 'src/contracts/transaction.repository';
import { effectRepository, type EffectRepository } from 'src/effect';
import { JobName, JobStatus, type StreamType } from 'src/enum';
import { BadRequestError, ConflictError, InfrastructureError, NotFoundError, type AppError } from 'src/errors';
import type { ActivityRepository } from 'src/repositories/activity.repository';
import {
  StravaConnectionRepository,
  type StravaConnection,
  type StravaExport,
} from 'src/repositories/strava-connection.repository';
import {
  StravaError,
  StravaRepository,
  type StravaDetails,
  type StravaFile,
  type StravaUploadResult,
} from 'src/repositories/strava.repository';
import type { StravaExportMethod } from 'src/schema/tables/strava-export.table';
import { BaseService, type BaseServiceDeps } from 'src/services/base.service';
import { STRAVA_SPORT_TYPE } from 'src/strava/sport';
import { buildTcx } from 'src/strava/tcx';
import type { JobOf } from 'src/types/jobs';
import { asErrorMessage } from 'src/utils/misc';

type ActivityRow = NonNullable<Awaited<ReturnType<ActivityRepository['getById']>>>;

const STATE_LIFETIME_MS = 15 * 60 * 1000;
// Refresh an access token this long before Strava says it expires.
const TOKEN_MARGIN_MS = 5 * 60 * 1000;
const FILE_FORMATS = { '.fit': 'fit', '.gpx': 'gpx', '.tcx': 'tcx' } as const;

export type StravaConnectionView = {
  method: StravaExportMethod | null;
  api: { clientId: string | null; connected: boolean; athleteName: string | null };
  session: { saved: boolean };
};

export type StravaExportView = {
  available: boolean;
  export: {
    status: StravaExport['status'];
    method: StravaExportMethod | null;
    stravaActivityId: string | null;
    url: string | null;
    error: string | null;
    updatedAt: string;
  } | null;
};

/**
Which way an export goes: the API when the user has approved an application, else the session cookie.
*/
const exportMethod = (connection: StravaConnection | undefined): StravaExportMethod | null => {
  if (connection?.access_token && connection.refresh_token && connection.client_id && connection.client_secret) {
    return 'api';
  }
  return connection?.session_cookie ? 'session' : null;
};

const connectionView = (connection: StravaConnection | undefined): StravaConnectionView => ({
  method: exportMethod(connection),
  api: {
    clientId: connection?.client_id ?? null,
    connected: Boolean(connection?.access_token && connection.refresh_token),
    athleteName: connection?.athlete_name ?? null,
  },
  session: { saved: Boolean(connection?.session_cookie) },
});

const exportView = (row: StravaExport | undefined, available: boolean): StravaExportView => ({
  available,
  export: row
    ? {
        status: row.status,
        method: row.method,
        stravaActivityId: row.strava_activity_id,
        url: row.strava_activity_id ? `https://www.strava.com/activities/${row.strava_activity_id}` : null,
        error: row.error,
        updatedAt: new Date(row.updated_at).toISOString(),
      }
    : null,
});

// Strava reads start_date_local as the wall-clock time, whatever offset is written.
const localStart = (startedAt: Date, offsetMinutes: number | null): string =>
  new Date(startedAt.getTime() + (offsetMinutes ?? 0) * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');

const stravaFailure = (error: unknown): Effect.Effect<never, BadRequestError | InfrastructureError> =>
  error instanceof StravaError
    ? Effect.fail(new BadRequestError({ message: error.message }))
    : Effect.fail(InfrastructureError.from(error));

/**
Connects a user to Strava and sends their activities there. Each export runs as a background job, because Strava
takes a while to process an upload.
*/
export class StravaService extends BaseService {
  private readonly connections: EffectRepository<StravaConnectionRepository>;

  constructor(
    deps: BaseServiceDeps,
    connections: StravaConnectionRepository,
    private readonly strava: StravaRepository,
  ) {
    super(deps);
    this.connections = effectRepository(connections);
  }

  getConnection(userId: string): Effect.Effect<StravaConnectionView, AppError> {
    return this.connections.get(userId).pipe(Effect.map(connectionView));
  }

  /**
  Save the user's API application. A different application needs approving again.
  */
  saveApplication(
    userId: string,
    { clientId, clientSecret }: { clientId: string; clientSecret: string },
  ): Effect.Effect<StravaConnectionView, AppError> {
    return Effect.gen(this, function* () {
      const current = yield* this.connections.get(userId);
      const sameApplication = current?.client_id === clientId && current.client_secret === clientSecret;
      const saved = yield* this.connections.save(userId, {
        client_id: clientId,
        client_secret: clientSecret,
        ...(!sameApplication && {
          access_token: null,
          refresh_token: null,
          token_expires_at: null,
          athlete_name: null,
        }),
      });
      return connectionView(saved);
    });
  }

  /**
  The Strava page where the user approves their application. Strava sends them back to `redirectUri`.
  */
  authorize(userId: string, redirectUri: string): Effect.Effect<{ url: string }, AppError> {
    return Effect.gen(this, function* () {
      const connection = yield* this.connections.get(userId);
      const clientId = connection?.client_id;
      if (!clientId || !connection.client_secret) {
        return yield* Effect.fail(new BadRequestError({ message: 'Save the client ID and client secret first' }));
      }
      const state = this.cryptoRepository.randomToken(24);
      yield* this.connections.save(userId, {
        oauth_state: state,
        oauth_state_expires_at: new Date(Date.now() + STATE_LIFETIME_MS),
      });
      return { url: this.strava.authorizationUrl(clientId, redirectUri, state) };
    });
  }

  completeAuthorization(
    userId: string,
    { code, state, scope }: { code: string; state: string; scope: string },
  ): Effect.Effect<StravaConnectionView, AppError> {
    return Effect.gen(this, function* () {
      const connection = yield* this.connections.takeState(userId, state);
      if (!connection?.client_id || !connection.client_secret) {
        return yield* Effect.fail(
          new BadRequestError({ message: 'This approval has expired or was not started here. Connect again.' }),
        );
      }
      if (!scope.split(',').includes('activity:write')) {
        return yield* Effect.fail(
          new BadRequestError({
            message: 'Kondis needs permission to upload activities. Connect again and leave that box ticked.',
          }),
        );
      }
      const { client_id: clientId, client_secret: clientSecret } = connection;
      const authorization = yield* Effect.tryPromise({
        try: () => this.strava.exchangeCode(clientId, clientSecret, code),
        catch: (error) => error,
      }).pipe(Effect.catchAll(stravaFailure));
      const saved = yield* this.connections.save(userId, {
        access_token: authorization.accessToken,
        refresh_token: authorization.refreshToken,
        token_expires_at: authorization.expiresAt,
        athlete_name: authorization.athleteName,
      });
      return connectionView(saved);
    });
  }

  removeApplication(userId: string): Effect.Effect<StravaConnectionView, AppError> {
    return Effect.gen(this, function* () {
      yield* this.connections.save(userId, {
        client_id: null,
        client_secret: null,
        access_token: null,
        refresh_token: null,
        token_expires_at: null,
        athlete_name: null,
        oauth_state: null,
        oauth_state_expires_at: null,
      });
      yield* this.connections.deleteIfEmpty(userId);
      return connectionView(yield* this.connections.get(userId));
    });
  }

  /**
  Save a session cookie once Strava has accepted it.
  */
  saveSession(userId: string, cookie: string): Effect.Effect<StravaConnectionView, AppError> {
    return Effect.gen(this, function* () {
      const value = cookie.trim().replace(/^_strava4_session=/, '');
      const checked = yield* Effect.tryPromise({
        try: () => this.strava.checkSession(value),
        catch: (error) => error,
      }).pipe(Effect.catchAll(stravaFailure));
      if (!checked.valid) {
        return yield* Effect.fail(
          new BadRequestError({
            message: 'Strava did not accept that cookie. Sign in to strava.com again and copy a fresh one.',
          }),
        );
      }
      return connectionView(yield* this.connections.save(userId, { session_cookie: checked.cookie }));
    });
  }

  removeSession(userId: string): Effect.Effect<StravaConnectionView, AppError> {
    return Effect.gen(this, function* () {
      yield* this.connections.save(userId, { session_cookie: null });
      yield* this.connections.deleteIfEmpty(userId);
      return connectionView(yield* this.connections.get(userId));
    });
  }

  getExport(userId: string, activityId: string): Effect.Effect<StravaExportView, AppError> {
    return Effect.gen(this, function* () {
      yield* this.ownActivity(userId, activityId);
      const connection = yield* this.connections.get(userId);
      const row = yield* this.connections.getExport(activityId, userId);
      return exportView(row, exportMethod(connection) !== null);
    });
  }

  queueExport(userId: string, activityId: string): Effect.Effect<StravaExportView, AppError> {
    return Effect.gen(this, function* () {
      yield* this.ownActivity(userId, activityId);
      if (exportMethod(yield* this.connections.get(userId)) === null) {
        return yield* Effect.fail(new BadRequestError({ message: 'Connect Strava in Settings first' }));
      }
      const queued = yield* inTransaction(this.databaseRepository, (transaction) =>
        Effect.gen(this, function* () {
          const row = yield* this.connections.queueExport(activityId, userId, transaction);
          if (row) {
            yield* this.jobRepository.queue(
              { name: JobName.StravaExport, data: { activityId, userId } },
              { transaction },
            );
          }
          return row;
        }),
      );
      if (!queued) {
        return yield* Effect.fail(new ConflictError({ message: 'This activity is already on its way to Strava' }));
      }
      return exportView(queued, true);
    });
  }

  handleExport({ activityId, userId }: JobOf<JobName.StravaExport>): Effect.Effect<JobStatus, AppError> {
    const work = Effect.gen(this, function* () {
      const row = yield* this.connections.getExport(activityId, userId);
      if (!row || row.status === 'done') {
        return JobStatus.Skipped;
      }
      const connection = yield* this.connections.get(userId);
      const method = exportMethod(connection);
      if (!connection || method === null) {
        yield* this.fail(activityId, null, 'Strava is no longer connected. Connect it in Settings and try again.');
        return JobStatus.Failed;
      }
      yield* this.connections.updateExport(activityId, { status: 'uploading', method, error: null });
      const result = yield* this.send(userId, activityId, connection, method).pipe(
        Effect.map((value) => ({ ok: true as const, value })),
        Effect.catchAll((error) =>
          Effect.succeed({
            ok: false as const,
            message: error instanceof StravaError ? error.message : asErrorMessage(error),
          }),
        ),
      );
      if (!result.ok) {
        this.logger.warn(`Strava export of activity ${activityId} failed: ${result.message}`);
        yield* this.fail(activityId, method, result.message);
        return JobStatus.Failed;
      }
      yield* this.connections.updateExport(activityId, {
        status: 'done',
        method,
        strava_activity_id: result.value.activityId,
        error: result.value.warning ?? null,
      });
      this.logger.log(`Exported activity ${activityId} to Strava activity ${result.value.activityId}`);
      return JobStatus.Success;
    });
    // A failure the export does not expect still has to end the export, or the activity would show it running.
    return work.pipe(
      Effect.catchAll((error) =>
        this.fail(activityId, null, 'Something went wrong while sending the activity. Try again.').pipe(
          Effect.zipRight(Effect.fail(error)),
        ),
      ),
    );
  }

  private fail(activityId: string, method: StravaExportMethod | null, message: string) {
    return this.connections.updateExport(activityId, {
      status: 'failed',
      ...(method && { method }),
      error: message.slice(0, 1000),
    });
  }

  private ownActivity(userId: string, activityId: string) {
    return Effect.gen(this, function* () {
      const activity = yield* this.activityRepository.getById(activityId, userId);
      if (!activity) {
        return yield* Effect.fail(new NotFoundError({ message: 'Activity not found' }));
      }
      return activity;
    });
  }

  private send(
    userId: string,
    activityId: string,
    connection: StravaConnection,
    method: StravaExportMethod,
  ): Effect.Effect<StravaUploadResult, unknown> {
    return Effect.gen(this, function* () {
      const activity = yield* this.ownActivity(userId, activityId);
      const details: StravaDetails = {
        name: activity.name?.trim() || null,
        description: activity.description?.trim() || null,
        sportType: STRAVA_SPORT_TYPE[activity.sport],
      };
      const file = yield* this.activityFile(activity);

      if (method === 'session') {
        const cookie = connection.session_cookie!;
        return yield* Effect.tryPromise({
          try: () =>
            this.strava.sessionUpload(cookie, file ?? this.tcx(activity, []), details, (fresh) =>
              Effect.runPromise(this.connections.replaceCookie(userId, cookie, fresh)),
            ),
          catch: (error) => error,
        });
      }

      const accessToken = yield* this.accessToken(userId, connection);
      if (file) {
        return yield* Effect.tryPromise({
          try: () => this.strava.apiUpload(accessToken, file, details),
          catch: (error) => error,
        });
      }
      // Nothing was recorded, so Strava gets the activity as a manual entry, as it would from its own form.
      return yield* Effect.tryPromise({
        try: () =>
          this.strava.apiCreate(accessToken, {
            ...details,
            name: details.name ?? activity.sport.replaceAll('_', ' ').replace(/^./, (first) => first.toUpperCase()),
            startDateLocal: localStart(new Date(activity.started_at), activity.timezone_offset_minutes),
            elapsedTime: activity.metrics?.elapsed_time ?? 1,
            distance: activity.metrics?.distance ?? null,
          }),
        catch: (error) => error,
      });
    });
  }

  /**
  The file to send: the one the activity came from, or a TCX built from its streams. Nothing for an activity with
  neither, which the API takes as a manual entry instead.
  */
  private activityFile(activity: ActivityRow): Effect.Effect<StravaFile | null, AppError> {
    return Effect.gen(this, function* () {
      const upload = yield* this.uploadRepository.getById(activity.upload_id);
      const path = upload?.storage_path ?? '';
      const extension = path.slice(path.lastIndexOf('.')).toLowerCase();
      if (path && extension in FILE_FORMATS) {
        const bytes = yield* this.storageRepository.readLimited(path, UPLOAD_LIMITS.activityFileBytes);
        return { bytes: new Uint8Array(bytes), format: FILE_FORMATS[extension as keyof typeof FILE_FORMATS] };
      }
      const streams = yield* this.activityRepository.getStreams(activity.id);
      return streams.length > 0 ? this.tcx(activity, streams) : null;
    });
  }

  private tcx(activity: ActivityRow, streams: { type: StreamType; data: ReadonlyArray<number | null> }[]): StravaFile {
    const text = buildTcx({
      sport: activity.sport,
      startedAt: new Date(activity.started_at),
      elapsedTime: activity.metrics?.elapsed_time ?? null,
      distance: activity.metrics?.distance ?? null,
      calories: activity.metrics?.calories ?? null,
      streams,
    });
    return { bytes: new TextEncoder().encode(text), format: 'tcx' };
  }

  /**
  A current access token, refreshed and saved when the stored one is about to expire.
  */
  private accessToken(userId: string, connection: StravaConnection): Effect.Effect<string, unknown> {
    return Effect.gen(this, function* () {
      const expiresAt = connection.token_expires_at ? new Date(connection.token_expires_at).getTime() : 0;
      if (expiresAt - TOKEN_MARGIN_MS > Date.now()) {
        return connection.access_token!;
      }
      const tokens = yield* Effect.tryPromise({
        try: () => this.strava.refresh(connection.client_id!, connection.client_secret!, connection.refresh_token!),
        catch: (error) => error,
      });
      yield* this.connections.replaceTokens(userId, connection.refresh_token!, {
        access_token: tokens.accessToken,
        refresh_token: tokens.refreshToken,
        token_expires_at: tokens.expiresAt,
      });
      return tokens.accessToken;
    });
  }
}
