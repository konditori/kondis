import { StravaError, StravaRepository } from 'src/repositories/strava.repository';
import { describe, expect, it } from 'vitest';

type Call = { method: string; url: string; headers: Headers; body: RequestInit['body'] };
type Route = (call: Call) => Response | undefined;

const json = (body: unknown, status = 200) => Response.json(body, { status });
const html = (body: string, headers: Record<string, string> = {}) =>
  new Response(body, { status: 200, headers: { 'Content-Type': 'text/html', ...headers } });
const noWait = () => Promise.resolve();
const redirect = (location: string) => new Response(null, { status: 302, headers: { Location: location } });

/**
A Strava stand-in: each request goes to the first route that answers it.
*/
const fakeStrava = (...routes: Route[]) => {
  const calls: Call[] = [];
  const fetchImpl = (input: string, init: RequestInit = {}) => {
    const call = {
      method: init.method ?? 'GET',
      url: input,
      headers: new Headers(init.headers),
      body: init.body,
    };
    calls.push(call);
    for (const route of routes) {
      const response = route(call);
      if (response) {
        return Promise.resolve(response);
      }
    }
    return Promise.reject(new Error(`Unexpected request ${call.method} ${call.url}`));
  };
  return { calls, repository: new StravaRepository(fetchImpl, noWait) };
};

const on =
  (method: string, path: string | RegExp, answer: (call: Call) => Response): Route =>
  (call) => {
    const url = new URL(call.url);
    const target = url.pathname + url.search;
    const matches = typeof path === 'string' ? url.pathname === path : path.test(target);
    return call.method === method && matches ? answer(call) : undefined;
  };

const file = { bytes: new TextEncoder().encode('<gpx/>'), format: 'gpx' as const };
const details = { name: 'Lunch run', description: 'Easy', sportType: 'TrailRun' };

const selectPage = () =>
  html('<meta name="csrf-token" content="tok&amp;en">', {
    'Set-Cookie': '_strava4_session=fresh; path=/; HttpOnly',
  });
const editPage = `
  <form class="edit_activity" action="/activities/31" method="post">
    <input type="hidden" name="authenticity_token" value="edit-token">
    <input type="text" name="activity[name]" value="Afternoon Run">
    <select name="activity[sport_type]"><option value="Run" selected>Run</option></select>
    <textarea name="activity[description]"></textarea>
  </form>`;

