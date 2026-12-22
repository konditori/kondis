// Imports a synthetic Strava export into a running Kondis and measures the job queue while it does.
//
//   node deployment/workerd/bench/run.mjs --url http://127.0.0.1:8797 \
//     --db postgres://kondis:secret@127.0.0.1:5497/kondis --activities 300
//
// With --strength strengthlog or --strength kondis it imports a strength training history of --workouts workouts
// instead, as a StrengthLog CSV or as the strength part of a Kondis takeout.
//
// It signs in as the first administrator (creating it with --setup-token on an empty database), uploads the
// archive the way the web app does, and waits until the import is finished and every queue is empty. The
// figures come from the background_job table, PostgreSQL's own counters and the containers' cgroups.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import { makeKondisStrengthTakeout, makeStrengthLog } from './strength.mjs';
import { makeTakeout } from './takeout.mjs';

const require = createRequire(new URL('../../../server/package.json', import.meta.url));
const { Client } = require('pg');

const { values: options } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://127.0.0.1:8797' },
    db: { type: 'string' },
    activities: { type: 'string', default: '300' },
    // Imports strength training instead: 'strengthlog' (a CSV) or 'kondis' (a takeout's strength files).
    strength: { type: 'string' },
    workouts: { type: 'string', default: '450' },
    seed: { type: 'string', default: '1' },
    'photo-every': { type: 'string', default: '25' },
    'setup-token': {
      type: 'string',
      default: 'bench-setup-token-0000000000000000000000',
    },
    email: { type: 'string', default: 'bench@example.com' },
    password: { type: 'string', default: 'bench-password-123' },
    containers: { type: 'string', default: '' },
    label: { type: 'string', default: 'run' },
    out: { type: 'string' },
    cache: { type: 'string' },
    timeout: { type: 'string', default: '7200' },
    // Lists the statements PostgreSQL spent the most time in. The server must load pg_stat_statements.
    statements: { type: 'boolean', default: false },
    // Keeps a realtime connection open as the importing user, the way the app does while it shows the import.
    listen: { type: 'boolean', default: false },
  },
});
if (options.strength && !['strengthlog', 'kondis'].includes(options.strength)) {
  throw new Error('--strength is strengthlog or kondis');
}
if (!options.db) {
  throw new Error('--db is required: the PostgreSQL URL of the instance under test');
}

const api = `${options.url.replace(/\/$/, '')}/api/v1`;
const elapsed = (from) => (performance.now() - from) / 1000;

async function call(path, { token, expect = [200, 201, 204], ...init } = {}) {
  const response = await fetch(`${api}${path}`, {
    ...init,
    headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...init.headers,
    },
  });
  if (!expect.includes(response.status)) {
    throw new Error(`${init.method ?? 'GET'} ${path}: HTTP ${response.status} ${await response.text()}`);
  }
  return response.status === 204 ? undefined : response.json();
}

