#!/usr/bin/env bash
set -euo pipefail

if [[ "${1:-}" != --legacy-production && ! "${1:-}" =~ ^[1-9][0-9]*$ ]]; then
  echo "Usage: $0 {PR_NUMBER|--legacy-production}" >&2
  exit 2
fi

: "${CLOUDFLARE_API_TOKEN:?CLOUDFLARE_API_TOKEN must be set}"
: "${CLOUDFLARE_ACCOUNT_ID:?CLOUDFLARE_ACCOUNT_ID must be set}"

delete_worker() {
  local name="$1"
  local status
  status="$(curl --silent --show-error --output /dev/null --write-out '%{http_code}' \
    --request DELETE \
    --header "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
    "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/scripts/$name")"
  case "$status" in
    200|204)
      echo "Deleted Worker: $name"
      ;;
    404)
      echo "Worker already absent: $name"
      ;;
    *)
      echo "Could not delete Worker $name: HTTP $status" >&2
      return 1
      ;;
  esac
}

if [[ "$1" == --legacy-production ]]; then
  # A retry can reach this step after either legacy Worker was already deleted.
  # Always check that the live hostname belongs to the consolidated Worker first.
  curl --fail --silent --show-error --max-time 20 \
    --header "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
    "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/domains?hostname=demo.kondis.org" |
    jq --exit-status '.success == true and any(.result[]; .hostname == "demo.kondis.org" and .service == "kondis-demo")' >/dev/null
  delete_worker kondis-demo-web
  delete_worker kondis-demo-api
  exit
fi

failed=0
delete_worker "kondis-demo-web-pr-$1" || failed=1
delete_worker "kondis-demo-api-pr-$1" || failed=1
exit "$failed"
