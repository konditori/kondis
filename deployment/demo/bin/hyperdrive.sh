#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
action="${1:-}"
identifier="${2:-}"

required=(CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID KONDIS_HYPERDRIVE_NAME)
if [[ "$action" == "ensure" || "$action" == "update" ]]; then
  required+=(
    KONDIS_DB_TUNNEL_HOSTNAME
    KONDIS_DB_DATABASE_NAME
    KONDIS_DB_RUNTIME_USERNAME
    KONDIS_DB_RUNTIME_PASSWORD
    KONDIS_HYPERDRIVE_ACCESS_CLIENT_ID
    KONDIS_HYPERDRIVE_ACCESS_CLIENT_SECRET
    KONDIS_HYPERDRIVE_CA_CERTIFICATE_ID
  )
fi
for name in "${required[@]}"; do
  if [[ -z "${!name:-}" ]]; then
    echo "${name} must be set" >&2
    exit 2
  fi
done
if [[ "$action" == "ensure" || "$action" == "update" ]]; then
  if [[ ! "$KONDIS_HYPERDRIVE_CA_CERTIFICATE_ID" =~ ^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$ ]]; then
    echo "KONDIS_HYPERDRIVE_CA_CERTIFICATE_ID must be a UUID without whitespace" >&2
    exit 2
  fi
fi

cf=(pnpm --dir "$repo_root/server" exec cf)

find_by_name() {
  local page=1
  local page_size=100
  local response
  local matches=()
  local match

  while true; do
    response="$("${cf[@]}" hyperdrive list --page "$page" --per-page "$page_size")" || return
    jq --exit-status 'type == "array"' <<<"$response" >/dev/null || return
    while IFS= read -r match; do
      matches+=("$match")
    done < <(jq --arg name "$KONDIS_HYPERDRIVE_NAME" -r '.[] | select(.name == $name) | .id' <<<"$response")
    if (( $(jq 'length' <<<"$response") < page_size )); then
      break
    fi
    page=$((page + 1))
  done

  if (( ${#matches[@]} > 1 )); then
    echo "Duplicate Hyperdrive configuration name: $KONDIS_HYPERDRIVE_NAME" >&2
    return 1
  fi
  printf '%s\n' "${matches[0]:-}"
}

name_for_id() {
  "${cf[@]}" hyperdrive get "$1" | jq -er '.name'
}

upsert() (
  local id="$1"
  local connection_limit="${KONDIS_HYPERDRIVE_ORIGIN_CONNECTION_LIMIT:-5}"
  if [[ ! "$connection_limit" =~ ^[0-9]+$ || "$connection_limit" -lt 5 ]]; then
    echo "KONDIS_HYPERDRIVE_ORIGIN_CONNECTION_LIMIT must be at least 5" >&2
    exit 2
  fi
  local body_file
  body_file="$(mktemp)"
  trap 'rm -f -- "$body_file"' EXIT
  jq -cn '{
    name: env.KONDIS_HYPERDRIVE_NAME,
    origin: {
      scheme: "postgres",
      host: env.KONDIS_DB_TUNNEL_HOSTNAME,
      database: env.KONDIS_DB_DATABASE_NAME,
      user: env.KONDIS_DB_RUNTIME_USERNAME,
      password: env.KONDIS_DB_RUNTIME_PASSWORD,
      access_client_id: env.KONDIS_HYPERDRIVE_ACCESS_CLIENT_ID,
      access_client_secret: env.KONDIS_HYPERDRIVE_ACCESS_CLIENT_SECRET
    },
    caching: {disabled: true},
    mtls: {sslmode: "verify-ca", ca_certificate_id: env.KONDIS_HYPERDRIVE_CA_CERTIFICATE_ID},
    origin_connection_limit: $limit
  }' --argjson limit "$connection_limit" >"$body_file"

  if [[ -n "$id" ]]; then
    "${cf[@]}" hyperdrive replace "$id" --body "@$body_file" >/dev/null
    printf '%s\n' "$id"
    return
  fi

  "${cf[@]}" hyperdrive create --body "@$body_file" | jq -er '.id | select(test("^[a-fA-F0-9]{32}$"))'
)

case "$action" in
  get-id)
    id="$(find_by_name)"
    if [[ -z "$id" ]]; then
      # A distinct status lets callers wait for a configuration that CI has
      # not created yet without retrying other failures.
      echo "Hyperdrive configuration $KONDIS_HYPERDRIVE_NAME is missing" >&2
      exit 3
    fi
    printf '%s\n' "$id"
    ;;
  ensure)
    id="$(find_by_name)"
    upsert "$id"
    ;;
  update)
    if [[ ! "$identifier" =~ ^[0-9a-fA-F]{32}$ ]]; then
      echo "Usage: $0 update HYPERDRIVE_ID" >&2
      exit 2
    fi
    existing_name="$(name_for_id "$identifier")"
    if [[ "$existing_name" != "$KONDIS_HYPERDRIVE_NAME" ]]; then
      echo "Refusing to update Hyperdrive $identifier named $existing_name" >&2
      exit 1
    fi
    upsert "$identifier"
    ;;
  delete)
    id="$(find_by_name)"
    if [[ -n "$id" ]]; then
      "${cf[@]}" hyperdrive delete "$id" --force
    fi
    ;;
  *)
    echo "Usage: $0 {get-id|ensure|update HYPERDRIVE_ID|delete}" >&2
    exit 2
    ;;
esac
