import { csrfToken, parseForm } from 'src/strava/html';

export const STRAVA_SITE = 'https://www.strava.com';
const API = `${STRAVA_SITE}/api/v3`;
const SESSION_COOKIE = '_strava4_session';
// Strava serves its web pages to browsers; a plain fetch user agent is turned away.
const BROWSER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const REQUEST_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 120_000;
const POLL_INTERVAL_MS = 2000;
const POLL_ATTEMPTS = 45;

/**
Why a request to Strava failed. `retry` is true when trying again later may work: Strava was unreachable, slow or
rate limited. The other failures need the user to do something first.
*/
export type StravaFailure = 'authorization' | 'session' | 'rejected' | 'unavailable';

export class StravaError extends Error {
  constructor(
    message: string,
    readonly failure: StravaFailure,
  ) {
    super(message);
    this.name = 'StravaError';
  }

  get retry(): boolean {
    return this.failure === 'unavailable';
  }
}

export type StravaTokens = {
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
};

export type StravaAuthorization = StravaTokens & { athleteName: string | null };

export type StravaFile = {
  bytes: Uint8Array;
  format: 'fit' | 'gpx' | 'tcx';
};

export type StravaDetails = {
  // Strava names an activity without one after the time of day and the sport, as it does its own.
  name: string | null;
  description: string | null;
  sportType: string;
};

export type StravaManualActivity = StravaDetails & {
  name: string;
  // Local wall-clock time, written as ISO 8601 without an offset as Strava wants it.
  startDateLocal: string;
  elapsedTime: number;
  distance: number | null;
};

/**
Where an export ended up on Strava. A duplicate is an activity that was already there. A warning says what went wrong
after Strava had made the activity, such as setting its name.
*/
export type StravaUploadResult = { activityId: string; duplicate: boolean; warning?: string };

const afterUpload = async (activityId: string, update: () => Promise<void>): Promise<StravaUploadResult> => {
  try {
    await update();
    return { activityId, duplicate: false };
  } catch (error) {
    return { activityId, duplicate: false, warning: error instanceof Error ? error.message : String(error) };
  }
};

export type StravaFetch = (input: string, init?: RequestInit) => Promise<Response>;

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

const idOf = (value: unknown): string | null =>
  typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value)) ? String(value) : null;

// "activity.fit duplicate of <a href='/activities/123'>Morning run</a>"
const duplicateOf = (error: string): string | null =>
  /duplicate of[\s\S]*?\/activities\/(\d+)/i.exec(error)?.[1] ?? null;

const plainText = (html: string): string =>
  html
    .replaceAll(/<[^>]*>/g, '')
    .replaceAll(/\s+/g, ' ')
    .trim();

const statusFailure = (status: number): StravaFailure =>
  status === 401 || status === 403 ? 'authorization' : status === 429 || status >= 500 ? 'unavailable' : 'rejected';

/**
A cookie jar for one domain that follows redirects by hand, so cookies set along the way are kept.
*/
class StravaSession {
  private readonly cookies = new Map<string, string>();

  constructor(
    private readonly fetchImpl: StravaFetch,
    cookie: string,
  ) {
    this.cookies.set(SESSION_COOKIE, cookie);
  }

  get cookie(): string {
    return this.cookies.get(SESSION_COOKIE) ?? '';
  }

