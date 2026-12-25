---
sidebar_position: 6
title: Backups
---

# Backups

The `kondis-backup` container backs up the database every night at about 02:00 UTC. The start time varies by up to 30 minutes either way. Each backup is a file in the `backups` folder of `KONDIS_DATA_LOCATION`, named after the time it started:

```text
2026-12-07T02-04-31Z-nightly.tar.gz
```

Kondis keeps the 14 newest nightly backups and deletes older ones. To keep a different number, set `KONDIS_BACKUP_KEEP` in `.env` and run `docker compose up -d`.

These backups hold the database only. Uploaded files, such as activity files and photos, are in the same folder but not in the backups. A backup on the same disk does not survive the loss of that disk, so also copy `KONDIS_DATA_LOCATION`, backups included, to another machine.

Run these commands from the directory with `docker-compose.yml`.

## List backups

```bash
docker compose exec kondis-backup ls -lh /data/backups
```

## Back up now

```bash
docker compose exec kondis-backup kondis-backup.sh now
```

This writes a file ending in `-manual.tar.gz`. Kondis never deletes manual backups.

## Copy a backup off the server

```bash
docker compose cp kondis-backup:/data/backups/2026-12-07T02-04-31Z-nightly.tar.gz .
```

Each file holds `kondis.dump`, a PostgreSQL custom-format archive that `pg_restore` reads. The archive is compressed with Zstandard, so to read it with another `pg_restore` than the one in the Kondis containers, use PostgreSQL 18 or newer, built with Zstandard support. The official PostgreSQL Docker images have it.

## Restore a backup

Restoring replaces everything in the database with the contents of the backup. Anything recorded after the backup was made is lost.

1. Stop Kondis, but leave the database running:

   ```bash
   docker compose stop kondis-server kondis-pgbouncer kondis-backup
   ```

2. Replace the database with an empty one. If you changed `KONDIS_DB_USERNAME` or `KONDIS_DB_DATABASE_NAME` in `.env`, use your values instead of `kondis`:

   ```bash
   docker compose exec database dropdb --username kondis --force kondis
   docker compose exec database createdb --username kondis kondis
   ```

3. Restore the backup into it. Replace the file name with the backup you want:

   ```bash
   docker compose run --rm --no-deps --entrypoint sh kondis-backup -c \
     'tar -xzOf /data/backups/2026-12-07T02-04-31Z-nightly.tar.gz kondis.dump | pg_restore --dbname="$PGDATABASE" --single-transaction --exit-on-error'
   ```

4. Start Kondis again. If the backup came from an older Kondis version, its migrations run first:

   ```bash
   docker compose up -d
   ```

## Upgrade from PostgreSQL 17 to 18

Kondis upgrades a PostgreSQL 17 database the first time the PostgreSQL 18 image starts. Update Kondis as usual:

```bash
docker compose pull
docker compose up -d
```

The upgrade works on a copy of the database, so it needs as much free disk space as the database takes. Follow it with `docker compose logs -f database`. If it fails, the log says why, the PostgreSQL 17 files are unchanged, and the next start tries again.

The `database` service used to mount its volume at `/var/lib/postgresql/data`. That still works, but the current `docker-compose.yml` mounts it at `/var/lib/postgresql`.

### Delete the old files

The PostgreSQL 17 files stay in the volume. Once Kondis works, delete them to free the space. You can't go back to PostgreSQL 17 after this:

```bash
docker compose exec database kondis-upgrade.sh delete-old
```

### Go back to PostgreSQL 17

Anything recorded after the upgrade is lost.

1. In `docker-compose.yml`, mount the `postgres_data` volume at `/var/lib/postgresql/data`. In `.env`, set `KONDIS_VERSION` to the version you ran before.

2. Start only the database, and delete the upgraded copy. If you leave the copy, a later upgrade uses it as it is, without what you recorded in between:

   ```bash
   docker compose up -d --wait database
   docker compose exec database rm -rf /var/lib/postgresql/data/18
   ```