describe(StravaRepository.name, () => {
  describe('the API', () => {
    it('uploads, waits for Strava, then sets the name and sport', async () => {
      let polls = 0;
      const { calls, repository } = fakeStrava(
        on('POST', '/api/v3/uploads', () => json({ id: 7, activity_id: null, error: null }, 201)),
        on('GET', '/api/v3/uploads/7', () =>
          json(++polls < 2 ? { id: 7, activity_id: null } : { id: 7, activity_id: 4242 }),
        ),
        on('PUT', '/api/v3/activities/4242', () => json({ id: 4242 })),
      );

      await expect(repository.apiUpload('token', file, details)).resolves.toEqual({
        activityId: '4242',
        duplicate: false,
      });

      const upload = calls[0].body as FormData;
      expect(calls[0].headers.get('Authorization')).toBe('Bearer token');
      expect(upload.get('data_type')).toBe('gpx');
      expect(upload.get('name')).toBe('Lunch run');
      expect(JSON.parse(calls.at(-1)!.body as string)).toEqual({
        sport_type: 'TrailRun',
        name: 'Lunch run',
        description: 'Easy',
      });
    });

    it('points at the activity Strava already has instead of failing', async () => {
      const { repository } = fakeStrava(
        on('POST', '/api/v3/uploads', () =>
          json({ id: 7, error: "activity.gpx duplicate of <a href='/activities/99' target='_blank'>Run</a>" }, 201),
        ),
      );

      await expect(repository.apiUpload('token', file, details)).resolves.toEqual({
        activityId: '99',
        duplicate: true,
      });
    });

    it('keeps the activity when only renaming it fails', async () => {
      const { repository } = fakeStrava(
        on('POST', '/api/v3/uploads', () => json({ id: 7, activity_id: 5 }, 201)),
        on('PUT', '/api/v3/activities/5', () => json({ message: 'Bad Request' }, 400)),
      );

      const result = await repository.apiUpload('token', file, details);

      expect(result).toMatchObject({ activityId: '5', duplicate: false });
      expect(result.warning).toContain('Bad Request');
    });

    it('asks the user to connect again when Strava refuses the token', async () => {
      const { repository } = fakeStrava(
        on('POST', '/api/v3/uploads', () => json({ message: 'Authorization Error' }, 401)),
      );

      const error = await repository.apiUpload('token', file, details).catch((error_: unknown) => error_);

      expect(error).toBeInstanceOf(StravaError);
      expect(error).toMatchObject({ failure: 'authorization', retry: false });
    });

    it('makes a manual entry for an activity without a recording', async () => {
      const { calls, repository } = fakeStrava(on('POST', '/api/v3/activities', () => json({ id: 12 }, 201)));

      await repository.apiCreate('token', {
        name: 'Legs',
        description: null,
        sportType: 'WeightTraining',
        startDateLocal: '2026-05-01T08:30:00Z',
        elapsedTime: 3599.6,
        distance: null,
      });

      expect(Object.fromEntries(calls[0].body as URLSearchParams)).toEqual({
        name: 'Legs',
        sport_type: 'WeightTraining',
        start_date_local: '2026-05-01T08:30:00Z',
        elapsed_time: '3600',
      });
    });

    it('reads the athlete from a token exchange', async () => {
      const { repository } = fakeStrava(
        on('POST', '/oauth/token', () =>
          json({
            access_token: 'a',
            refresh_token: 'r',
            expires_at: 1_800_000_000,
            athlete: { firstname: 'Ada', lastname: 'L' },
          }),
        ),
      );

      await expect(repository.exchangeCode('1', 's', 'code')).resolves.toEqual({
        accessToken: 'a',
        refreshToken: 'r',
        expiresAt: new Date(1_800_000_000_000),
        athleteName: 'Ada L',
      });
    });
  });

  describe('the browser session', () => {
    it('uploads the way the upload page does, then fills in the edit form', async () => {
      const saved: string[] = [];
      const { calls, repository } = fakeStrava(
        on('GET', '/upload/select', selectPage),
        on('POST', '/upload/files', () => json([{ id: 555, workflow: 'uploading' }])),
        on('GET', /^\/upload\/progress\.json/, () => json([{ id: 555, workflow: 'success', activity: { id: 31 } }])),
        on('GET', '/activities/31/edit', () => html(editPage)),
        on('POST', '/activities/31', () => redirect('https://www.strava.com/activities/31')),
        on('GET', '/activities/31', () => html('<h1>Lunch run</h1>')),
      );

      await expect(
        repository.sessionUpload('old', file, details, (cookie) => {
          saved.push(cookie);
          return Promise.resolve();
        }),
      ).resolves.toEqual({ activityId: '31', duplicate: false });

      expect(calls[0].headers.get('Cookie')).toBe('_strava4_session=old');
      expect(calls[1].headers.get('Cookie')).toBe('_strava4_session=fresh');
      const upload = calls[1].body as FormData;
      expect(upload.get('authenticity_token')).toBe('tok&en');
      expect(upload.get('files[]')).toBeInstanceOf(Blob);
      const edit = Object.fromEntries(
        calls.find((call) => call.method === 'POST' && call.url.endsWith('/31'))!.body as URLSearchParams,
      );
      expect(edit).toMatchObject({
        _method: 'patch',
        authenticity_token: 'edit-token',
        'activity[name]': 'Lunch run',
        'activity[sport_type]': 'TrailRun',
        'activity[description]': 'Easy',
      });
      expect(saved).toEqual(['fresh']);
    });

    it('reports a signed-out session', async () => {
      const { repository } = fakeStrava(
        on('GET', '/upload/select', () => redirect('/login')),
        on('GET', '/login', () => html('<form>Log in</form>')),
      );

      await expect(repository.checkSession('old')).resolves.toEqual({ valid: false, cookie: 'old' });
      await expect(repository.sessionUpload('old', file, details, noWait)).rejects.toMatchObject({
        failure: 'session',
      });
    });

    it('passes on why Strava could not read the file', async () => {
      const { repository } = fakeStrava(
        on('GET', '/upload/select', selectPage),
        on('POST', '/upload/files', () => json([{ id: 555, workflow: 'uploading' }])),
        on('GET', /^\/upload\/progress\.json/, () =>
          json([{ id: 555, workflow: 'error', error: '<b>The file is empty.</b>' }]),
        ),
      );

      await expect(repository.sessionUpload('old', file, details, noWait)).rejects.toThrow(
        'Strava could not read the file: The file is empty.',
      );
    });
  });
});
