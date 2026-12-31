# Import benchmark

Imports a synthetic Strava export into the self-hosted stack and measures the job queue while it does. Use it to compare two builds, or to see where an import spends its time.

`takeout.mjs` generates the export: runs and rides recorded at 1 Hz on a handful of repeated routes, as device `.fit.gz` files and phone `.gpx` files, plus a few manual entries and photos. The same seed gives the same archive. `run.mjs` signs in, uploads the archive the way the web app does, waits until the import is finished and every queue is empty, and reports what happened.

## Run it

Start the stack from the repository root with the benchmark's Compose file layered on top. It pins every container to a few CPUs, as a small computer has, and publishes the database for the benchmark's own queries.

```sh
cat > /tmp/bench.env <<'ENV'
KONDIS_VERSION=main
KONDIS_DB_PASSWORD=bench-owner
KONDIS_DB_RUNTIME_PASSWORD=bench-runtime
KONDIS_SETUP_TOKEN=bench-setup-token-0000000000000000000000
KONDIS_HTTP_PORT=8797
BENCH_CPUSET=0-3
ENV

docker compose -p kondis-bench --env-file /tmp/bench.env \
  -f docker/docker-compose.yml -f deployment/workerd/bench/compose.yml up -d

node deployment/workerd/bench/run.mjs \
  --url http://127.0.0.1:8797 \
  --db postgres://kondis:bench-owner@127.0.0.1:5497/kondis \
  --activities 300 \
  --containers kondis-bench-kondis-server-1,kondis-bench-database-1,kondis-bench-kondis-pgbouncer-1
```

Run each measurement on a fresh stack (`down -v`, then `up -d`): the cost of matching routes and ranking efforts depends on what the library already holds. Leave the pinned CPUs alone while it runs. Repeated runs of one build differ by about two seconds on a 26 second import, so repeat a run before reading a small difference into it.

To measure a build from your checkout without rebuilding the images, add `-f deployment/workerd/bench/local.yml` and point it at the build:

```sh
pnpm --filter kondis-server build && node deployment/workerd/build.mjs
export BENCH_WORKER_DIR=$PWD/deployment/workerd/dist BENCH_SERVE=$PWD/deployment/workerd/serve.mjs \
  BENCH_MEMORY=$PWD/deployment/workerd/memory.mjs BENCH_PGBOUNCER=$PWD/deployment/workerd/pgbouncer.mjs \
  BENCH_STOP=$PWD/deployment/workerd/stop.mjs \
  BENCH_SERVER_DIST=$PWD/server/dist
```

Copy those six paths somewhere else first if you want to keep editing while a run is going.

## Options

| Option | Meaning |
| --- | --- |
| `--activities` | How many activities the export holds. Default 300. |
| `--strength` | Import strength training instead: `strengthlog` sends a StrengthLog CSV, `kondis` a Kondis takeout that holds only strength training. |
| `--workouts` | How many workouts the strength history holds. Default 450, about three years at three a week; a StrengthLog CSV of that size is 0.8 MB, close to the 1 MB the import takes. |
| `--photo-every` | Every nth recorded activity gets a photo. Default 25, `0` for none. |
| `--seed` | Seed of the generated export. Default 1. |
| `--cache` | Folder to keep generated exports in between runs. |
| `--containers` | Containers to report CPU time and memory for, read from their cgroups. |
| `--listen` | Keep a realtime connection open as the importing user, as the app does while it shows an import. |
| `--statements` | List the statements PostgreSQL spent the most time in. The database must preload `pg_stat_statements`. |
| `--label`, `--out` | Name the run and write its figures as JSON. |

## What it reports

- When the last item was unpacked, when the import was complete and when every queue was empty. These come from the database's own timestamps.
- Commits, WAL volume and WAL flushes over the run, and CPU seconds per container.
- The most memory each container's processes held at once, looked at every two seconds. The page cache is not counted.
- For each kind of job: how many ran, how long they ran and how long they waited.
- The most jobs each queue ran at once.
- What the library holds afterwards: activities, best efforts, route matches, and how many activities are missing any of them. Two builds that import the same export must agree on these.

## Variations

- **A slow disk.** Add `-f deployment/workerd/bench/slow-disk.yml`. PostgreSQL then waits 20 ms before every WAL flush, which is what a synchronous commit costs on an SD card.
- **Fewer or more CPUs.** Set `BENCH_CPUSET`, for example `0-1`. `KONDIS_WORKERD_PROCESSES` chooses the number of workerd processes as usual.
- **Someone watching.** `--listen` shows what the realtime events of an import cost when the user has the app open.
- **Strength training.** `--strength strengthlog` or `--strength kondis` imports a history of five-exercise workouts (`strength.mjs` makes it) and reports the workouts, sets and records it ends with. The import is one job, so "imported" and "queues empty" are close.
