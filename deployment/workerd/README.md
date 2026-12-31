# Self-host Kondis on workerd

`docker/docker-compose.yml` runs this deployment together with PostgreSQL and its migrations, and is the simplest way to self-host Kondis. Use this directory's Compose file when you bring your own PostgreSQL server.

The workerd deployment runs the web app, API, job consumers, scheduled maintenance, and realtime WebSockets. The API reaches PostgreSQL through a PgBouncer container. Uploaded files, queue messages, and Durable Object state persist in the Compose `state` volume. A private Node.js helper runs Sharp for image metadata and transforms, and `heif-dec` to read HEIC photos. It needs no database credentials or media volume. A second helper, `kondis-video`, converts videos with ffmpeg. It also has no database credentials. It keeps the conversions it is working on in a scratch volume of its own, which it empties when it starts.

## Start the deployment

1. Provision PostgreSQL with PostGIS, pgvector and pg_trgm and apply the [Kondis migrations](../postgres/README.md). Use a separate runtime login for the application. The database host in the runtime URL must be reachable from the workerd container.
2. Copy `.env.example` to `.env` in this directory and set `KONDIS_DATABASE_URL`. URL-encode special characters in the database credentials. For an empty database, generate a setup token with `openssl rand -hex 32` and put it in `KONDIS_SETUP_TOKEN`.
3. Run this from `deployment/workerd`.

   ```sh
   docker compose up --build -d
   ```

Open `http://127.0.0.1:8787`. The Android app uses that same deployment's public URL. For remote access, put an HTTPS reverse proxy in front of the loopback port and forward WebSocket upgrades. Preserve the original Host and have the proxy overwrite `X-Forwarded-Proto` and `X-Forwarded-For`. A proxy that appends to `X-Forwarded-For` works too, since only the last entry is read. `CF-Connecting-IP` is ignored; [client addresses](https://docs.kondis.org/install/installation#client-addresses) explains what to do for a proxy behind Cloudflare. Set `KONDIS_TRUST_PROXY_HEADERS=true` when only the trusted proxy can reach the listener. An HTTPS proxy needs it: without it, forms fail with `Cross-site POST form submissions are forbidden`. The web app then passes the proxy's `X-Forwarded-For` client address to the API, so login, registration and setup are rate limited per browser. Without proxy trust, workerd has no client address, and those limits fall back to the per-account limit for login and a shared instance-wide limit for registration and setup. `serve.mjs` generates the secret the web app and API share for this (`KONDIS_WEB_PROXY_SECRET`) on every start, so it needs no configuration. Set `KONDIS_MCP_PUBLIC_URL` to the public endpoint ending in `/mcp` if using MCP OAuth.

Use `docker compose logs -f` for the worker, PgBouncer and the two helpers. Restart PgBouncer after the database hostname changes address, and restart workerd after the PgBouncer container does, so each refreshes its addresses.

## Processes and database connections

Each workerd process runs JavaScript on one thread. `KONDIS_WORKERD_PROCESSES=auto` starts one process for every two CPUs available to the container, as limited by its CPU quota, and no more than its memory limit holds at 384 MiB each. Set a number to choose the count yourself, or `1` to run everything in a single process while debugging. The first process owns the Durable Objects, queues, and cron. The others reach them through Unix sockets in a private temporary directory. Every process reads and writes stored files on the disk itself. Each process listens on its own socket bound to the same port, and the kernel spreads new connections across them.

With 1 GiB of memory or more for each process, a process may grow to 500 to 700 MiB before V8 clears out what it no longer needs. With less than that, `serve.mjs` starts workerd with two V8 options that make it clear out sooner, which costs about 15% more CPU time. What counts is the container's memory limit, or the computer's memory if that is smaller, divided by the number of processes. If you set a limit, 512 MB is the least worth setting, for one process. Very large activity files (tens of megabytes) and exports of large libraries need more, about 1 GB for one process.

