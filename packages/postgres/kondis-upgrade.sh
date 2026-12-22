#!/usr/bin/env bash
# Upgrades the PostgreSQL 17 database in the directory given as the first argument to this image's
# version, in $PGDATA. Run by kondis-docker-entrypoint.sh as the postgres user.
#
# It works on a copy and never writes to the old files, so going back to the previous image keeps
# working and a failed upgrade can simply be tried again. $PGDATA appears only once the upgraded
# database is complete.
#
# With "delete-old" it deletes the PostgreSQL 17 files that an upgrade left:
#   docker compose exec database kondis-upgrade.sh delete-old
set -euo pipefail

if [[ "${1:-}" == delete-old ]]; then
  # The volume is mounted at the second path in compose files from before PostgreSQL 18.
  for volume in /var/lib/postgresql /var/lib/postgresql/data; do
    if [[ -s "$volume/PG_VERSION" && -s "$volume/$PG_MAJOR/docker/PG_VERSION" ]]; then
      # PG_VERSION goes last, so that an interrupted run can be repeated.
      find "$volume" -mindepth 1 -maxdepth 1 ! -name '[0-9][0-9]' ! -name lost+found ! -name PG_VERSION -exec rm -rf {} +
      rm "$volume/PG_VERSION"
      echo "Deleted the old database in $volume"
      exit 0
    fi
  done
  echo "There is no old database next to a PostgreSQL $PG_MAJOR one" >&2
  exit 1
fi

old_data="$1"
old_major="$(<"$old_data/PG_VERSION")"
old_bin="/usr/lib/postgresql/$old_major/bin"
new_bin="/usr/lib/postgresql/$PG_MAJOR/bin"

# In the same directory as $PGDATA, so that the finished database can be renamed into place.
work="$(dirname "$PGDATA")/upgrade"
old_copy="$work/old"
new_data="$work/new"
sockets="$(mktemp -d)"

export PGHOST="$sockets" PGUSER="${POSTGRES_USER:-postgres}"
unset PGPORT PGDATABASE

log() {
  echo "PostgreSQL upgrade: $*"
}

start() {
  "$1/pg_ctl" --pgdata="$2" --wait --log="$work/server.log" \
    --options="-c listen_addresses='' -c unix_socket_directories='$sockets' ${3:-}" start >/dev/null
}

stop() {
  "$1/pg_ctl" --pgdata="$2" --wait --mode=fast stop >/dev/null
}

cleanup() {
  local status=$?
  if ((status != 0)); then
    if [[ -s "$work/server.log" ]]; then tail -n 30 "$work/server.log" >&2; fi
    stop "$old_bin" "$old_copy" 2>/dev/null || true
    stop "$new_bin" "$new_data" 2>/dev/null || true
    log "FAILED. The PostgreSQL $old_major database in $old_data was not changed." >&2
  fi
  rm -rf "$work" "$sockets"
}

if [[ -L "$old_data/pg_wal" || -n "$(ls -A "$old_data/pg_tblspc")" ]]; then
  log "the database in $old_data keeps files outside its directory, which this upgrade does not support." \
    "Back it up with the previous image and restore the backup into an empty database." >&2
  exit 1
fi

rm -rf "$work" # Left by an upgrade that was killed.
trap cleanup EXIT
mkdir -m 700 "$work" "$old_copy"

log "copying the PostgreSQL $old_major database in $old_data"
# The new database may be inside the old directory, in 18/docker.
find "$old_data" -mindepth 1 -maxdepth 1 \
  ! -name '[0-9][0-9]' ! -name lost+found ! -name postmaster.pid \
  -exec cp -a -t "$old_copy" {} +
echo 'local all all trust' >"$old_copy/pg_hba.conf"

# Two things in an older Kondis database stop pg_upgrade:
# - It needs every function of an extension to exist in the new library, which is not so between VectorChord versions.
#   Kondis no longer uses VectorChord, see the DropVectorChord migration.
# - It creates the tables with an empty search_path, and activity needs a function that relies on one until the
#   QualifyRouteFunctions migration replaces it, which also removes this setting.
start "$old_bin" "$old_copy" '-c shared_preload_libraries=vchord'
databases="$("$new_bin/psql" -XAt --dbname=template1 --command='SELECT datname FROM pg_database WHERE datallowconn')"
while IFS= read -r database; do
  PGDATABASE="$database" "$new_bin/psql" -Xq --set=ON_ERROR_STOP=1 <<'SQL'
SET client_min_messages = warning;
DROP EXTENSION IF EXISTS vchord CASCADE;
SELECT format('ALTER FUNCTION %s SET search_path = public', oid::regprocedure)
FROM pg_proc
WHERE proname = 'kondis_route_embedding' AND prosrc NOT LIKE '%public.ST\_%'
\gexec
SQL
done <<<"$databases"
stop "$old_bin" "$old_copy"
rm "$work/server.log"

log "converting it to PostgreSQL $PG_MAJOR"
checksums=--data-checksums # pg_upgrade needs the same setting in both.
if grep -q '^Data page checksum version: *0$' <<<"$(LC_ALL=C "$old_bin/pg_controldata" "$old_copy")"; then
  checksums=--no-data-checksums
fi
"$new_bin/initdb" --pgdata="$new_data" --username="$PGUSER" --auth=trust --no-sync "$checksums" >/dev/null
# --link shares the files with the copy, which is deleted afterwards.
if ! (cd "$work" && "$new_bin/pg_upgrade" --link --username="$PGUSER" --socketdir="$sockets" \
  --old-bindir="$old_bin" --new-bindir="$new_bin" \
  --old-datadir="$old_copy" --new-datadir="$new_data" >"$work/pg_upgrade.log" 2>&1); then
  find "$new_data/pg_upgrade_output.d" -type f \( -name '*.txt' -o -name '*.log' \) -exec tail -v -n 30 {} + >&2 || true
  cat "$work/pg_upgrade.log" >&2 # Last, since it names the cause.
  exit 1
fi

for file in postgresql.conf postgresql.auto.conf postgresql.override.conf pg_ident.conf; do
  if [[ -e "$old_data/$file" ]]; then cp -p "$old_data/$file" "$new_data/"; fi
done

log "updating extensions and planner statistics"
start "$new_bin" "$new_data"
if [[ -e "$work/update_extensions.sql" ]]; then
  "$new_bin/psql" -Xq --set=ON_ERROR_STOP=1 --dbname=template1 --file="$work/update_extensions.sql"
fi
"$new_bin/vacuumdb" --all --analyze-only --missing-stats-only --quiet
stop "$new_bin" "$new_data"
cp -p "$old_data/pg_hba.conf" "$new_data/"

sync --file-system "$new_data"
mv -T "$new_data" "$PGDATA"
sync --file-system "$PGDATA"
log "done. The PostgreSQL $old_major files are still in $old_data. Once Kondis works, delete them with:" \
  "docker compose exec database kondis-upgrade.sh delete-old"