const json = (body) => ({
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

async function signIn() {
  const credentials = { email: options.email, password: options.password };
  const status = await call('/auth/setup');
  if (status.setupRequired) {
    const ticket = await call('/auth/setup/verify', {
      method: 'POST',
      ...json({ setupToken: options['setup-token'] }),
    });
    const session = await call('/auth/setup', {
      method: 'POST',
      ...json({
        ...credentials,
        firstName: 'Bench',
        lastName: 'Runner',
        setupTicket: ticket.token,
      }),
    });
    return session.accessToken;
  }
  return (await call('/auth/login', { method: 'POST', ...json(credentials) })).accessToken;
}

async function archive() {
  const parameters = {
    activities: Number(options.activities),
    seed: Number(options.seed),
    photoEvery: Number(options['photo-every']),
  };
  const cached =
    options.cache &&
    resolve(options.cache, `takeout-${parameters.activities}-${parameters.seed}-${parameters.photoEvery}`);
  if (cached && existsSync(`${cached}.zip`)) {
    return {
      archive: await readFile(`${cached}.zip`),
      summary: JSON.parse(await readFile(`${cached}.json`, 'utf8')),
    };
  }
  const made = await makeTakeout(parameters);
  if (cached) {
    await mkdir(dirname(cached), { recursive: true });
    await writeFile(`${cached}.zip`, made.archive);
    await writeFile(`${cached}.json`, JSON.stringify(made.summary));
  }
  return made;
}

// Each container's cgroup directory, found once. None for a name that is not a Docker container on this host.
const cgroups = new Map();
function cgroupOf(name) {
  if (!cgroups.has(name)) {
    let directory;
    try {
      const id = execFileSync('docker', ['inspect', '-f', '{{.Id}}', name], { encoding: 'utf8' }).trim();
      directory = `/sys/fs/cgroup/system.slice/docker-${id}.scope`;
      readFileSync(`${directory}/cpu.stat`);
    } catch {
      // Not a Docker container on this host, or cgroup v1.
      directory = undefined;
    }
    cgroups.set(name, directory);
  }
  return cgroups.get(name);
}

const containers = () =>
  options.containers
    .split(',')
    .filter(Boolean)
    .filter((name) => cgroupOf(name));
const field = (text, key) => Number(new RegExp(`^${key} (\\d+)`, 'm').exec(text)?.[1] ?? 0);

// CPU time each container has used, from its cgroup. Empty when the cgroup cannot be read.
function cpuUsage() {
  const usage = {};
  for (const name of containers()) {
    const stat = readFileSync(`${cgroupOf(name)}/cpu.stat`, 'utf8');
    usage[name] = {
      cpuSeconds: field(stat, 'usage_usec') / 1e6,
      throttledSeconds: field(stat, 'throttled_usec') / 1e6,
    };
  }
  return usage;
}

// The most memory each container's processes have held at once, of the times this looked. The page cache is left out.
const peakMemory = {};
function sampleMemory() {
  for (const name of containers()) {
    const bytes = field(readFileSync(`${cgroupOf(name)}/memory.stat`, 'utf8'), 'anon');
    peakMemory[name] = Math.max(peakMemory[name] ?? 0, bytes);
  }
}

async function counters(db) {
  const { rows } = await db.query(`
    SELECT
      (SELECT xact_commit FROM pg_stat_database WHERE datname = current_database())::float8 AS commits,
      (SELECT wal_bytes FROM pg_stat_wal)::float8 AS wal_bytes,
      (SELECT sum(fsyncs) FROM pg_stat_io WHERE object = 'wal')::float8 AS wal_syncs,
      (SELECT numbackends FROM pg_stat_database WHERE datname = current_database())::int AS backends
  `);
  return rows[0];
}

const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;

async function jobStatistics(db, since) {
  const { rows } = await db.query(
    `SELECT queue, name, state,
            extract(epoch FROM created_on) AS created,
            extract(epoch FROM started_on) AS started,
            extract(epoch FROM completed_on) AS completed
     FROM background_job WHERE created_on >= $1`,
    [since],
  );
  const byName = new Map();
  const byQueue = new Map();
  for (const row of rows) {
    const name = byName.get(row.name) ?? {
      queue: row.queue,
      count: 0,
      failed: 0,
      run: [],
      wait: [],
    };
    byName.set(row.name, name);
    name.count++;
    if (row.state !== 'completed') {
      name.failed++;
    }
    if (row.started !== null && row.completed !== null) {
      name.run.push((row.completed - row.started) * 1000);
      name.wait.push((row.started - row.created) * 1000);
      const queue = byQueue.get(row.queue) ?? [];
      byQueue.set(row.queue, queue);
      queue.push([Number(row.started), 1], [Number(row.completed), -1]);
    }
  }
  const jobs = [...byName]
    .map(([name, { queue, count, failed, run, wait }]) => {
      run.sort((a, b) => a - b);
      wait.sort((a, b) => a - b);
      const total = run.reduce((sum, value) => sum + value, 0);
      return {
        name,
        queue,
        count,
        notCompleted: failed,
        runSeconds: +(total / 1000).toFixed(1),
        meanMs: +(total / Math.max(run.length, 1)).toFixed(1),
        p50Ms: +percentile(run, 0.5).toFixed(1),
        p95Ms: +percentile(run, 0.95).toFixed(1),
        maxMs: +(run.at(-1) ?? 0).toFixed(1),
        meanWaitSeconds: +(wait.reduce((sum, value) => sum + value, 0) / Math.max(wait.length, 1) / 1000).toFixed(1),
      };
    })
    .sort((a, b) => b.runSeconds - a.runSeconds);
  // The most jobs of one queue that were running at the same moment.
  const concurrency = Object.fromEntries(
    [...byQueue].map(([queue, events]) => {
      events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      let running = 0;
      let peak = 0;
      for (const [, change] of events) {
        running += change;
        peak = Math.max(peak, running);
      }
      return [queue, peak];
    }),
  );
  return { jobs, concurrency, total: rows.length };
}

const db = new Client({ connectionString: options.db });
await db.connect();
const token = await signIn();
const strengthParameters = { workouts: Number(options.workouts), seed: Number(options.seed) };
let bytes;
let takeout;
let csv;
if (options.strength === 'strengthlog') {
  ({ csv, summary: takeout } = makeStrengthLog(strengthParameters));
  bytes = Buffer.from(csv);
  console.log(
    `StrengthLog CSV: ${(bytes.length / 1024).toFixed(0)} KiB, ${takeout.workouts} workouts, ${takeout.sets} sets`,
  );
} else if (options.strength === 'kondis') {
  ({ archive: bytes, summary: takeout } = await makeKondisStrengthTakeout(strengthParameters));
  console.log(
    `Kondis takeout: ${(bytes.length / 1024).toFixed(0)} KiB, ${takeout.workouts} workouts, ${takeout.sets} sets`,
  );
} else {
  ({ archive: bytes, summary: takeout } = await archive());
  console.log(
    `Takeout: ${(bytes.length / 1024 / 1024).toFixed(1)} MiB, ${takeout.runs} runs, ${takeout.rides} rides, ` +
      `${takeout.manual} manual, ${takeout.photos} photos, ${takeout.samples} samples`,
  );
}

if (options.statements) {
  await db.query('CREATE EXTENSION IF NOT EXISTS pg_stat_statements');
  await db.query('SELECT pg_stat_statements_reset()');
}
let events = 0;
let socket;
if (options.listen) {
  const ticket = await call('/auth/activity-events-ticket', {
    method: 'POST',
    token,
  });
  socket = new WebSocket(`${api.replace(/^http/, 'ws')}/events?ticket=${encodeURIComponent(ticket.token)}`);
  socket.addEventListener('message', () => {
    events += 1;
  });
  await new Promise((resolveOpen, reject) => {
    socket.addEventListener('open', resolveOpen, { once: true });
    socket.addEventListener('error', () => reject(new Error('The realtime connection failed')), { once: true });
  });
}
const since = (await db.query('SELECT now() AS now')).rows[0].now;
const before = { counters: await counters(db), cpu: cpuUsage() };
const started = performance.now();

// A StrengthLog CSV goes in one request. A takeout is uploaded in chunks, as the web app does.
const takeoutSource = options.strength === 'kondis' ? 'kondis' : 'strava';
const created =
  options.strength === 'strengthlog'
    ? await call('/strength/import/strengthlog', { method: 'POST', token, expect: [202], ...json({ csv }) })
    : await call(`/upload/${takeoutSource}/imports`, {
        method: 'POST',
        token,
        ...json({ name: 'bench-takeout.zip', size: bytes.length }),
      });
const statusPath =
  options.strength === 'strengthlog'
    ? `/strength/import/strengthlog/${created.importId}`
    : `/upload/${takeoutSource}/imports/${created.importId}`;
if (options.strength !== 'strengthlog') {
  const chunkSize = created.archive.chunkSize;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    await call(`/upload/${takeoutSource}/imports/${created.importId}/archive?offset=${offset}`, {
      method: 'PUT',
      token,
      headers: { 'content-type': 'application/octet-stream' },
      body: bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)),
    });
  }
}
const uploadSeconds = elapsed(started);
console.log(`Uploaded in ${uploadSeconds.toFixed(1)} s`);