A Worker cannot keep a database connection between requests, so every request opens one. PgBouncer accepts those connections and keeps up to `KONDIS_PGBOUNCER_POOL_SIZE` PostgreSQL connections open between requests. After a quiet spell it still keeps up to five of them, for a day at most, so the next visit finds them ready. Keep the pool size below the server's `max_connections`. PgBouncer connects with the `sslmode` and `sslrootcert` in `KONDIS_DATABASE_URL`. workerd connects to PgBouncer inside the Compose network without TLS. On startup, PgBouncer derives the role's SCRAM verifier from the password and the salt PostgreSQL announces, so workerd reuses one salted password instead of running PBKDF2 for every request. This requires the role's password to be stored as SCRAM-SHA-256, the PostgreSQL default. Restart PgBouncer after changing the password.

The repository PostgreSQL image preloads PostGIS so new connections don't load it on first use. Rebuild and restart an existing `deployment/postgres` stack to pick that up.

### Stopping and restarting

Told to stop with `SIGTERM`, as `docker stop` does, the server takes no new connections and finishes the requests it has, such as an upload, for as long as Docker allows (`stop_grace_period`, 30 seconds). Realtime connections never finish by themselves, so the server drops them first, and the apps connect again when it is back. `stop.mjs` asks for that over the first process's private Unix socket, which only this container's user can open. If it gets no answer within two seconds, the server stops without: it then waits for the realtime connections until Docker ends it. Background jobs do not hold up a stop: those still running when the last request is done are cut off and run again later. With one process, a small shell watches over workerd and passes the signal on. `SIGINT` ends the server at once.

### Compression

workerd compresses nothing by itself, so `gateway.mjs` does it for clients that send `Accept-Encoding`. The build stores a Brotli and a gzip copy of every script, stylesheet and translation catalog, and the gateway sends the one the client accepts. Pages and JSON of 1 KB or more are compressed for each `GET` request at the fastest level, because that work runs on the thread that serves all other requests. Images, videos, exports, byte ranges, WebSockets, event streams and pages that SvelteKit streams pass through unchanged.

A reverse proxy does not need to compress these responses again, as long as it passes `Accept-Encoding` on. To leave the compression to the proxy, have it remove that header.

### Background jobs

Imports, best efforts, route matches, thumbnails and the like run as background jobs, kept in PostgreSQL. A queue message carries no job. It wakes a queue, and the server then takes that queue's ready jobs from the database and runs several at once until none is left. A run works for three minutes and then hands the queue to a new one. A scheduled sweep wakes every queue that has work once a minute, so a lost message only delays a job, and a run that is cut off is replaced within half a minute of the next wake-up. A job that was running when its process died is retried within about three minutes.

With more than one process, the queues that compute (parsing activity files, best efforts and route matches, rankings) run in the other processes, and the first process runs the queues that mostly move files, such as unpacking an export and making thumbnails. The first process serves queues and realtime connections to all the others on its one thread, so anything it computes holds every process up.

Jobs that work out data from an activity's file commit without waiting for the disk (`synchronous_commit = off` on their connections). A power cut can lose the last fraction of a second of those commits, never corrupt the database, and the jobs they belonged to run again. An import therefore does not depend on how fast the disk flushes, which matters on an SD card. The setting belongs to the connection, so a pooler of your own in front of the database must pool sessions, as the bundled PgBouncer does (`pool_mode = session`). With transaction pooling it would reach the commits of other connections too.

Jobs and people's requests share the `KONDIS_PGBOUNCER_POOL_SIZE` connections, so each queue may only hold a few of them, however many processes there are (`QUEUE_CONNECTIONS` in `server/src/cloudflare/queue-runs.ts`). An import with photos holds at most 15, and all seven queues at their busiest 19. Parsing reads up to four files at once in each of up to six processes, on six connections altogether: a job only needs one while it reads or writes the database. With a pool smaller than 20, a large import can make people wait for a connection. `bench/` holds a benchmark that imports a synthetic export and reports what the queues did.

