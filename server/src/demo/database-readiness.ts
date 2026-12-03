import pg from 'pg';

import {
  recordDemoDatabaseState,
  type DemoDatabaseSlot,
  type DemoDatabaseStateNamespaceBinding,
} from 'src/demo/database-state';

// Seeding sets this comment on the database as its last step. Recreating the
// database clears it, so the runtime role can tell a seeded database from one
// that is still being migrated or seeded without any application tables.
export const DEMO_DATABASE_SEEDED_COMMENT = 'kondis-demo-seeded';

// After this long, a database that is still not ready has probably failed to seed.
export const DEMO_DATABASE_STALLED_AFTER_MS = 15 * 60_000;
const READY_CACHE_MS = 30_000;
const RETRY_AFTER_SECONDS = 10;

export const probeDemoDatabase = async (connectionString: string): Promise<boolean> => {
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 5000, query_timeout: 5000 });
  try {
    await client.connect();
    const result = await client.query<{ comment: string | null }>(
      `SELECT shobj_description(oid, 'pg_database') AS comment FROM pg_database WHERE datname = current_database()`,
    );
    return result.rows[0]?.comment === DEMO_DATABASE_SEEDED_COMMENT;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => {});
  }
};

export type DemoDatabaseReadiness = { ready: true } | { ready: false; stalled: boolean; since: number };

type DemoDatabaseGateOptions = {
  slot: DemoDatabaseSlot;
  probe: () => Promise<boolean>;
  state: DemoDatabaseStateNamespaceBinding;
};

// Checks the database at most every 30 seconds per isolate while it is ready, and
// on every request while it is not, so a re-seed shows the waiting page instead of
// errors within half a minute.
export const createDemoDatabaseGate = ({ slot, probe, state }: DemoDatabaseGateOptions) => {
  let readyUntil = 0;
  let recordedReady = false;
  return async (): Promise<DemoDatabaseReadiness> => {
    if (Date.now() < readyUntil) {
      return { ready: true };
    }
    if (await probe()) {
      readyUntil = Date.now() + READY_CACHE_MS;
      if (!recordedReady) {
        // The state only times the waiting page, so failing to record is not fatal.
        recordedReady = await recordDemoDatabaseState(state, slot, 'ready')
          .then(() => true)
          .catch(() => false);
      }
      return { ready: true };
    }
    readyUntil = 0;
    recordedReady = false;
    const since = await recordDemoDatabaseState(state, slot, 'not-ready')
      .then((recorded) => recorded.since)
      .catch(() => Date.now());
    return { ready: false, stalled: Date.now() - since > DEMO_DATABASE_STALLED_AFTER_MS, since };
  };
};

const escapeHtml = (value: string) => value.replaceAll(/[&<>"']/g, (character) => `&#${character.codePointAt(0)};`);

export const demoDatabaseUnavailableResponse = (
  request: Request,
  readiness: Extract<DemoDatabaseReadiness, { ready: false }>,
): Response => {
  const minutes = Math.max(1, Math.round((Date.now() - readiness.since) / 60_000));
  const message = readiness.stalled
    ? `The demo database has been setting up for ${minutes} minutes and should be ready by now. Check the Demo Preview workflow run for this pull request.`
    : 'The demo database is being set up. This page refreshes automatically.';
  const headers = { 'Cache-Control': 'no-store', 'Retry-After': String(RETRY_AFTER_SECONDS) };
  const wantsHtml = request.method === 'GET' && (request.headers.get('accept') ?? '').includes('text/html');
  if (!wantsHtml) {
    return Response.json(
      { statusCode: 503, message, status: readiness.stalled ? 'stalled' : 'seeding', since: new Date(readiness.since) },
      { status: 503, headers },
    );
  }
  const title = readiness.stalled ? 'This should be ready by now' : 'Setting up the demo';
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
      `<meta http-equiv="refresh" content="${RETRY_AFTER_SECONDS}"><title>${escapeHtml(title)}</title>` +
      `<style>body{font-family:system-ui,sans-serif;max-width:36rem;margin:15vh auto;padding:0 1rem;line-height:1.5;color:#1f2933}` +
      `@media(prefers-color-scheme:dark){body{background:#111;color:#e5e7eb}}</style></head>` +
      `<body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></body></html>`,
    { status: 503, headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } },
  );
};
