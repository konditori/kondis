import { promiseService } from 'src/effect';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { JobRepository } from 'src/contracts/job.repository';
import type { StorageRepository } from 'src/contracts/storage.repository';
import { ActivityType, JobName, JobStatus, StreamType } from 'src/enum';
import { ActivityRepository } from 'src/repositories/activity.repository';
import { DatabaseRepository } from 'src/repositories/database.repository';
import { NodeCryptoRepository } from 'src/repositories/node/node-crypto.repository';
import { StravaConnectionRepository } from 'src/repositories/strava-connection.repository';
import {
  StravaError,
  type StravaDetails,
  type StravaFile,
  type StravaRepository,
  type StravaUploadResult,
} from 'src/repositories/strava.repository';
import { UploadRepository } from 'src/repositories/upload.repository';
import { StravaService } from 'src/services/strava.service';
import type { KondisDatabase } from 'src/types';
import type { JobItem } from 'src/types/jobs';

import { createMediumFactory } from 'test/medium.factory';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';
import { newServiceDeps } from 'test/utils';

const startedAt = new Date('2026-05-01T06:30:00.000Z');
const tokens = { accessToken: 'access', refreshToken: 'refresh', expiresAt: new Date(Date.now() + 3_600_000) };

describe(StravaService.name, () => {
  let db: KondisDatabase;

  beforeAll(() => {
    db = createMediumTestDatabase();
  });
  beforeEach(() => resetMediumTestDatabase(db));
  afterAll(async () => {
    await db?.destroy();
  });

  const setup = () => {
    const queued: JobItem[] = [];
    const jobRepository = {
      queue: (item: JobItem) => {
        queued.push(item);
        return Promise.resolve();
      },
    } as unknown as JobRepository;
    const files = new Map<string, Buffer>();
    const storageRepository = {
      readLimited: (path: string) => {
        const contents = files.get(path);
        return contents ? Promise.resolve(contents) : Promise.reject(new Error(`No file at ${path}`));
      },
    } as unknown as StorageRepository;
    const strava = {
      authorizationUrl: vi.fn(
        (clientId: string, redirectUri: string, state: string) =>
          `https://www.strava.com/oauth/authorize?client_id=${clientId}&redirect_uri=${redirectUri}&state=${state}`,
      ),
      exchangeCode: vi.fn(() => Promise.resolve({ ...tokens, athleteName: 'Ada L' })),
      refresh: vi.fn(() => Promise.resolve({ ...tokens, accessToken: 'refreshed' })),
      apiUpload: vi.fn((_token: string, _file: StravaFile, _details: StravaDetails): Promise<StravaUploadResult> =>
        Promise.resolve({ activityId: '4242', duplicate: false }),
      ),
      apiCreate: vi.fn(() => Promise.resolve({ activityId: '777', duplicate: false })),
      checkSession: vi.fn((cookie: string) =>
        Promise.resolve({ valid: cookie !== 'stale', cookie: `${cookie}-rotated` }),
      ),
      sessionUpload: vi.fn(
        (
          _cookie: string,
          _file: StravaFile,
          _details: StravaDetails,
          _onCookie: (cookie: string) => Promise<void>,
        ): Promise<StravaUploadResult> => Promise.resolve({ activityId: '31', duplicate: false }),
      ),
    };
    const connections = new StravaConnectionRepository(db);
    const sut = promiseService(
      new StravaService(
        newServiceDeps({
          activityRepository: new ActivityRepository(db),
          cryptoRepository: new NodeCryptoRepository(),
          databaseRepository: new DatabaseRepository(db),
          jobRepository,
          storageRepository,
          uploadRepository: new UploadRepository(db),
        }),
        connections,
        strava as unknown as StravaRepository,
      ),
    );
    return { sut, strava, queued, files, connections, factory: createMediumFactory(db) };
  };

  // An activity with nothing on disk, as one made through the API or a strength workout.
  const withoutFile = async (activityId: string) => {
    const { upload_id } = await db
      .selectFrom('activity')
      .select('upload_id')
      .where('id', '=', activityId)
      .executeTakeFirstOrThrow();
    await db.updateTable('upload').set({ storage_path: '', byte_size: 0 }).where('id', '=', upload_id).execute();
  };

  const connectApi = async ({ sut }: ReturnType<typeof setup>, userId: string) => {
    await sut.saveApplication(userId, { clientId: '123', clientSecret: 'secret' });
    const { url } = await sut.authorize(userId, 'https://kondis.example/settings/strava');
    const state = new URL(url).searchParams.get('state')!;
    return sut.completeAuthorization(userId, { code: 'code', state, scope: 'read,activity:write' });
  };

  describe('connecting an API application', () => {
    it('stores the approval and uses the state only once', async () => {
      const context = setup();
      const user = await context.factory.newUser();
      await context.sut.saveApplication(user.id, { clientId: '123', clientSecret: 'secret' });
      const { url } = await context.sut.authorize(user.id, 'https://kondis.example/settings/strava');
      const state = new URL(url).searchParams.get('state')!;

      await expect(
        context.sut.completeAuthorization(user.id, { code: 'code', state, scope: 'read,activity:write' }),
      ).resolves.toEqual({
        method: 'api',
        api: { clientId: '123', connected: true, athleteName: 'Ada L' },
        session: { saved: false },
      });
      expect(context.strava.exchangeCode).toHaveBeenCalledWith('123', 'secret', 'code');
      await expect(
        context.sut.completeAuthorization(user.id, { code: 'code', state, scope: 'read,activity:write' }),
      ).rejects.toMatchObject({ _tag: 'BadRequestError' });
    });

    it('refuses an approval without upload permission', async () => {
      const context = setup();
      const user = await context.factory.newUser();
      await context.sut.saveApplication(user.id, { clientId: '123', clientSecret: 'secret' });
      const { url } = await context.sut.authorize(user.id, 'https://kondis.example/settings/strava');
      const state = new URL(url).searchParams.get('state')!;

      await expect(
        context.sut.completeAuthorization(user.id, { code: 'code', state, scope: 'read' }),
      ).rejects.toMatchObject({ message: expect.stringContaining('permission to upload') });
      expect(context.strava.exchangeCode).not.toHaveBeenCalled();
    });

    it("does not complete another user's approval", async () => {
      const context = setup();
      const owner = await context.factory.newUser();
      const other = await context.factory.newUser();
      await context.sut.saveApplication(owner.id, { clientId: '123', clientSecret: 'secret' });
      const { url } = await context.sut.authorize(owner.id, 'https://kondis.example/settings/strava');
      const state = new URL(url).searchParams.get('state')!;

      await expect(
        context.sut.completeAuthorization(other.id, { code: 'code', state, scope: 'activity:write' }),
      ).rejects.toMatchObject({ _tag: 'BadRequestError' });
    });

    it('forgets the approval when the application changes', async () => {
      const context = setup();
      const user = await context.factory.newUser();
      await connectApi(context, user.id);

      await expect(
        context.sut.saveApplication(user.id, { clientId: '456', clientSecret: 'other' }),
      ).resolves.toMatchObject({ method: null, api: { clientId: '456', connected: false } });
    });
  });

  describe('a session cookie', () => {
    it('is saved once Strava accepts it, as Strava last sent it', async () => {
      const context = setup();
      const user = await context.factory.newUser();

      await expect(context.sut.saveSession(user.id, '_strava4_session=abc')).resolves.toMatchObject({
        method: 'session',
        session: { saved: true },
      });
      expect(context.strava.checkSession).toHaveBeenCalledWith('abc');
      await expect(context.connections.get(user.id)).resolves.toMatchObject({ session_cookie: 'abc-rotated' });
    });

    it('is refused when Strava signs it out', async () => {
      const context = setup();
      const user = await context.factory.newUser();

      await expect(context.sut.saveSession(user.id, 'stale')).rejects.toMatchObject({ _tag: 'BadRequestError' });
      expect(await context.connections.get(user.id)).toBeUndefined();
    });

    it('leaves no row behind once everything is removed', async () => {
      const context = setup();
      const user = await context.factory.newUser();
      await context.sut.saveSession(user.id, 'abc');

      await expect(context.sut.removeSession(user.id)).resolves.toMatchObject({ method: null });
      expect(await context.connections.get(user.id)).toBeUndefined();
    });
  });

  describe('exporting', () => {
    it('needs a connection and an activity of your own', async () => {
      const context = setup();
      const owner = await context.factory.newUser();
      const other = await context.factory.newUser();
      const activityId = await context.factory.newActivity(owner.id, startedAt, 'Lunch run');

      await expect(context.sut.queueExport(owner.id, activityId)).rejects.toMatchObject({
        _tag: 'BadRequestError',
      });
      await connectApi(context, other.id);
      await expect(context.sut.queueExport(other.id, activityId)).rejects.toMatchObject({ _tag: 'NotFoundError' });
      expect(context.queued).toEqual([]);
    });

    it('queues one export at a time', async () => {
      const context = setup();
      const user = await context.factory.newUser();
      const activityId = await context.factory.newActivity(user.id, startedAt, 'Lunch run');
      await connectApi(context, user.id);

      await expect(context.sut.queueExport(user.id, activityId)).resolves.toMatchObject({
        available: true,
        export: { status: 'queued', url: null },
      });
      await expect(context.sut.queueExport(user.id, activityId)).rejects.toMatchObject({ _tag: 'ConflictError' });
      expect(context.queued).toEqual([{ name: JobName.StravaExport, data: { activityId, userId: user.id } }]);
    });

    it('sends the original file through the API', async () => {
      const context = setup();
      const user = await context.factory.newUser();
      const activityId = await context.factory.newActivity(
        user.id,
        startedAt,
        'Lunch run',
        [],
        {},
        ActivityType.TrailRun,
      );
      context.files.set('seed/Lunch run.fit', Buffer.from('fit bytes'));
      await connectApi(context, user.id);
      await context.sut.queueExport(user.id, activityId);

      await expect(context.sut.handleExport({ activityId, userId: user.id })).resolves.toBe(JobStatus.Success);

      expect(context.strava.apiUpload).toHaveBeenCalledWith(
        'access',
        { bytes: new Uint8Array(Buffer.from('fit bytes')), format: 'fit' },
        { name: 'Lunch run', description: null, sportType: 'TrailRun' },
      );
      await expect(context.sut.getExport(user.id, activityId)).resolves.toMatchObject({
        export: {
          status: 'done',
          method: 'api',
          stravaActivityId: '4242',
          url: 'https://www.strava.com/activities/4242',
          error: null,
        },
      });
      await expect(context.sut.handleExport({ activityId, userId: user.id })).resolves.toBe(JobStatus.Skipped);
    });

    it('builds a TCX file from the streams of an activity without one', async () => {
      const context = setup();
      const user = await context.factory.newUser();
      const activityId = await context.factory.newActivity(user.id, startedAt, 'Phone run', [
        { type: StreamType.Time, data: [0, 1] },
        { type: StreamType.Latitude, data: [59.33, 59.3301] },
        { type: StreamType.Longitude, data: [18.06, 18.0601] },
      ]);
      await withoutFile(activityId);
      await connectApi(context, user.id);
      await context.sut.queueExport(user.id, activityId);

      await context.sut.handleExport({ activityId, userId: user.id });

      const [, file] = context.strava.apiUpload.mock.calls[0] as unknown as [
        string,
        { bytes: Uint8Array; format: string },
      ];
      expect(file.format).toBe('tcx');
      expect(new TextDecoder().decode(file.bytes)).toContain('<LatitudeDegrees>59.3301</LatitudeDegrees>');
    });

    it('makes a manual entry for an activity with no recording at all', async () => {
      const context = setup();
      const user = await context.factory.newUser();
      const activityId = await context.factory.newActivity(
        user.id,
        startedAt,
        'Legs',
        [],
        { elapsed_time: 3600, distance: null },
        ActivityType.WeightTraining,
      );
      await withoutFile(activityId);
      await connectApi(context, user.id);
      await context.sut.queueExport(user.id, activityId);

      await expect(context.sut.handleExport({ activityId, userId: user.id })).resolves.toBe(JobStatus.Success);

      expect(context.strava.apiCreate).toHaveBeenCalledWith('access', {
        name: 'Legs',
        description: null,
        sportType: 'WeightTraining',
        startDateLocal: '2026-05-01T06:30:00Z',
        elapsedTime: 3600,
        distance: null,
      });
    });

    it('refreshes an expired token before sending', async () => {
      const context = setup();
      const user = await context.factory.newUser();
      const activityId = await context.factory.newActivity(user.id, startedAt, 'Lunch run');
      context.files.set('seed/Lunch run.fit', Buffer.from('fit bytes'));
      await connectApi(context, user.id);
      await context.connections.save(user.id, { token_expires_at: new Date(Date.now() - 1000) });
      await context.sut.queueExport(user.id, activityId);

      await context.sut.handleExport({ activityId, userId: user.id });

      expect(context.strava.refresh).toHaveBeenCalledWith('123', 'secret', 'refresh');
      expect(context.strava.apiUpload.mock.calls[0][0]).toBe('refreshed');
      await expect(context.connections.get(user.id)).resolves.toMatchObject({ access_token: 'refreshed' });
    });

    it('does not bring back a connection that is removed while its token is refreshed', async () => {
      const context = setup();
      const user = await context.factory.newUser();
      const activityId = await context.factory.newActivity(user.id, startedAt, 'Lunch run');
      context.files.set('seed/Lunch run.fit', Buffer.from('fit bytes'));
      await connectApi(context, user.id);
      await context.connections.save(user.id, { token_expires_at: new Date(Date.now() - 1000) });
      await context.sut.queueExport(user.id, activityId);
      context.strava.refresh.mockImplementationOnce(async () => {
        await context.sut.removeApplication(user.id);
        return { ...tokens, accessToken: 'refreshed' };
      });

      await context.sut.handleExport({ activityId, userId: user.id });

      await expect(context.connections.get(user.id)).resolves.toBeUndefined();
    });

    it('sends through the session cookie and keeps the cookie Strava hands back', async () => {
      const context = setup();
      const user = await context.factory.newUser();
      const activityId = await context.factory.newActivity(user.id, startedAt, 'Lunch run');
      context.files.set('seed/Lunch run.fit', Buffer.from('fit bytes'));
      await context.sut.saveSession(user.id, 'abc');
      context.strava.sessionUpload.mockImplementationOnce((_cookie, _file, _details, onCookie) =>
        onCookie('newest').then(() => ({ activityId: '31', duplicate: false })),
      );
      await context.sut.queueExport(user.id, activityId);

      await context.sut.handleExport({ activityId, userId: user.id });

      expect(context.strava.sessionUpload.mock.calls[0][0]).toBe('abc-rotated');
      await expect(context.connections.get(user.id)).resolves.toMatchObject({ session_cookie: 'newest' });
      await expect(context.sut.getExport(user.id, activityId)).resolves.toMatchObject({
        export: { status: 'done', method: 'session', stravaActivityId: '31' },
      });
    });

    it('records why Strava turned the activity down, and lets the user try again', async () => {
      const context = setup();
      const user = await context.factory.newUser();
      const activityId = await context.factory.newActivity(user.id, startedAt, 'Lunch run');
      context.files.set('seed/Lunch run.fit', Buffer.from('fit bytes'));
      await connectApi(context, user.id);
      context.strava.apiUpload.mockRejectedValueOnce(
        new StravaError('Strava could not read the file: The file is empty.', 'rejected'),
      );
      await context.sut.queueExport(user.id, activityId);

      await expect(context.sut.handleExport({ activityId, userId: user.id })).resolves.toBe(JobStatus.Failed);

      await expect(context.sut.getExport(user.id, activityId)).resolves.toMatchObject({
        export: { status: 'failed', error: 'Strava could not read the file: The file is empty.' },
      });
      await expect(context.sut.queueExport(user.id, activityId)).resolves.toMatchObject({
        export: { status: 'queued', error: null },
      });
    });
  });
});