### Videos

workerd sends each new video to `kondis-video`, which turns it into an MP4 that plays everywhere, plus a poster picture. Picture and sound are judged apart. An H.264 picture at 1080p or less is copied and keeps its quality, and so is AAC sound; whichever is not is converted. A converted picture becomes H.264 with its short side at 720 pixels at most. HDR video, which phones record by default, is tone mapped so it doesn't look washed out on ordinary screens. `KONDIS_VIDEO_CONCURRENCY` (default 1) sets how many videos it converts at once. The scratch volume needs room for about twice the largest video in progress.

A conversion can take longer than a job may run, so the server hands the video over and then asks every few seconds how it is going. If `kondis-video` restarts in the middle, the server sends the video again. `serve.mjs` finds the helper by its Compose service name. Set `KONDIS_VIDEO_PROCESSOR_ADDRESS` to a `host:port` to use one elsewhere, or to `off` to turn videos off. Without a helper the server reports that it takes no videos, and the apps only offer photos. Videos in a Strava export are then skipped.

### Use the repository PostgreSQL stack

If the database runs in the separate `deployment/postgres` Compose project on the same host, attach PgBouncer to its network. Save this as `compose.database.yml` alongside `compose.yml`.

```yaml
services:
  pgbouncer:
    networks:
      default:
      database:

networks:
  database:
    external: true
    name: kondis-postgres_default
```

Set `KONDIS_DATABASE_URL` to use `database:5432` and start with `docker compose -f compose.yml -f compose.database.yml up --build -d`. Apply the migrations from the host with `pnpm --filter kondis-server run migrate` using the migrator's `KONDIS_DB_HOSTNAME`, `KONDIS_DB_PORT`, `KONDIS_DB_DATABASE_NAME`, `KONDIS_DB_USERNAME`, and `KONDIS_DB_PASSWORD`. The app uses the runtime login in its own connection URL.

## Copy existing files

Keep the PostgreSQL data or restore its backup, then run pending migrations. Copy media before accepting writes on the new deployment. Stop the old writers and the new workerd service while copying. Pass the old storage directory, or an export of an R2 bucket that preserves object keys, as `/import`. It should contain the stored keys such as `activities/…`, `avatars/…`, and `images/…`.

```sh
docker compose run --rm --no-deps \
  --volume /absolute/path/to/old-media:/import:ro \
  workerd node import-media.mjs /import
```

The importer verifies files already present and stops if their contents differ. PostgreSQL and the workerd state volume both contain application data. Back them up together. Complete or drain any old app jobs before cutover, especially if the old deployment used pg-boss.

The deployment uses workerd's experimental static assets, local object storage, queues, and cron. Run one workerd container per state volume. The standalone runtime, web bundles, and image helper are pinned and built together by the Dockerfile.

## Run from a checkout

With the repo's Node.js and pnpm versions installed, build the SDK and server, then build the Worker bundles.

```sh
pnpm install --frozen-lockfile
pnpm --filter @kondis/sdk build
pnpm --filter kondis-server build
node deployment/workerd/build.mjs
```

Start the private image helper in one terminal with `node server/dist/bin/image-processor.js`. For videos, also start `node server/dist/bin/video-processor.js` with ffmpeg installed, and set `KONDIS_VIDEO_PROCESSOR_ADDRESS=127.0.0.1:2296` for `serve.mjs`. Export `KONDIS_DATABASE_URL` and, for an empty database, `KONDIS_SETUP_TOKEN` in the other terminal, then run `node deployment/workerd/serve.mjs`. The default state directory is `deployment/workerd/data`. Use `KONDIS_WORKERD_DATA_DIR` to select another directory. To connect through a PgBouncer, set `KONDIS_DATABASE_POOL_ADDRESS` to its `host:port`. workerd then connects there with the credentials and database from `KONDIS_DATABASE_URL`.
