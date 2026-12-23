#!/usr/bin/env bash
#
# Stage 1: pull the rail network out of a Geofabrik extract using osmium.
#
# Route geometry cannot be exported directly (osmium export only builds geometry
# for multipolygon/boundary relations), so route relations go to OPL, which gives
# us tags + member way ids, and railway ways to GeoJSON LineStrings keyed by way
# id. build.ts then stitches ways into routes. Stations and city/town centres
# are straightforward tag filters exported directly to GeoJSON.
#
# Reading 4.6 GB is nearly all the time this takes, and a filter that also wants
# the nodes of its ways reads the file three times over. So the source is
# filtered twice only - once for everything wanted without its references, once
# for everything wanted with them - and the layers are picked out of those two
# small files.

set -euo pipefail

WORK="${WORK_DIR:-.work}"
OUT="$WORK/extract"
mkdir -p "$OUT"

# shellcheck source=pipeline/region.sh
source "$(dirname "${BASH_SOURCE[0]}")/region.sh"
STAMP="$OUT/source-stamp"

PBF="$WORK/${ACTIVE}-latest.osm.pbf"
if [[ ! -s "$PBF" ]]; then
  # fetch.sh leaves no file when the extract below was already made from the
  # newest one.
  if [[ -f "$STAMP" && "$(cat "$STAMP")" == "$ACTIVE" ]]; then
    echo "==> extract of '$ACTIVE' is already current"
    exit 0
  fi
  echo "error: no $PBF - run pipeline/fetch.sh first" >&2
  exit 1
fi
rm -f "$STAMP"
echo "==> source: $PBF ($(du -h "$PBF" | cut -f1))"

step() { echo "==> $*"; }

RAIL_WAYS=w/railway=rail,light_rail,subway,tram,narrow_gauge,funicular,monorail,construction
# Keep uic_ref / ref:IFOPT / wikidata so map stations can be matched to MOTIS
# stops later without re-running the extract.
STATIONS=(
  n/railway=station,halt,tram_stop
  n/public_transport=station
  nw/railway=station,halt
)
ROUTES=(r/type=route r/type=route_master)
# PTv2 route relations reference `public_transport=stop_position` nodes rather
# than the `railway=station` node, so those ids alone do not identify a station.
# Exporting the stop positions lets build.ts snap each one to its station.
STOPS=n/public_transport=stop_position
PLACES=n/place=city,town
# Every node carrying a RIL 100 code, stations or not. DB names the ends of an
# unplanned disruption by these (pipeline/disruption-network.ts).
OPERATING_POINTS=n/railway:ref

# --- the two passes over the source -------------------------------------------
# -R excludes referenced objects: we want the relations alone, not the ways and
# nodes of every bus route in the country.
step "reading route relations, stop positions and places"
osmium tags-filter "$PBF" -R "${ROUTES[@]}" "$STOPS" "$PLACES" \
  -o "$OUT/alone.osm.pbf" --overwrite

step "reading railway ways and stations"
osmium tags-filter "$PBF" "$RAIL_WAYS" "${STATIONS[@]}" \
  "$OPERATING_POINTS" -o "$OUT/with-nodes.osm.pbf" --overwrite

# --- the layers ----------------------------------------------------------------
# layer NAME SOURCE GEOMETRY FILTER...
layer() {
  local name="$1" source="$2" geometry="$3"
  shift 3
  osmium tags-filter "$OUT/$source.osm.pbf" "$@" -o "$OUT/$name.osm.pbf" --overwrite
  osmium export "$OUT/$name.osm.pbf" \
    -f geojsonseq \
    --geometry-types="$geometry" \
    --add-unique-id=type_id \
    -o "$OUT/$name.geojsonseq" --overwrite
  echo "    $(wc -l < "$OUT/$name.geojsonseq") $name"
}

osmium tags-filter "$OUT/alone.osm.pbf" -R "${ROUTES[@]}" -o "$OUT/routes.osm.pbf" --overwrite
osmium cat "$OUT/routes.osm.pbf" -f opl -o "$OUT/routes.opl" --overwrite
echo "    $(wc -l < "$OUT/routes.opl") relations"

layer rail-ways with-nodes linestring "$RAIL_WAYS"
layer stations with-nodes point "${STATIONS[@]}"
layer operating-points with-nodes point "$OPERATING_POINTS"
layer stops alone point -R "$STOPS"
layer places alone point -R "$PLACES"

rm -f "$OUT"/*.osm.pbf

# What this extract was made from, and as of when: fetch.sh asks Geofabrik only
# for something newer.
echo "$ACTIVE" > "$STAMP"
touch -r "$PBF" "$STAMP"

step "extract complete -> $OUT"
