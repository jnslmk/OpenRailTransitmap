#!/usr/bin/env bash
#
# Stage 3: GeoJSON -> PMTiles.
#
# One archive - rail.pmtiles, holding the route bands, their junction tapers,
# the closures, the stations and the stop marks. The ground under them is the
# OpenFreeMap vector basemap, fetched by the browser from tiles.openfreemap.org,
# so there is no basemap to tile here.
#
# It is not committed. CI builds it and uploads it with the Pages artifact
# (see .github/workflows/build.yml).

set -euo pipefail

WORK="${WORK_DIR:-.work}"
BUILD="$WORK/build"
OUT="${TILE_OUT:-public/tiles}"
mkdir -p "$OUT"

# Modes are zoom-gated in shared/lnvg.ts. build.ts writes the same gates as a
# tippecanoe filter, which keeps a mode out of the tiles of zooms it is never
# drawn at rather than just hiding it there.
#
# How much of a neighbouring tile's geometry the pass below carries, in 256ths
# of a tile. tippecanoe's default 5 is sized for geometry that is drawn where
# it lies; a route band is not. MapLibre stencil-clips each tile's lines to the
# tile's own square and only then moves them sideways, so a band whose slot
# carries it over the edge is cut there, and the tile on the other side - which
# holds its own geometry, not the stretch whose band lands there - has nothing
# to put in its place. On a corridor crossing an edge at a shallow angle that
# takes the line out from the crossing until the track itself is clear of the
# edge by the whole offset: hundreds of metres of missing band, ending in a
# round cap in open country.
#
# build.ts writes the width this build's own widest band needs (see
# `bandReachPx` and `tileBufferUnits` in shared/lnvg.ts). The fallback is for
# a hand-run of this stage against an older .work: what the national build asks
# for, whose widest corridor carries 58 lines. The stop-mark passes
# further down keep the default - a mark is a symbol, drawn from its anchor in
# screen space rather than clipped to the tile square, so it has nothing to
# lose at an edge.
BUFFER="$(cat "$BUILD/tile-buffer" 2>/dev/null || echo 111)"
# Lower zooms spread bands far less than z14 (`spreadAt(7)=0.13`, `spreadAt(9)=0.70`
# vs `spreadAt(14)=1.55`), so carrying the full z14 buffer at z4–z8 bloats dense
# tiles (e.g. Ruhr z6/z7/z8) by 2–3x with offscreen neighbour geometry.
BUFFER_LOW=$(( (BUFFER * 10 + 99) / 100 + 6 ))
BUFFER_MID=$(( (BUFFER * 46 + 99) / 100 + 6 ))
echo "==> tile buffer: $BUFFER (z4-z6: $BUFFER_LOW, z7-z8: $BUFFER_MID)"

# The route geometry is tiled in passes, because what it carries is not all
# used the same way. Each pass is joined back into one archive at the end.
#
# Junction taper pieces (`taper: 1`) are never drawn from the tiles: the app
# reads them back and draws its own curves (`refreshSmoothTapers` in
# src/main.ts), and every route layer filters them out. They are about half the
# route features of a city view, so MapLibre's workers ran every line layer's
# filter over them for nothing. They go into a source layer of their own,
# `tapers`, which no style layer names, so the workers never open it.
#
# The line-number badges start at z9, and they alone read the attributes that
# tell one stretch of a line from the next: `lenM`, `taperFallback`, and `ldRep`
# (`bundle` is read by nothing). Carried below that, they keep every stretch a
# feature of its own. Up to TILE_COARSE_MAXZOOM they are left out and the
# features that then agree are merged, which takes most of the features out of a
# national view without moving a vertex. It must stay below the badges' minzoom
# (tiles.test.ts checks). TILE_COARSE_MAXZOOM=3 tiles every zoom the same way.
COARSE_MAXZOOM="${TILE_COARSE_MAXZOOM:-8}"

BANDS="$WORK/bands.geojsonl"
TAPERS="$WORK/tapers.geojsonl"
# grep exits 1 when it matches nothing, which for the tapers is a legitimate
# build (no junction moved a slot); anything worse is still an error.
grep -E '"taper":1[,}]' "$BUILD/routes.geojsonl" > "$TAPERS" || (( $? == 1 ))
grep -vE '"taper":1[,}]' "$BUILD/routes.geojsonl" > "$BANDS"

MODE_FILTER="$BUILD/mode-filter.json"
if [[ ! -s "$MODE_FILTER" ]]; then
  echo "error: no $MODE_FILTER - run pipeline/build.ts first" >&2
  exit 1
fi