// Poll as the import page does, every two seconds, and watch the queues in the database.
let unpackedSeconds;
let importedSeconds;
let status;
const deadline = Number(options.timeout);
for (;;) {
  await sleep(2000);
  sampleMemory();
  status = await call(statusPath, { token });
  const { rows } = await db.query(
    `SELECT count(*)::int AS pending FROM background_job WHERE state IN ('created', 'retry', 'active')`,
  );
  const seconds = elapsed(started);
  if (
    unpackedSeconds === undefined &&
    status.uploaded !== undefined &&
    status.total !== null &&
    status.uploaded >= status.total
  ) {
    unpackedSeconds = seconds;
  }
  if (importedSeconds === undefined && ['completed', 'failed', 'cancelled'].includes(status.status)) {
    importedSeconds = seconds;
  }
  process.stdout.write(
    `\r${seconds.toFixed(0).padStart(5)} s  ${status.status.padEnd(10)} unpacked ${status.uploaded ?? '-'}/${status.total ?? '?'}` +
      `  imported ${status.processed}  failed ${status.failed ?? 0}  jobs pending ${rows[0].pending}     `,
  );
  if (importedSeconds !== undefined && rows[0].pending === 0) {
    break;
  }
  if (seconds > deadline) {
    console.log('\nGave up waiting');
    break;
  }
}
console.log();
socket?.close();

