#!/usr/bin/env bash
# Backs up the Kondis database. With no argument it runs until stopped, writing a backup every
# night at about 02:00 and keeping the newest KONDIS_BACKUP_KEEP of them. With "now" it writes
# one manual backup, which is never removed, and exits.
#
# pg_dump reads the connection from the PGHOST, PGPORT, PGUSER, PGPASSWORD and PGDATABASE
# environment variables. Each backup is a gzipped tar file holding kondis.dump, a pg_dump archive
# in its custom format, named after the time it started in UTC:
#
#   2026-12-07T02-04-31Z-nightly.tar.gz
#
# pg_dump compresses the data with zstd. gzip is there for the file format, so its fastest level will do.
set -euo pipefail

backups="${KONDIS_BACKUP_DIR:-/data/backups}"
keep="${KONDIS_BACKUP_KEEP:-14}"
# The hour of the nightly backup in the container's time zone, UTC unless TZ is set, and how many
# seconds either side of it the run may start, chosen at random each night.
hour="${KONDIS_BACKUP_HOUR:-2}"
jitter=1800

log() {
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

if ! [[ "$keep" =~ ^[1-9][0-9]*$ ]]; then
  echo "KONDIS_BACKUP_KEEP must be a whole number from 1" >&2
  exit 1
fi
if ! [[ "$hour" =~ ^([01]?[0-9]|2[0-3])$ ]]; then
  echo "KONDIS_BACKUP_HOUR must be a whole number from 0 to 23" >&2
  exit 1
fi

mkdir -p "$backups"

# Writes the archive under a hidden name in a work directory first and renames it into place, so
# a backup that is in the folder is always complete. Called in a condition, where set -e does not
# apply, so every step checks for itself.
backup() {
  local kind="$1" name work started
  started="$(date +%s)"
  name="$(date -u -d "@$started" +%Y-%m-%dT%H-%M-%SZ)-$kind.tar.gz"
  work="$(mktemp -d "$backups/.partial-XXXXXX")" || return 1
  if pg_dump --format=custom --compress=zstd:1 --file="$work/kondis.dump" \
    && tar -I 'gzip -1' -cf "$work/$name" -C "$work" kondis.dump \
    && mv "$work/$name" "$backups/$name"; then
    rm -rf "$work"
    log "Wrote $name ($(du -h "$backups/$name" | cut -f1) in $(($(date +%s) - started)) s)"
    return 0
  fi
  rm -rf "$work"
  return 1
}

# Removes all but the newest $keep nightly backups. Their names start with the time, so they sort
# by age. Manual backups and any other file in the folder are left alone.
prune() {
  local files old
  mapfile -t files < <(find "$backups" -maxdepth 1 -type f -name '*-nightly.tar.gz' -printf '%f\n' | sort -r)
  for old in "${files[@]:keep}"; do
    rm -f -- "${backups:?}/$old"
    log "Removed $old"
  done
}

if [[ "${1:-}" == now ]]; then
  backup manual || { log "Backup failed"; exit 1; }
  exit 0
fi
if [[ $# -gt 0 ]]; then
  echo "Usage: $0 [now]" >&2
  exit 1
fi

# Bash as PID 1 ignores SIGTERM without a handler, so docker stop would wait out its timeout.
trap 'exit 0' TERM INT

# A container stopped during a backup leaves its work directory behind.
find "$backups" -maxdepth 1 -name '.partial-*' -exec rm -rf {} +

# The next run is at $hour:00 on the first day whose window, $jitter seconds either side of it,
# has not opened yet, moved by a random offset within that window. A run inside the window, or a
# start there, thus waits for the next night instead of running twice in one.
next_run() {
  local day=0 slot now
  now="$(date +%s)"
  while true; do
    slot="$(date -d "$(date -d "+$day day" +%F) $hour:00" +%s)"
    ((slot - jitter > now)) && break
    day=$((day + 1))
  done
  echo $((slot + $(shuf -i 0-$((2 * jitter)) -n 1) - jitter))
}

log "Writing nightly backups to $backups, keeping the newest $keep"
while true; do
  target="$(next_run)"
  log "Next backup at $(date -u -d "@$target" +%Y-%m-%dT%H:%M:%SZ)"
  # Short sleeps against the wall clock keep the time right across a suspended host or a clock
  # change, which one long sleep would not notice.
  while (( (remaining = target - $(date +%s)) > 0 )); do
    sleep "$((remaining < 300 ? remaining : 300))" &
    wait $!
  done
  if backup nightly; then
    prune
  else
    log "Backup failed; keeping the existing backups and trying again tomorrow"
  fi
done