LINE_FLAGS=(
  --buffer="$BUFFER"
  -P
  --no-feature-limit
  --no-tile-size-limit
  --simplification=2
  --no-tiny-polygon-reduction
  --detect-shared-borders
)

JOIN=()
# line_pass NAME MINZOOM MAXZOOM INPUT [extra tippecanoe flags...]
line_pass() {
  local name="$1" min="$2" max="$3" input="$4"
  shift 4
  tippecanoe \
    -o "$WORK/$name.pmtiles" --force \
    --minimum-zoom="$min" --maximum-zoom="$max" \
    "${LINE_FLAGS[@]}" \
    "$@" \
    -L "$input" \
    2>&1 | tail -3
  JOIN+=("$WORK/$name.pmtiles")
}

FINE_MINZOOM=4
if (( COARSE_MAXZOOM >= 4 )); then
  if (( COARSE_MAXZOOM >= 7 )); then
    echo "==> building the route layer, z4-z6 (merged, compact buffer)"
    line_pass routes-coarse-low 4 6 routes:"$BANDS" \
      --buffer="$BUFFER_LOW" --simplification=4 \
      --exclude=lenM --exclude=taperFallback --exclude=ldRep --exclude=bundle \
      --coalesce --reorder --feature-filter-file="$MODE_FILTER"
    echo "==> building the route layer, z7-z$COARSE_MAXZOOM (merged, mid buffer)"
    line_pass routes-coarse 7 "$COARSE_MAXZOOM" routes:"$BANDS" \
      --buffer="$BUFFER_MID" --simplification=3 \
      --exclude=lenM --exclude=taperFallback --exclude=ldRep --exclude=bundle \
      --coalesce --reorder --feature-filter-file="$MODE_FILTER"
  else
    echo "==> building the route layer, z4-z$COARSE_MAXZOOM (merged)"
    line_pass routes-coarse 4 "$COARSE_MAXZOOM" routes:"$BANDS" \
      --buffer="$BUFFER_LOW" --simplification=4 \
      --exclude=lenM --exclude=taperFallback --exclude=ldRep --exclude=bundle \
      --coalesce --reorder --feature-filter-file="$MODE_FILTER"
  fi
  FINE_MINZOOM=$((COARSE_MAXZOOM + 1))
fi
echo "==> building the route layer, z$FINE_MINZOOM-z13"
line_pass routes "$FINE_MINZOOM" 13 routes:"$BANDS" --feature-filter-file="$MODE_FILTER"

# Without `--reorder`: taper features are all different from each other, so
# there is nothing to merge, and shuffling them only compresses worse. The
# excluded attributes are ones the app does not read off a taper.
if [[ -s "$TAPERS" ]]; then
  echo "==> building the taper layer ($(wc -l < "$TAPERS") features)"
  line_pass tapers-low 4 6 tapers:"$TAPERS" \
    --buffer="$BUFFER_LOW" --simplification=4 \
    --exclude=taper --exclude=offset --exclude=offsetC --exclude=bundle \
    --feature-filter-file="$MODE_FILTER"
  line_pass tapers-mid 7 8 tapers:"$TAPERS" \
    --buffer="$BUFFER_MID" --simplification=3 \
    --exclude=taper --exclude=offset --exclude=offsetC --exclude=bundle \
    --feature-filter-file="$MODE_FILTER"
  line_pass tapers 9 13 tapers:"$TAPERS" \
    --exclude=taper --exclude=offset --exclude=offsetC --exclude=bundle \
    --feature-filter-file="$MODE_FILTER"
fi

# Closures come from an upstream that can be down, so the layer is included
# only when the build actually produced features for it. Tiling an empty file is
# a tippecanoe error, and a failed rebuild of the whole map is a far worse
# outcome than a night without the construction overlay.
if [[ -s "$BUILD/closures.geojsonl" ]]; then
  echo "==> building the closure layer ($(wc -l < "$BUILD/closures.geojsonl") features)"
  line_pass closures 6 13 closures:"$BUILD/closures.geojsonl"
  # Below z6, where nothing draws them, only the day of the plan is kept: a
  # point per z5 tile (pipeline/lib/closure-days.ts), in a layer no style names.
  # -r1 keeps tippecanoe from thinning points out of the low zooms.
  line_pass closuredays 4 5 closuredays:"$BUILD/closuredays.geojsonl" -r1
else
  echo "==> no closure features - building without the closure layer"
fi
rm -f "$BANDS" "$TAPERS"