// The loop above looks every two seconds. The database knows when the import and the last job finished.
const { rows: finished } = await db.query(
  `SELECT (SELECT extract(epoch FROM updated_at - $1::timestamptz) FROM ${
    options.strength === 'strengthlog' ? 'strength_import' : 'takeout_import'
  } WHERE id = $2)::float8 AS imported,
          (SELECT extract(epoch FROM max(completed_on) - $1::timestamptz) FROM background_job
           WHERE created_on >= $1::timestamptz)::float8 AS drained`,
  [since, created.importId],
);
if (importedSeconds !== undefined && finished[0].imported !== null) {
  importedSeconds = finished[0].imported;
}
const totalSeconds = finished[0].drained ?? elapsed(started);

const after = { counters: await counters(db), cpu: cpuUsage() };
const statistics = await jobStatistics(db, since);
const { rows: library } = await db.query(`
  SELECT (SELECT count(*) FROM strength_workout)::int AS workouts,
         (SELECT count(*) FROM strength_set)::int AS sets,
         (SELECT count(*) FROM strength_record)::int AS records,
         (SELECT count(*) FROM activity)::int AS activities,
         (SELECT count(*) FROM activity_best_effort)::int AS best_efforts,
         (SELECT count(*) FROM activity_route_match)::int AS route_matches,
         (SELECT count(*) FROM activity WHERE best_efforts_computed_at IS NULL)::int AS without_best_efforts,
         (SELECT count(*) FROM activity WHERE route_matches_computed_at IS NULL)::int AS without_route_matches,
         (SELECT count(*) FROM activity_best_effort
          JOIN activity ON activity.id = activity_best_effort.activity_id
          WHERE NOT activity.exclude_from_rankings AND overall_rank = 2147483647)::int AS unranked
`);
const statements = options.statements
  ? (
      await db.query(`
        SELECT round(total_exec_time::numeric, 0)::float8 AS total_ms, calls::float8 AS calls,
               round(mean_exec_time::numeric, 2)::float8 AS mean_ms, rows::float8 AS rows,
               round((wal_bytes / 1024.0)::numeric, 0)::float8 AS wal_kb,
               regexp_replace(left(query, 150), '\\s+', ' ', 'g') AS query
        FROM pg_stat_statements
        WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
        ORDER BY total_exec_time DESC LIMIT 40
      `)
    ).rows
  : undefined;
await db.end();

