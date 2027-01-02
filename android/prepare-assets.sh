#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
data="$(realpath "${1:-public}")"
overview="$(realpath "${2:?Pass a directory containing the Natural Earth GeoJSON inputs}")"
assets="$PWD/.codex-tmp/android-assets"
basemap=""
if [[ -n "${3:-}" ]]; then
  basemap="$(realpath "$3")"
  test -s "$basemap" || { echo "Missing basemap archive $basemap" >&2; exit 1; }
fi

files=(tiles/rail.pmtiles lines.json stations-search.json stations-details.json places.geojson)
for file in "${files[@]}"; do
  test -s "$data/$file" || { echo "Missing generated asset $data/$file" >&2; exit 1; }
done
for layer in admin_0_countries lakes rivers_lake_centerlines; do
  test -s "$overview/$layer.geojson" || { echo "Missing overview layer $layer" >&2; exit 1; }
done
node --import tsx pipeline/fonts.ts
EVERYLINE_BUNDLE_BASEMAP=$([[ -n "$basemap" ]] && echo 1 || echo 0) \
  npx --no-install vite build --configLoader runner --config android/vite.config.ts
mkdir -p "$assets/tiles" "$assets/overview" "$assets/brouter"
for file in "${files[@]}"; do
  cp "$data/$file" "$assets/$file"
done
if [[ -n "$basemap" ]]; then cp "$basemap" "$assets/tiles/basemap.pmtiles"; fi
# Bundle curated MIT BRouter templates + lookups.dat (<150 KB). Never bundle .rd5 tiles into APK.
cp shared/brouter/lookups.dat shared/brouter/bike-profiles.json shared/brouter/profiles/*.brf "$assets/brouter/"
cp shared/brouter/PROVENANCE.md "$assets/brouter/"
if [[ -n "${4:-}" ]]; then
  rd5_dir="$(realpath "$4")"
  if [[ -d "$rd5_dir" ]]; then
    echo "Note: .rd5 tiles in $rd5_dir are kept external to the APK; push to device filesDir/brouter/segments4/ via adb."
  fi
fi
cp -R public/fonts "$assets/fonts"
cp pipeline/fonts/OFL.txt "$assets/OFL.txt"
python3 - "$overview" "$assets" <<'PY'
import json
import sys
from pathlib import Path

source, dest = map(Path, sys.argv[1:])

def points(coordinates):
    if not coordinates:
        return
    if isinstance(coordinates[0], (float, int)):
        yield coordinates[:2]
    else:
        for part in coordinates:
            yield from points(part)

for name, layer in [('land', 'admin_0_countries'), ('lakes', 'lakes'), ('rivers', 'rivers_lake_centerlines')]:
    features = []
    for feature in json.loads((source / f'{layer}.geojson').read_text())['features']:
        geometry = feature['geometry']
        if not geometry:
            continue
        coords = list(points(geometry['coordinates']))
        if not coords:
            continue
        xs, ys = zip(*coords)
        if max(xs) < 3 or min(xs) > 18 or max(ys) < 45 or min(ys) > 57:
            continue
        features.append({'type': 'Feature', 'geometry': geometry, 'properties': {}})
    (dest / 'overview' / f'{name}.geojson').write_text(json.dumps({
        'type': 'FeatureCollection', 'features': features,
    }, separators=(',', ':')))
PY