# The stop marks get a pass of their own per tier, and are then joined back in.
#
# They cannot ride along in the pass above. A mark is the map's anchor - the bar
# that says a train stops here, and the thing its name is hung on - so dropping
# one is not a thinning, it is a station gone. But tippecanoe drops points by
# default, and the per-feature `tippecanoe.minzoom` stamp that used to hold the
# tiers apart does not stop it - it causes it. Give a point layer an explicit
# minzoom and tippecanoe (2.49 here) keeps *one feature per tile* of it, at
# every zoom including the maximum, whatever the drop rate is set to. That is
# what emptied this layer: a z11 tile held one mark where it should hold twenty,
# so the map drew a bar at the odd station and named almost none of them.
#
# What does hold is the pair of options a whole pass can carry: `-Z` for the
# zoom the tier starts at, `-r1` for no dot-dropping at all. So build.ts writes
# the marks one file per tier, each pass is gated at its own `-Z`, and tile-join
# stacks them back into the single `stopmarks` layer the style reads.
for marks in "$BUILD"/stopmarks-z*.geojsonl; do
  [[ -s "$marks" ]] || continue
  z="${marks##*stopmarks-z}"
  z="${z%.geojsonl}"
  echo "==> building the stop marks from z$z ($(wc -l < "$marks") marks)"
  tippecanoe \
    -o "$WORK/stopmarks-z$z.pmtiles" --force \
    --minimum-zoom="$z" --maximum-zoom=13 \
    -P \
    --drop-rate=1 \
    --no-tile-size-limit \
    -L stopmarks:"$marks" \
    2>&1 | tail -1
  JOIN+=("$WORK/stopmarks-z$z.pmtiles")
done

for stations in "$BUILD"/stations-z*.geojsonl; do
  [[ -s "$stations" ]] || continue
  z="${stations##*stations-z}"
  z="${z%.geojsonl}"
  tippecanoe \
    -o "$WORK/stations-z$z.pmtiles" --force \
    --minimum-zoom="$z" --maximum-zoom=13 \
    -P --drop-rate=1 --no-tile-size-limit --no-feature-limit \
    -L stations:"$stations" \
    2>&1 | tail -1
  JOIN+=("$WORK/stations-z$z.pmtiles")
done

# -pk here for the same reason as above: the join must not be where a mark that
# survived its own pass is dropped for the sake of a byte count.
echo "==> joining into rail.pmtiles"
tile-join -f -pk -o "$OUT/rail.pmtiles" "${JOIN[@]}" 2>&1 | tail -2
rm -f "${JOIN[@]}"

# Separate bus.pmtiles archive (z10-z13 for bustrunk, z12-z13 for bus, z13 for
# standalone bus-only stops) so rail.pmtiles stays untouched and zero bus bytes
# are fetched below z10.
if [[ -s "$BUILD/bus-routes.geojsonl" ]]; then
  BUS_JOIN=()
  echo "==> building bus route layer, z10-z13 ($(wc -l < "$BUILD/bus-routes.geojsonl") routes)"
  tippecanoe \
    -o "$WORK/bus-routes.pmtiles" --force \
    --minimum-zoom=10 --maximum-zoom=13 \
    --buffer=16 \
    -P \
    --no-feature-limit \
    --no-tile-size-limit \
    --simplification=2 \
    --no-tiny-polygon-reduction \
    --detect-shared-borders \
    --feature-filter-file="$MODE_FILTER" \
    -L routes:"$BUILD/bus-routes.geojsonl" \
    2>&1 | tail -3
  BUS_JOIN+=("$WORK/bus-routes.pmtiles")

  if [[ -s "$BUILD/bus-stops.geojsonl" ]]; then
    echo "==> building standalone bus stops, z13 ($(wc -l < "$BUILD/bus-stops.geojsonl") stops)"
    tippecanoe \
      -o "$WORK/bus-stops.pmtiles" --force \
      --minimum-zoom=13 --maximum-zoom=13 \
      -P \
      --drop-rate=1 \
      --no-tile-size-limit \
      --no-feature-limit \
      -L stopmarks:"$BUILD/bus-stops.geojsonl" \
      2>&1 | tail -1
    BUS_JOIN+=("$WORK/bus-stops.pmtiles")
  fi

  echo "==> joining into bus.pmtiles"
  tile-join -f -pk -o "$OUT/bus.pmtiles" "${BUS_JOIN[@]}" 2>&1 | tail -2
  rm -f "${BUS_JOIN[@]}"
else
  echo "==> no bus route features - building without bus.pmtiles"
fi

echo "==> tiles:"
ls -lh "$OUT"/*.pmtiles | awk '{print "    " $9 "  " $5}'
