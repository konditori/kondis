# Self-host Kondis on workerd

The workerd deployment runs the web app, API, job consumers, scheduled maintenance, and realtime WebSockets. The API connects directly to PostgreSQL. Uploaded files, queue messages, and Durable Object state persist in the Compose `state` volume. A private Node.js helper runs Sharp for image metadata and transforms. It needs no database credentials or media volume.

## Start the deployment

1. Provision PostgreSQL with PostGIS and VectorChord and apply the [Kondis migrations](../postgres/README.md). Use a separate runtime login for the application. The database host in the runtime URL must be reachable from the workerd container.
2. Copy `.env.example` to `.env` in this directory and set `KONDIS_DATABASE_URL`. URL-encode special characters in the database credentials. For an empty database, generate a setup token with `openssl rand -hex 32` and put it in `KONDIS_SETUP_TOKEN`.
3. Run this from `deployment/workerd`.

   ```sh
   docker compose up --build -d
   ```

Open `http://127.0.0.1:8787`. The Android app uses that same deployment's public URL. For remote access, put an HTTPS reverse proxy in front of the loopback port and forward WebSocket upgrades. Preserve the original Host and have the proxy overwrite `X-Forwarded-Proto` and `X-Forwarded-For` and strip incoming `CF-Connecting-IP`. Set `KONDIS_TRUST_PROXY_HEADERS=true` when only the trusted proxy can reach the listener. Set `KONDIS_MCP_PUBLIC_URL` to the public endpoint ending in `/mcp` if using MCP OAuth.

Use `docker compose logs -f` for the worker and image helper. Restart workerd after a database hostname changes address so it refreshes the outbound allowlist.

### Use the repository PostgreSQL stack

If the database runs in the separate `deployment/postgres` Compose project on the same host, attach workerd to its network. Save this as `compose.database.yml` alongside `compose.yml`.

```yaml
services:
  workerd:
    networks:
      default:
      images:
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

The deployment uses workerd's experimental static assets, local object storage, queues, and cron. Run one workerd instance per state volume. The standalone runtime, web bundles, and image helper are pinned and built together by the Dockerfile.

## Run from a checkout

With the repo's Node.js and pnpm versions installed, build the SDK and server, then build the Worker bundles.

```sh
pnpm install --frozen-lockfile
pnpm --filter @kondis/sdk build
pnpm --filter kondis-server build
node deployment/workerd/build.mjs
```

Start the private image helper in one terminal with `node server/dist/bin/image-processor.js`. Export `KONDIS_DATABASE_URL` and, for an empty database, `KONDIS_SETUP_TOKEN` in the other terminal, then run `node deployment/workerd/serve.mjs`. The default state directory is `deployment/workerd/data`. Use `KONDIS_WORKERD_DATA_DIR` to select another directory.
