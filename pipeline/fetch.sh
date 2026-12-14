#!/usr/bin/env bash
#
# Stage 0: download the Geofabrik extract named by config/regions.yaml.
#
# Sizes as of writing: niedersachsen 479 MB, germany 4.5 GB. The file is left in
# $WORK so CI can cache it between runs and skip the download when unchanged.

set -euo pipefail

WORK="${WORK_DIR:-.work}"
REGIONS_FILE="${REGIONS_FILE:-config/regions.yaml}"
mkdir -p "$WORK"

# Minimal YAML read - the file is a fixed, known shape.
ACTIVE="${REGION:-$(grep -E '^active:' "$REGIONS_FILE" | awk '{print $2}')}"
URL="${FETCH_URL:-$(awk -v region="  $ACTIVE:" '
  $0 == region { found = 1; next }
  found && /^    url:/ { print $2; exit }
  found && /^  [a-z]/ { exit }
' "$REGIONS_FILE")}"

if [[ -z "$URL" ]]; then
  echo "error: no url for region '$ACTIVE' in $REGIONS_FILE" >&2
  exit 1
fi

DEST="$WORK/${ACTIVE}-latest.osm.pbf"
TMP="${DEST}.tmp.$$"
trap 'rm -f "$TMP"' EXIT

echo "==> region '$ACTIVE'"
echo "==> $URL"

# Remove any other region's extract so extract.sh cannot pick up the wrong file.
find "$WORK" -maxdepth 1 -name '*-latest.osm.pbf' ! -name "$(basename "$DEST")" -delete

# Bound stalls and slow throttled transfers so a Geofabrik hiccup cannot burn
# the entire CI job timeout. Download to a temp file and atomically replace
# $DEST on success, falling back to an existing cached copy on failure.
CONNECT_TIMEOUT="${FETCH_CONNECT_TIMEOUT:-30}"
SPEED_LIMIT="${FETCH_SPEED_LIMIT:-262144}"
SPEED_TIME="${FETCH_SPEED_TIME:-60}"
MAX_TIME="${FETCH_MAX_TIME:-1200}"
RETRY="${FETCH_RETRY:-2}"
RETRY_DELAY="${FETCH_RETRY_DELAY:-5}"
RETRY_MAX_TIME="${FETCH_RETRY_MAX_TIME:-1800}"

CURL_ARGS=(
  -fsSLR
  --connect-timeout "$CONNECT_TIMEOUT"
  --speed-limit "$SPEED_LIMIT"
  --speed-time "$SPEED_TIME"
  --max-time "$MAX_TIME"
  --retry "$RETRY"
  --retry-delay "$RETRY_DELAY"
  --retry-max-time "$RETRY_MAX_TIME"
  --retry-all-errors
  -o "$TMP"
  -w '%{http_code}'
)

if [[ -n "${CI:-}" ]]; then
  CURL_ARGS+=(--no-progress-meter)
fi

# -z only re-downloads when the remote copy is newer than the cached one.
if [[ -s "$DEST" ]]; then
  CURL_ARGS+=(-z "$DEST")
fi

HTTP_CODE=""
rc=0
HTTP_CODE="$(curl "${CURL_ARGS[@]}" "$URL")" || rc=$?

if [[ "$rc" -ne 0 ]]; then
  rm -f "$TMP"
  if [[ -s "$DEST" ]]; then
    echo "warning: refresh of '$ACTIVE' failed (curl exit $rc); falling back to cached $DEST" >&2
    echo "==> $DEST ($(du -h "$DEST" | cut -f1))"
    exit 0
  fi
  echo "error: failed to fetch '$ACTIVE' from $URL (curl exit $rc) and no cached extract exists" >&2
  exit "$rc"
fi

if [[ "$HTTP_CODE" == "304" ]]; then
  rm -f "$TMP"
  echo "==> $DEST is up to date (HTTP 304)"
elif [[ -s "$TMP" ]]; then
  mv -f "$TMP" "$DEST"
else
  rm -f "$TMP"
  if [[ -s "$DEST" ]]; then
    echo "warning: refresh of '$ACTIVE' returned empty body (HTTP ${HTTP_CODE:-unknown}); falling back to cached $DEST" >&2
  else
    echo "error: fetched empty extract for '$ACTIVE' (HTTP ${HTTP_CODE:-unknown})" >&2
    exit 1
  fi
fi

echo "==> $DEST ($(du -h "$DEST" | cut -f1))"
