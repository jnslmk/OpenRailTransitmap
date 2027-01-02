#!/usr/bin/env bash
# Weekly .rd5 segment refresh for Everyline Maps BRouter sidecar.
#
# Downloads Germany .rd5 tiles into a sibling staging directory using
# conditional HTTP (ETag / Last-Modified), verifies non-empty files and writes
# a SHA-256 manifest.json, then atomically swaps into SEGMENTS_DIR.
# Never deletes working .rd5 tiles if any download or check fails.

set -euo pipefail

SEGMENTS_DIR="${SEGMENTS_DIR:-/srv/everyline/brouter-segments}"
UPSTREAM_BASE="${UPSTREAM_BASE:-https://brouter.de/brouter/segments4}"
# Core 4 tiles cover Germany (~760 MB); optional northern/eastern border tips included.
TILES="${TILES:-E5_N50.rd5 E10_N50.rd5 E5_N45.rd5 E10_N45.rd5 E5_N55.rd5 E10_N55.rd5 E15_N50.rd5}"

mkdir -p "$SEGMENTS_DIR"
STAGING_DIR="$(mktemp -d "${SEGMENTS_DIR}/.staging.XXXXXX")"
trap 'rm -rf "$STAGING_DIR"' EXIT

updated_any=0

for tile in $TILES; do
  dest="$SEGMENTS_DIR/$tile"
  staged="$STAGING_DIR/$tile"
  etag_file="$SEGMENTS_DIR/.${tile}.etag"
  new_etag="$STAGING_DIR/.${tile}.etag"

  curl_args=(-fLsS --retry 3 --retry-delay 5 --connect-timeout 15 --max-time 600)
  if [[ -s "$dest" && -f "$etag_file" ]]; then
    curl_args+=(-H "If-None-Match: $(cat "$etag_file")")
  elif [[ -s "$dest" ]]; then
    curl_args+=(-z "$dest")
  fi

  http_code="$(curl "${curl_args[@]}" -D "$STAGING_DIR/${tile}.headers" -o "$staged" -w '%{http_code}' "${UPSTREAM_BASE}/${tile}")"

  if [[ "$http_code" == "304" ]]; then
    echo "unchanged: $tile"
    rm -f "$staged"
    continue
  fi

  if [[ "$http_code" != "200" ]]; then
    echo "error: unexpected HTTP $http_code for $tile" >&2
    exit 1
  fi

  size="$(stat -c%s "$staged")"
  if (( size < 1048576 )); then
    echo "error: $tile unexpectedly small ($size bytes)" >&2
    exit 1
  fi

  awk 'BEGIN{IGNORECASE=1} /^etag:/ {sub(/^[^:]+:[ \t]*/, ""); sub(/\r$/, ""); print; exit}' \
    "$STAGING_DIR/${tile}.headers" > "$new_etag" || true
  updated_any=1
  echo "downloaded: $tile ($size bytes)"
done

if (( updated_any == 1 )) || [[ ! -s "$SEGMENTS_DIR/manifest.json" ]]; then
  for tile in $TILES; do
    if [[ -s "$STAGING_DIR/$tile" ]]; then
      mv -f "$STAGING_DIR/$tile" "$SEGMENTS_DIR/$tile"
      if [[ -s "$STAGING_DIR/.${tile}.etag" ]]; then
        mv -f "$STAGING_DIR/.${tile}.etag" "$SEGMENTS_DIR/.${tile}.etag"
      fi
    fi
  done

  manifest_tmp="$STAGING_DIR/manifest.json"
  python3 - "$SEGMENTS_DIR" "$manifest_tmp" $TILES <<'PY'
import hashlib, json, sys
from datetime import datetime, timezone
from pathlib import Path

seg_dir = Path(sys.argv[1])
out = Path(sys.argv[2])
tiles = []
for name in sys.argv[3:]:
    p = seg_dir / name
    if not p.is_file():
        continue
    h = hashlib.sha256()
    with p.open('rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            h.update(chunk)
    tiles.append({
        'file': name,
        'bytes': p.stat().st_size,
        'sha256': h.hexdigest(),
    })

out.write_text(json.dumps({
    'updatedAt': datetime.now(timezone.utc).strftime('%Y-%m-%d'),
    'tiles': tiles,
}, indent=2) + '\n')
PY
  mv -f "$manifest_tmp" "$SEGMENTS_DIR/manifest.json"
  echo "updated manifest: $SEGMENTS_DIR/manifest.json"
fi
