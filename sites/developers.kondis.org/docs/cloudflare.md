---
title: Cloudflare deployment
---

# Deploying on Cloudflare

Kondis supports deploying most of the application to Cloudflare, although some features, such as image processing and takeouts, [do not work yet](#what-does-not-work) in this environment. Cloudflare does not run PostgreSQL itself. Run it elsewhere, connect it through Hyperdrive, and deploy the remaining Kondis services to Cloudflare. Kondis is tested on PostgreSQL 18, the newest version Hyperdrive supports, and needs the PostGIS, pgvector and pg_trgm extensions, so a managed PostgreSQL service that offers them works as well as a VPS. Cloudflare Containers could provide another option, but this approach is currently untested and may be expensive.

In this deployment mode, job queues are handled by Cloudflare Queues instead of pg-boss. R2 object storage replaces filesystem access, and the frontend and API run as Cloudflare Workers.

Kondis hashes passwords with bcrypt in every deployment, and password login cannot be turned off. bcrypt is slow on purpose, so a login uses much more CPU time than other requests and can exceed the CPU limit of a Worker on Cloudflare's free plan. You can put Cloudflare Access in front of Kondis as extra protection, but it does not replace the Kondis login.

The deployment is intended to work on Cloudflare's free tier, although you may encounter platform usage limits.

## Database server

You need to run PostgreSQL outside Cloudflare, either as a managed service with PostGIS, pgvector and pg_trgm or on a server of your own. On your own server, the easiest option is to clone the Kondis repository and use its Docker Compose configuration to initialize the database. This requires significantly more CPU and memory than the database needs after deployment, however. For a smaller VPS, initialize the database there and run migrations from another machine through a Cloudflare Tunnel.

Regardless of where PostgreSQL runs, apply the Kondis migrations with:

```sh
mise //server:migrate
```

This connects to PostgreSQL and creates or updates the Kondis schema. Run it again whenever the database schema changes. Migrations use a direct PostgreSQL connection; they do not use Hyperdrive.

## Hyperdrive

The Cloudflare deployment uses Hyperdrive for runtime database connections. The deployment script does not create Hyperdrive or the Cloudflare Access application, so configure both before deploying the Workers.

Your PostgreSQL server must be reachable from Cloudflare through a public TCP hostname, normally a Cloudflare Tunnel protected by a Cloudflare Access application. That application must allow the Hyperdrive service token to authenticate. Use separate service tokens for migrations and Hyperdrive, and do not use the migration role for application traffic.

The database server must support TLS. A self-signed certificate is acceptable if you upload the public certificate as Hyperdrive's CA certificate and configure Hyperdrive with `sslmode=verify-ca`. Keep the certificate stable after creating Hyperdrive. The PostgreSQL setup in `deployment/postgres/README.md` documents the expected runtime role, tunnel, and certificate arrangement.

Create a Hyperdrive configuration with these values:

- a unique configuration name;
- the public TCP hostname of the database tunnel;
- the Kondis database name;
- the `kondis_runtime` username and password;
- the Cloudflare Access client ID and secret for the Hyperdrive service token;
- the uploaded CA certificate;
- `sslmode=verify-ca`; and
- caching disabled.

The runtime role needs access to the Kondis schema, but must not be the role used to run migrations. Configure at least five origin connections for Hyperdrive; the deployment script uses five by default.

After creating Hyperdrive, copy its 32-character ID and export it as `KONDIS_HYPERDRIVE_ID` in the shell where you deploy:

```sh
export KONDIS_HYPERDRIVE_ID=0123456789abcdef0123456789abcdef
```

## Deploy the Workers

From the repository root, authenticate the Cloudflare CLI and deploy an environment with:

```sh
mise run deploy:cloudflare -- my-instance
```

The environment name becomes part of the generated Worker names. The command creates the required R2 buckets and Cloudflare Queues, deploys the queue executor when enabled, and then deploys the API and web Workers. Use `--dry-run` to generate and inspect the generated Cloudflare configuration without provisioning or deploying resources:

```sh
mise run deploy:cloudflare -- my-instance --dry-run
```

The deployment script uses the current Cloudflare CLI authentication. Run `pnpm --dir server exec cf login` first, or provide Cloudflare API credentials through the deployment environment. The web Worker has no hostname route unless you set `KONDIS_WEB_HOSTNAME`. To configure a custom domain for the web Worker, set it before running the command:

```sh
export KONDIS_WEB_HOSTNAME=app.example.com
mise run deploy:cloudflare -- my-instance
```

When `KONDIS_WEB_HOSTNAME` is set, the default route mode is `custom-domain`, which configures the hostname as a Cloudflare custom domain. To serve the hostname through a Worker route instead, set `KONDIS_WEB_ROUTE_MODE=route` and set `KONDIS_WEB_ZONE_NAME` to the Cloudflare zone it belongs to, such as `example.com`. A normal deployment does not need this.

Set a `KONDIS_WEB_PROXY_SECRET` secret of 32 to 512 characters, with the same value, on both the API Worker and the web Worker, for example from `openssl rand -hex 32`. The web Worker sends it to the API with each browser's address, so login, registration and setup are rate limited per browser. Without it, the API cannot tell web users apart: login keeps only its per-account limit, and registration and setup share one instance-wide limit.

The API Worker does not replace the direct PostgreSQL connection used by migrations. Keep running `mise //server:migrate` with the migration connection described above whenever the database schema changes.

## What does not work

Some background jobs need the cloud Node.js processor. It keeps files on its own disk and cannot reach the R2 bucket where the Worker stores them, so these features do not work on Cloudflare, with or without the processor:

- importing a Strava export or a Kondis takeout
- making a takeout or a server export
- processing photos, videos and profile pictures
- deleting stored files and cleaning up temporary ones. The files of a deleted activity or photo stay in R2 until you delete them there yourself.

Without the processor, these jobs wait in the database. With it, they fail or leave their result on the disk of the processor, where nobody can reach it. A file deletion fails with `The cloud Node processor cannot delete files in R2`. Leave `KONDIS_CLOUD_NODE_PROCESSOR_ENABLED` unset until the processor can use R2.

## Cloudflare Queues

Cloud API requests insert rows into `background_job` in the same transaction as the corresponding domain mutation. A dispatcher running once per minute publishes unpublished rows to Cloudflare Queues.

The Worker runs the jobs that store and parse uploaded activity files, create activities entered by hand, work out metrics, best efforts, rankings, matched routes and strength records, import from StrengthLog, send activities to Strava and clean up credentials. The remaining jobs belong to the cloud Node.js processor, which claims rows with `FOR UPDATE SKIP LOCKED`. `CLOUD_JOB_CONSUMER` in `server/src/jobs/job-semantics.ts` lists which side runs each job. Hyperdrive is used only for runtime queries; migrations continue to use the direct PostgreSQL connection.

For work on the processor itself: it is a separate long-running deployment. Set `KONDIS_CLOUD_NODE_PROCESSOR_ENABLED=true` for the Workers only after it is running, since that creates jobs that nothing else can complete. Build the server image or distribution, provide the same direct PostgreSQL environment used by the existing Node.js runtime, and start it with:

```sh
export KONDIS_CLOUD_NODE_PROCESSOR_ENABLED=true
mise exec -- pnpm --dir server run build
mise exec -- pnpm --dir server run start:cloud-node-processor
```

Keep the processor running before deploying a Worker configuration with `KONDIS_CLOUD_NODE_PROCESSOR_ENABLED=true`. The Worker then exposes the admin `POST /api/v1/jobs` enqueue operation and enables the Node-owned schedules. Queue commands remain unavailable on the Worker because Cloudflare Queue administration is managed by deployment configuration.

When the `REALTIME` Durable Object binding is present, the API Worker validates event tickets before forwarding `/events` WebSocket upgrades. The Durable Object owns the connections and receives best-effort event publications from API and Queue invocations. Its migration is generated with the Worker configuration; do not deploy event-ticket routes without the binding.

The processor sends its events to the Durable Object through the API Worker. Set these two variables for it, and store the same token as the `KONDIS_REALTIME_PUBLISH_TOKEN` secret of the API Worker, for example from `openssl rand -hex 32`:

```sh
export KONDIS_REALTIME_PUBLISH_URL=https://api.example.com/api/v1/_internal/realtime-publish
export KONDIS_REALTIME_PUBLISH_TOKEN=
```

Without both, the jobs still run, but an open page shows their result only after a reload.

Multipart uploads are buffered by the Worker and checked against the application limits before their bytes are staged in R2. Takeouts do not use multipart: clients send the archive as raw `application/octet-stream` chunks of at most 16 MiB (`PUT /api/v1/upload/strava/imports/{id}/archive?offset=N` for a Strava export, `PUT /api/v1/upload/kondis/imports/{id}/archive?offset=N` for a Kondis takeout), well under Cloudflare's request-size limits, and the chunks are stored in R2 under `takeouts/{id}/`. Raw bodies also keep the OWASP Core Ruleset from scoring archive bytes as form text. If a Cloudflare WAF rule still blocks a chunk, clients retry it a few times and then show the Cloudflare Ray ID. The `TakeoutArchiveExtract` job that unpacks a received archive belongs to the Node processor, which cannot read the chunks from R2, so a takeout import never finishes ([what does not work](#what-does-not-work)).

Queue delivery and lease recovery are intentionally at least once. Job handlers must remain idempotent because a handler can complete an external side effect and lose its lease before recording completion. Application failures are written back to the transactional outbox and retried by the dispatcher. Cloudflare Queue retries are reserved for transport and runtime failures so the two retry systems do not race each other.
