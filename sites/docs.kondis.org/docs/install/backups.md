---
sidebar_position: 6
title: Backups
---

# Backups

The `kondis-backup` container backs up the database every night at about 02:00 UTC. The start time varies by up to 30 minutes either way. Each backup is a file in the `backups` folder of the `kondis_data` volume, named after the time it started:

```text
2026-12-07T02-04-31Z-nightly.tar.gz
```

Kondis keeps the 14 newest nightly backups and deletes older ones. To keep a different number, set `KONDIS_BACKUP_KEEP` in `.env` and run `docker compose up -d`.

These backups hold the database only. Uploaded files, such as activity files and photos, are in the same `kondis_data` volume but not in the backups. A backup on the same disk does not survive the loss of that disk, so also copy the `kondis_data` volume, backups included, to another machine.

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

Each file holds `kondis.dump`, a PostgreSQL custom-format archive that `pg_restore` reads.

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