3. Start Kondis:

   ```bash
   docker compose up -d
   ```

## Server exports

A nightly backup holds the database in PostgreSQL's own format. A server export holds the whole server, database and stored files, as `.zip` files you can keep anywhere, such as on a NAS. Every row is in a JSON file and every file in a folder, so the export can also be read without Kondis. Restoring an export needs a Kondis version at least as new as the one that made it.

The export contains password hashes, API keys and email addresses. Keep it as safe as the server itself.

### Make an export

Sign in as an admin, open **Administration** and go to **Server export**. Choose the largest size a file may have, click **Start export**, and download every file once it says **Ready**. The files are deleted from the server 7 days later.

### Export on a schedule

To have a NAS fetch an export by itself, create an API key as an admin under **Settings → Connected apps → Create an API key** with the scopes `exports:read` and `exports:write`. This script starts an export, waits for it, downloads every file, checks each one against its SHA-256 and deletes the export from the server. It needs `curl` and `jq`:

```bash
#!/bin/sh
set -eu
KONDIS=https://kondis.example.com/api/v1
KEY=kondis_…   # the API key
DEST=/volume1/backups/kondis/$(date -u +%Y-%m-%d)

auth="Authorization: Bearer $KEY"
id=$(curl -fsS -H "$auth" -H 'Content-Type: application/json' \
  -d '{"scope":"server","partSize":2147483648}' "$KONDIS/exports" | jq -r .id)

while :; do
  job=$(curl -fsS -H "$auth" "$KONDIS/exports/$id")
  status=$(echo "$job" | jq -r .status)
  [ "$status" = ready ] && break
  [ "$status" = failed ] && { echo "$job" | jq -r .error >&2; exit 1; }
  sleep 60
done

mkdir -p "$DEST"
echo "$job" | jq -r '.parts[] | "\(.index) \(.name) \(.sha256)"' |
  while read -r index name sha256; do
    curl -fsS -H "$auth" -o "$DEST/$name" "$KONDIS/exports/$id/parts/$index"
    echo "$sha256  $DEST/$name" | sha256sum -c -
  done

curl -fsS -X DELETE -H "$auth" "$KONDIS/exports/$id"
```

Only one server export runs at a time. If one is already being written, starting another returns `409`.

### Restore an export

Restoring needs an empty database, and replaces every account on the server. Install Kondis on the new machine as usual, without creating an account, and run these commands from the directory with `docker-compose.yml`.

1. Extract every file of the export into one folder, here `/srv/restore`:

   ```bash
   mkdir -p /srv/restore
   for part in kondis-server-*.zip; do unzip -o -q "$part" -d /srv/restore; done
   (cd /srv/restore/kondis-server-export && sha256sum -c --quiet checksums.sha256)
   ```

   `sha256sum` prints nothing when every file is whole.

2. Stop Kondis and replace the database with an empty one, as in steps 1 and 2 of [Restore a backup](#restore-a-backup).

3. Give the Kondis server access to the new database. The backup of a database holds these rights, but an export doesn't:

   ```bash
   docker compose exec database /docker-entrypoint-initdb.d/01-create-runtime-role.sh
   ```

4. Load the database. This checks the database files against `checksums.sha256` again, brings the empty database to the export's version, loads every table in one transaction and then applies any newer migrations:

   ```bash
   docker compose run --rm --volume /srv/restore/kondis-server-export:/restore:ro \
     kondis-migrate node dist/bin/restore.js /restore
   ```

5. Copy the stored files into place:

   ```bash
   docker compose run --rm --no-deps --volume /srv/restore/kondis-server-export/files:/import:ro \
     kondis-server node import-media.mjs /import
   ```

6. Start Kondis. Everyone signs in again, since sign-in sessions aren't part of the export:

   ```bash
   docker compose up -d
   ```