const imported = options.strength ? takeout.workouts : takeout.runs + takeout.rides + takeout.manual;
const unit = options.strength ? 'workouts' : 'activities';
const cpu = Object.fromEntries(
  Object.keys(after.cpu).map((name) => [
    name,
    {
      cpuSeconds: +(after.cpu[name].cpuSeconds - (before.cpu[name]?.cpuSeconds ?? 0)).toFixed(1),
      throttledSeconds: +(after.cpu[name].throttledSeconds - (before.cpu[name]?.throttledSeconds ?? 0)).toFixed(1),
    },
  ]),
);
const memory = Object.fromEntries(
  Object.entries(peakMemory).map(([name, bytes]) => [name, { peakMegabytes: Math.round(bytes / 1024 / 1024) }]),
);
const result = {
  label: options.label,
  ...(options.strength && { strength: options.strength }),
  takeout: { ...takeout, megabytes: +(bytes.length / 1024 / 1024).toFixed(1) },
  status: {
    status: status.status,
    total: status.total,
    processed: status.processed,
    failed: status.failed ?? 0,
    ...(status.duplicates !== undefined && { duplicates: status.duplicates }),
  },
  seconds: {
    upload: +uploadSeconds.toFixed(1),
    unpacked: unpackedSeconds === undefined ? null : +unpackedSeconds.toFixed(1),
    imported: importedSeconds === undefined ? null : +importedSeconds.toFixed(1),
    drained: +totalSeconds.toFixed(1),
  },
  activitiesPerMinute: +((imported / totalSeconds) * 60).toFixed(1),
  jobs: statistics.total,
  jobsPerSecond: +(statistics.total / totalSeconds).toFixed(2),
  ...(options.listen && { realtimeEvents: events }),
  peakConcurrency: statistics.concurrency,
  database: {
    commits: after.counters.commits - before.counters.commits,
    commitsPerActivity: +((after.counters.commits - before.counters.commits) / imported).toFixed(1),
    walMegabytes: +((after.counters.wal_bytes - before.counters.wal_bytes) / 1024 / 1024).toFixed(1),
    walSyncs: after.counters.wal_syncs - before.counters.wal_syncs,
  },
  cpu,
  memory,
  library: library[0],
  byJob: statistics.jobs,
  ...(statements && { statements }),
};

console.log(`\n${options.label}: ${imported} ${unit}, ${statistics.total} jobs`);
console.log(
  `  unpacked ${result.seconds.unpacked} s, imported ${result.seconds.imported} s, queues empty ${result.seconds.drained} s` +
    `  (${result.activitiesPerMinute} ${unit}/min, ${result.jobsPerSecond} jobs/s)`,
);
console.log(
  `  database: ${result.database.commits} commits (${result.database.commitsPerActivity}/${unit.slice(0, -1)}), ` +
    `${result.database.walMegabytes} MiB WAL, ${result.database.walSyncs} WAL syncs`,
);
for (const [name, usage] of Object.entries(cpu)) {
  const held = memory[name] ? `, ${memory[name].peakMegabytes} MiB of memory at most` : '';
  console.log(`  cpu ${name}: ${usage.cpuSeconds} s used, ${usage.throttledSeconds} s throttled${held}`);
}
if (options.listen) {
  console.log(`  realtime events received: ${events}`);
}
console.log(`  peak concurrency: ${JSON.stringify(statistics.concurrency)}`);
console.log(`  library: ${JSON.stringify(library[0])}`);
console.table(
  statistics.jobs.map(({ queue: _queue, ...job }) => job),
  ['name', 'count', 'notCompleted', 'runSeconds', 'meanMs', 'p95Ms', 'maxMs', 'meanWaitSeconds'],
);
if (statements) {
  console.table(statements, ['total_ms', 'calls', 'mean_ms', 'rows', 'wal_kb', 'query']);
}
if (options.out) {
  await mkdir(dirname(resolve(options.out)), { recursive: true });
  await writeFile(options.out, JSON.stringify(result, null, 2));
}