  async request(
    url: string,
    init: { method?: string; headers?: Record<string, string>; body?: BodyInit; timeoutMs?: number } = {},
    redirects = 10,
  ): Promise<{ response: Response; url: URL }> {
    const target = new URL(url);
    const headers = new Headers({ 'User-Agent': BROWSER_AGENT, ...init.headers });
    if (target.hostname === 'strava.com' || target.hostname.endsWith('.strava.com')) {
      headers.set('Cookie', [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '));
    }
    let response: Response;
    try {
      response = await this.fetchImpl(target.href, {
        method: init.method ?? 'GET',
        headers,
        body: init.body,
        redirect: 'manual',
        signal: AbortSignal.timeout(init.timeoutMs ?? REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw new StravaError(
        `Could not reach Strava: ${error instanceof Error ? error.message : String(error)}`,
        'unavailable',
      );
    }
    for (const line of response.headers.getSetCookie()) {
      const pair = line.split(';', 1)[0];
      const split = pair.indexOf('=');
      if (split > 0) {
        this.cookies.set(pair.slice(0, split).trim(), pair.slice(split + 1).trim());
      }
    }
    const location = response.headers.get('Location');
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel();
      if (redirects <= 0) {
        throw new StravaError('Strava redirected too many times', 'unavailable');
      }
      const next = new URL(location, target).href;
      const keepBody = response.status === 307 || response.status === 308;
      return this.request(next, keepBody ? init : { headers: init.headers, timeoutMs: init.timeoutMs }, redirects - 1);
    }
    return { response, url: target };
  }

  /**
  A page that only a signed-in user sees; Strava sends anyone else to its login page.
  */
  async signedInPage(url: string): Promise<string> {
    const { response, url: final } = await this.request(url);
    const page = await response.text();
    if (response.status >= 500 || response.status === 429) {
      throw new StravaError(`Strava answered ${response.status}`, 'unavailable');
    }
    if (!response.ok || /^\/(login|session|register|onboarding)/.test(final.pathname)) {
      throw new StravaError('The Strava session has ended. Sign in to Strava and save a new cookie.', 'session');
    }
    return page;
  }
}

/**
Talks to Strava in two ways. With an API application of the user's own it uses Strava's documented API. Without one it
does what strava.com does in a signed-in browser, using the user's session cookie.
*/
export class StravaRepository {
  constructor(
    private readonly fetchImpl: StravaFetch = (input, init) => fetch(input, init),
    private readonly wait: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      }),
  ) {}

  authorizationUrl(clientId: string, redirectUri: string, state: string): string {
    return `${STRAVA_SITE}/oauth/authorize?${new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      approval_prompt: 'auto',
      scope: 'activity:write',
      state,
    })}`;
  }

  async exchangeCode(clientId: string, clientSecret: string, code: string): Promise<StravaAuthorization> {
    const body = await this.token({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      grant_type: 'authorization_code',
    });
    const athlete = record(body.athlete);
    const names = [athlete.firstname, athlete.lastname].filter(
      (part): part is string => typeof part === 'string' && part.trim() !== '',
    );
    return { ...this.tokens(body), athleteName: names.length > 0 ? names.join(' ') : null };
  }

  async refresh(clientId: string, clientSecret: string, refreshToken: string): Promise<StravaTokens> {
    return this.tokens(
      await this.token({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
    );
  }

  /**
  Upload a file through the API, wait for Strava to process it, then set the name, sport and description.
  */
  async apiUpload(accessToken: string, file: StravaFile, details: StravaDetails): Promise<StravaUploadResult> {
    const form = new FormData();
    form.set('data_type', file.format);
    if (details.name) {
      form.set('name', details.name);
    }
    if (details.description) {
      form.set('description', details.description);
    }
    form.set('file', new Blob([Uint8Array.from(file.bytes)]), `activity.${file.format}`);
    let upload = await this.api(accessToken, '/uploads', { method: 'POST', body: form }, UPLOAD_TIMEOUT_MS);

    for (let attempt = 0; ; attempt++) {
      const error = typeof upload.error === 'string' && upload.error ? upload.error : null;
      if (error) {
        const existing = duplicateOf(error);
        if (existing) {
          return { activityId: existing, duplicate: true };
        }
        throw new StravaError(`Strava could not read the file: ${plainText(error)}`, 'rejected');
      }
      const activityId = idOf(upload.activity_id);
      if (activityId) {
        return afterUpload(activityId, () => this.apiUpdate(accessToken, activityId, details));
      }
      const uploadId = idOf(upload.id ?? upload.id_str);
      if (!uploadId || attempt >= POLL_ATTEMPTS) {
        throw new StravaError('Strava is still processing the upload. Try again in a few minutes.', 'unavailable');
      }
      await this.wait(POLL_INTERVAL_MS);
      upload = await this.api(accessToken, `/uploads/${uploadId}`);
    }
  }

  /**
  An activity without a recording, made the way Strava's "manual entry" form makes one.
  */
  async apiCreate(accessToken: string, activity: StravaManualActivity): Promise<StravaUploadResult> {
    const form = new URLSearchParams({
      name: activity.name,
      sport_type: activity.sportType,
      start_date_local: activity.startDateLocal,
      elapsed_time: String(Math.max(1, Math.round(activity.elapsedTime))),
    });
    if (activity.description) {
      form.set('description', activity.description);
    }
    if (activity.distance) {
      form.set('distance', String(activity.distance));
    }
    const created = await this.api(accessToken, '/activities', { method: 'POST', body: form });
    const activityId = idOf(created.id);
    if (!activityId) {
      throw new StravaError('Strava did not say which activity it made', 'rejected');
    }
    return { activityId, duplicate: false };
  }

  /**
  Whether the cookie still opens the upload page. Strava may hand out a newer cookie on the way, which is returned.
  */
  async checkSession(cookie: string): Promise<{ valid: boolean; cookie: string }> {
    const session = new StravaSession(this.fetchImpl, cookie);
    try {
      const page = await session.signedInPage(`${STRAVA_SITE}/upload/select`);
      return { valid: csrfToken(page) !== undefined, cookie: session.cookie };
    } catch (error) {
      if (error instanceof StravaError && error.failure === 'session') {
        return { valid: false, cookie };
      }
      throw error;
    }
  }

  /**
  Upload a file the way strava.com's upload page does, then fill in the activity's edit form. `onCookie` hears about
  every newer cookie Strava hands out, even when the upload fails.
  */
  async sessionUpload(
    cookie: string,
    file: StravaFile,
    details: StravaDetails,
    onCookie: (cookie: string) => Promise<void>,
  ): Promise<StravaUploadResult> {
    const session = new StravaSession(this.fetchImpl, cookie);
    try {
      return await this.sendWithSession(session, file, details);
    } finally {
      if (session.cookie && session.cookie !== cookie) {
        await onCookie(session.cookie);
      }
    }
  }

  private async sendWithSession(
    session: StravaSession,
    file: StravaFile,
    details: StravaDetails,
  ): Promise<StravaUploadResult> {
    const token = csrfToken(await session.signedInPage(`${STRAVA_SITE}/upload/select`));
    if (!token) {
      throw new StravaError('The Strava upload page has changed and Kondis cannot read it', 'rejected');
    }
    const form = new FormData();
    form.set('_method', 'post');
    form.set('authenticity_token', token);
    form.set('files[]', new Blob([Uint8Array.from(file.bytes)]), `activity.${file.format}`);
    const { response } = await session.request(`${STRAVA_SITE}/upload/files`, {
      method: 'POST',
      body: form,
      headers: { Accept: 'application/json', 'X-CSRF-Token': token },
      timeoutMs: UPLOAD_TIMEOUT_MS,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new StravaError(`Strava refused the upload (${response.status})`, statusFailure(response.status));
    }
    const uploads = await this.json(response);
    const uploadId = idOf(record(Array.isArray(uploads) ? uploads[0] : uploads).id);
    if (!uploadId) {
      throw new StravaError('Strava did not accept the file', 'rejected');
    }

    for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
      const progress = await session.request(
        `${STRAVA_SITE}/upload/progress.json?${new URLSearchParams({ 'ids[]': uploadId })}`,
        {
          headers: { Accept: 'application/json' },
        },
      );
      const items = await this.json(progress.response);
      const item = record(Array.isArray(items) ? items[0] : items);
      const error = typeof item.error === 'string' ? item.error : '';
      const existing = duplicateOf(error);
      if (existing) {
        return { activityId: existing, duplicate: true };
      }
      if (item.workflow === 'error' || item.workflow === 'empty') {
        throw new StravaError(
          error ? `Strava could not read the file: ${plainText(error)}` : 'Strava could not read the file',
          'rejected',
        );
      }
      const activityId =
        idOf(record(item.activity).id) ?? (item.workflow === 'success' ? idOf(item.activity_id) : null);
      if (item.workflow === 'success' && activityId) {
        return afterUpload(activityId, () => this.sessionUpdate(session, activityId, details));
      }
      await this.wait(POLL_INTERVAL_MS);
    }
    throw new StravaError('Strava is still processing the upload. Try again in a few minutes.', 'unavailable');
  }

  private async sessionUpdate(session: StravaSession, activityId: string, details: StravaDetails): Promise<void> {
    const page = await session.signedInPage(`${STRAVA_SITE}/activities/${activityId}/edit`);
    const form = /<form\b[^>]*class="[^"]*edit_activity[^"]*"[\s\S]*?<\/form>/.exec(page)?.[0];
    if (!form) {
      throw new StravaError(
        'Strava has the activity, but its edit page has changed, so Kondis could not set the name and sport',
        'rejected',
      );
    }
    const data = parseForm(form);
    data._method ??= 'patch';
    const field = (...names: string[]) => names.find((name) => name in data) ?? names[0];
    if (details.name) {
      data[field('activity[name]', 'name')] = details.name;
    }
    data[field('activity[sport_type]', 'sport_type', 'activity[type]', 'type')] = details.sportType;
    if (details.description) {
      data[field('activity[description]', 'description')] = details.description;
    }
    const { response } = await session.request(`${STRAVA_SITE}/activities/${activityId}`, {
      method: 'POST',
      body: new URLSearchParams(data),
    });
    await response.body?.cancel();
    if (!response.ok) {
      throw new StravaError(
        `Strava has the activity, but setting its name and sport failed (${response.status})`,
        statusFailure(response.status),
      );
    }
  }

  private async apiUpdate(accessToken: string, activityId: string, details: StravaDetails): Promise<void> {
    const update: Record<string, string> = { sport_type: details.sportType };
    if (details.name) {
      update.name = details.name;
    }
    if (details.description) {
      update.description = details.description;
    }
    await this.api(accessToken, `/activities/${activityId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(update),
    });
  }

  private async api(
    accessToken: string,
    path: string,
    init: { method?: string; headers?: Record<string, string>; body?: BodyInit } = {},
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${API}${path}`, {
        ...init,
        headers: { ...init.headers, Accept: 'application/json', Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new StravaError(
        `Could not reach Strava: ${error instanceof Error ? error.message : String(error)}`,
        'unavailable',
      );
    }
    const body = record(await this.json(response, false));
    if (!response.ok) {
      const failure = statusFailure(response.status);
      // An upload Strava already has comes back as an error on the upload itself, not as a failed request.
      if (failure === 'rejected' && typeof body.error === 'string' && duplicateOf(body.error)) {
        return body;
      }
      const reason = typeof body.message === 'string' ? body.message : `status ${response.status}`;
      throw new StravaError(
        failure === 'authorization'
          ? `Strava refused the API application's access (${reason}). Connect it again.`
          : `Strava refused the request (${reason})`,
        failure,
      );
    }
    return body;
  }

  private async token(form: Record<string, string>): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${STRAVA_SITE}/oauth/token`, {
        method: 'POST',
        body: new URLSearchParams(form),
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw new StravaError(
        `Could not reach Strava: ${error instanceof Error ? error.message : String(error)}`,
        'unavailable',
      );
    }
    const body = record(await this.json(response, false));
    if (!response.ok) {
      const failure =
        response.status === 400 || response.status === 401 ? 'authorization' : statusFailure(response.status);
      throw new StravaError(
        failure === 'authorization'
          ? 'Strava did not accept the client ID, secret or approval. Check them and connect again.'
          : `Strava answered ${response.status}`,
        failure,
      );
    }
    return body;
  }

  private tokens(body: Record<string, unknown>): StravaTokens {
    const { access_token: accessToken, refresh_token: refreshToken, expires_at: expiresAt } = body;
    if (typeof accessToken !== 'string' || typeof refreshToken !== 'string' || typeof expiresAt !== 'number') {
      throw new StravaError('Strava sent an unexpected token response', 'rejected');
    }
    return { accessToken, refreshToken, expiresAt: new Date(expiresAt * 1000) };
  }

  private async json(response: Response, strict = true): Promise<unknown> {
    const text = await response.text();
    try {
      return JSON.parse(text);
    } catch {
      if (!strict) {
        return {};
      }
      if (response.status === 429 || response.status >= 500) {
        throw new StravaError(`Strava answered ${response.status}`, 'unavailable');
      }
      // A signed-out session gets an HTML page where JSON was expected.
      throw new StravaError('The Strava session has ended. Sign in to Strava and save a new cookie.', 'session');
    }
  }
}
