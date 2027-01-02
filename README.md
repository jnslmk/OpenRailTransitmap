# <picture><source media="(prefers-color-scheme: dark)" srcset="docs/design/everyline-wordmark-dark.svg"><img src="public/logo.svg" alt="Everyline Maps" width="303" height="105" /></picture>

*Where it runs, and whether it does.* (Formerly Taktlos, and OpenRailTransitmap before that.)

**[Open the map →](https://jnslmk.github.io/OpenRailTransitmap/)**

An interactive map of Germany's passenger rail network, built from OpenStreetMap
data and styled after the **LNVG Niedersachsen *Streckenfahrplan***. Published to
GitHub Pages and rebuilt nightly.

> The reference document is a strictly octilinear schematic. This project is a
> *geographic* map — the geometry stays true to OSM. What carries the reference's
> look across is its palette, its three-step line-weight hierarchy, parallel
> route bundling, station symbology and line-number badges.

## What it does

- **Every passenger mode, individually selectable** — long-distance (ICE/IC/EC),
  regional (RE/RB), S-Bahn, U-Bahn, tram and long-distance coach.
- **Long-distance coach, which OSM does not have.** `route=coach` is two
  relations in the whole of Germany, so the Fernbus network is read from the
  operator's own GTFS instead — 347 lines and 337 stops, drawn on the road
  alignment the operator publishes rather than chorded between stops, dashed
  because it is not a railway, and merged into the same layers as the rail
  network so it selects, searches and filters like any other mode. A coach stop
  within 400 m of a station becomes part of that station rather than a second
  dot beside it. See [`docs/buses-and-routing.md`](docs/buses-and-routing.md).
- **Parallel route bundling.** Lines sharing a corridor draw as adjacent coloured
  bands instead of stacking into one indistinguishable stroke.
- **Stops marked across their lines, not beside them.** A station is a white bar
  laid across the bundle, covering exactly the bands of the lines that call
  there — so where six lines run through Rathenow and one of them stops, the
  mark says which one, and a dot beside the tracks never could. A junction gets
  one bar per corridor, at its own angle. The bar sits on the drawn alignment
  rather than on the station node, which is a building or a car park off to one
  side; **from z16 the map draws the node too**, as a hollow ring, once the
  difference between the two is a fact about the place rather than noise.
  Long-distance stops and the larger Hauptbahnhöfe appear earliest: their mark
  from z6 and their bar by z8, ahead of every other tier, because at national
  scale a dot would only say a station is there and which trains stop is the
  thing worth the pixels.
- **Stops that earn their zoom.** Germany's 20,830 stations are one grey smear
  at national scale, so they are ranked once in the pipeline — long-distance
  calls and the larger Hauptbahnhöfe, then interchanges, then ordinary halts,
  then tram stops — and each rank appears at the zoom there is room for it,
  names one step behind marks. The ranking is written into the tiles by tiling
  each rank in a pass of its own, so a low-zoom tile carries the 400 stops it
  draws rather than the 20,830 it does not.
- **Click a line** to highlight it end-to-end and open a detail panel; **click a
  stop** for every line calling there.
- **Punctuality on the line panel.** How often the line actually departs on
  time over a rolling 12 months, broken down by station, worst first — so
  "RE70 runs at 73%" comes with the fact that it is 39% at Hannover-Linden and
  96% at Bielefeld, where it starts. Reported as a median ("typically 1 min
  late") and a 90th percentile ("1 train in 10 is 10+ min"), never a mean:
  measured over 1.1 M departures the distribution is zero-inflated and
  long-tailed, so its mean sits at the 70th percentile and a bell curve fitted
  to it would put a third of departures at a negative delay. Rail lines use
  Deutsche Bahn's published delay record (CC BY 4.0). Trams, U-Bahn and other
  lines it does not cover are estimated from sampled live delay predictions
  (gtfs.de, CC BY-SA 4.0) and labelled as estimates. See
  [`docs/punctuality.md`](docs/punctuality.md).
- **The next train first.** A station opens on two tabs, **Departures** and
  **Lines & punctuality**. A departure carries its line's on-time share where
  its number names exactly one scored line at that station: the share at this
  station when the record has one, else the whole line's, and the row says
  which. Long-distance trains are numbered by run rather than by line, so their
  scores stay on the lines tab.
- **The line's timetable, day by day.** A second tab on the line panel: pick a
  date, a direction and a departure, and read that run stop by stop - clock
  times, minutes from the stop before, minutes since the start, and any wait of
  three minutes or more. The whole day's departures are listed from any stop on
  the line, with letters marking the runs that end somewhere else. For trains
  running today, delays and cancellations are shown over the plan. Scheduled
  times from [Transitous](https://transitous.org), asked for only when the tab
  is opened; the line, tab and date are all in the link. See
  [`docs/live-data.md`](docs/live-data.md).
- **What is shut today.** Construction closures from DB InfraGO's own
  possession register, drawn as a hazard stripe along the track they actually
  close — routed onto the real alignment rather than chorded between the two
  operating points DB names, which for the longest of them is 125 km of straight
  line across open country. A full closure takes the whole hazard stripe and a
  single-track restriction takes one side of it, leaving the other half dark —
  the mark says which part of the line is out, not merely that something is.
  Full closures and single-track working show from zoom 6, lesser restrictions
  from zoom 10. Off with one checkbox (`?closures=0`). See
  [`docs/closures.md`](docs/closures.md).
- **How long it runs, at a glance.** A possession that shuts a line for a
  weekend and one that shuts it until December are not the same fact, and the
  overlay used to draw them identically. The stripe now carries its length as
  weight — days, weeks, months — so the long programmes stand out from the
  weekend noise at national zoom, and the panel says how much of one is left:
  "4 months · 3 months left", over a bar measured against the day the tiles
  describe.
- **Current disruptions**, from the same source, read live through a small proxy
  and drawn on the affected track with their cause and expected end. See
  [`docs/disruptions.md`](docs/disruptions.md).
- **Live Braunschweig trams.** Where Transitous has a tram only as planned, the
  same proxy supplies [VBN](https://www.vbn.de)'s delays
  ([CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)) and the map
  estimates the position from them.
- **A closure history, because nobody else keeps one.** strecken.info serves the
  plan as it stands and nothing before it, so the archive is ours:
  `data/closure-log/` is appended to daily and records a possession
  entering the plan, its dates moving, and its withdrawal. The panel reads it
  back move by move — "2 Oct → 15 Nov, 44 days later", twice, "71 days longer
  than first planned" — and the stretch past the end date it was *first* given
  is hatched onto the bar. No snapshot of the current plan can tell you that.
- **A journey planner with a bike in it.** The default sidebar tab: enter where you
  are and where you are going, and get itineraries over rail, bus, coach and
  ferry — with one control that is the point of the whole thing, *how far will
  you ride at each end?* Slide it from "no bike" to 90 minutes and the answer
  changes from the station down the road to any station in the county.
  Typing a city name or its beginning highlights its main railway station
  (for example, `Braunsch` offers Braunschweig Hbf), when one is available;
  specific station names and addresses retain their own matches. Focusing an
  empty From or To field offers current location, picking a point on the map,
  and browser-local recent trips and places (clearable anytime) below both
  fields so the destination stays visible. Right-clicking (desktop) or holding
  (touch) any point on the map drops an adjustable pin with **From here** and
  **To here**. Up/Down arrows
  move the highlighted suggestion, and Enter selects it directly—even if the
  search is still loading. The selected field stays focused after Enter, so
  typing can continue without clicking it again. On a phone, choosing the second
  place instead puts the keyboard away and folds the form, so the journeys show
  under the map at once.
  Journeys are listed closed, each with its own bar that gives every leg its
  share of the journey, so a wait shows as a gap. Each row says how long there is to change and, where punctuality data
  covers it, the chance of catching every change or how often a direct service
  is on time. A journey that leaves on another day than the one searched says
  which. An open journey reads route first, then reliability and price. **If you
  miss it**, on a change, asks for the next connection from there, naming the
  stop when it boards elsewhere; it is one request, sent only when pressed. No
  catch chance is shown once live times differ from the planned ones it is
  worked out on. For regional and S-Bahn trains in the next hour, a journey also
  says how late we expect them to be, marked as our own estimate and never in place of
  Deutsche Bahn's times ([how it is worked out](docs/research/delay-propagation.md)).
  Ordinary searches reuse identical queries for two minutes after a successful
  response, with at most 24 cached results. **Refresh routes** explicitly asks
  for new journeys even within that window, including after empty results or an
  error; it works by keyboard and touch. Cache expiry never polls or changes
  displayed journeys by itself.
  The chosen journey uses distinct colour-blind-friendly leg colours shared by
  map strokes, numbered sidebar badges, and the timeline—not official route
  colours. Bike and walk legs stay dashed with white route casing. In Plan,
  background routes are quieter and network station marks are hidden; Explore
  or clearing the journey restores the filtered network. Actual transit changes
  have larger numbered white markers and persistent station labels, with the
  time to change and both platforms under the name where published. A walk
  between trains is one change, not two; access/egress is not a train change.
  Select a sidebar leg to highlight it, or a numbered change to zoom to its
  walking connection and read arrival/departure times and platforms when given.
  These controls work by keyboard and touch; map movement honors reduced motion.
  Up to three other journeys are drawn in grey, each with a boxed label giving
  its changes, duration and departure; press one to choose it. A label with no
  room in the current view is left out, and the list still has that journey.
  Pointing at a row (or tabbing to it) draws its route on the map, and pointing
  at an alternative on the map marks its row.
  Changes and connection zoom still work without supplied route geometry, using
  station positions; missing route geometry is not invented. Bike carriage is
  reported honestly: German feeds mostly do not publish it, and the panel says
  so rather than inventing a refusal. A plan is a link, itinerary and all. Runs on the
  [Transitous](https://transitous.org) MOTIS API; see
  [`docs/buses-and-routing.md`](docs/buses-and-routing.md).
- **Unified search, mode and operator filters**, and deep-linkable URLs that
  restore position, filters and selection. The top search covers stations,
  lines, and debounced Transitous place/address results, with a **Go** button
  on stations and places to jump straight to directions.
  Selecting a connection hides stops it does not serve; clearing the selection
  restores them, respecting the active mode filters.
- **A legend of what is actually on screen.** Only modes with lines in the
  current view get a row, and the number beside each is how many of them are in
  view — not a national total that says nothing about where you are looking.
  Switching a mode off hides its lines *and* its stops, and keeps its row so it
  can come back. A row you have just ticked is held open until you move the map,
  even where that mode runs nowhere near the view — a toggle that deleted the
  row it was made on could not be undone.
- **Who runs it, one operator at a time.** The operator filter is a master
  switch over a list of checkboxes rather than a drop-down that could only ever
  hold one name: all on to begin with, all off in a click, and any mixture in
  between. Like the legend it is scoped to the view — the couple of dozen
  companies whose lines are on the screen, not the three hundred that run
  something somewhere in the country — with the number of lines each has in
  view beside it. An operator you switch off keeps its row *and* its count, so
  the click can be undone and the number tells you what undoing it would put
  back. The choice is part of the URL: `?op=` for just these operators,
  `?opoff=` for everything but. Most rows carry the company's own mark beside
  the name — 227 of the 293 operators in the data, covering 93% of the lines —
  matched to Wikidata and drawn from public-domain files on Wikimedia Commons.
  The matching is a committed manifest rather than a build-time guess, so which
  company each operator was taken to be arrives as a reviewable diff and is
  corrected by hand in `data/logo-overrides.yaml`; see
  [`pipeline/logos.ts`](pipeline/logos.ts).
- **Full-screen map and a contextual inspector.** At widths of 1200px and above,
  browse and plan stay left while selected line, station or closure evidence
  opens in a separate right inspector. Compact desktop (821–1199px) uses one
  collapsible 320px left drawer: selection replaces browse or plan, leaving the
  map interactive and undimmed by any backdrop. On phones (up to 820px), the map
  sits above one sheet: its handle peeks the workspace, Expand opens it for
  reading, and selected evidence takes the same sheet slot. Back restores
  search, filters, disclosures, planner input, scroll and visible focus.
  The rail's right edge drags to resize it, and all the way left to hide it; on
  phones, dragging the sheet down past its peek hides it. Hiding and reopening
  the chrome keeps the selection and its map highlight.
  Panel visibility and phone sheet size are URL state (`?ui=map`, `?ui=peek`,
  `?ui=expanded`).
- **Own location**, with an accuracy circle and continuous tracking, and a
  compass, shown while the map is turned, that puts it back to north after an
  accidental twist. On touch phones, zoom buttons are under **Map layers**.
- **A minimal OpenFreeMap vector basemap underneath**, tuned to the light-grey
  ground so the rail bands dominate, with classic dashed railway tracks beneath
  the routes and muted street names at high zoom (so a tram stop can be placed
  on an actual street). Place, POI, and station labels are omitted from the
  basemap so they never duplicate the overlay. The interface is English;
  station and line names stay as OSM has them, in German.
- **Clear city labels at regional zooms**, drawn above the railway bands with
  dark type and white halos. Population thresholds favour larger cities when
  zoomed out; collision handling avoids crowded names. These geographic labels
  fade out by z12, leaving station names and the detailed basemap. City centres
  and populations come from the same OSM extract, rebuilt into the self-hosted
  `places.geojson` alongside the network.

## How it is built

```
config/regions.yaml        one value switches the whole pipeline's region
pipeline/
  fetch.sh                 download the Geofabrik extract
  extract.sh               osmium -> route relations, ways, stations
  closure-log.sh           the history log's own branch, read and written
  closures.ts              DB InfraGO possessions + the history log
  delay-propagation/       how delays spread, and the late-train model (Python)
  delay-model.sh           that model's own branch and data, read and written
  take-late-model.ts       the newest such model into the site, if the app can read it
  coach.ts                 long-distance coach from the operators' GTFS
  logos.ts                 operator marks from Wikidata / Wikimedia Commons
  lib/railpath.ts          route a closure onto the track it closes
  lib/orient.ts            agree which way a corridor's chains run
  lib/stopmarks.ts         lay a stop's mark across the bands that call there
  build.ts                 stitch routes, bundle corridors, snap stops
  fonts.ts                 self-hosted MapLibre glyphs (no font CDN)
  tiles.sh                 tippecanoe -> rail.pmtiles
  publish.ts               committed data -> public/, scores split by line
shared/lnvg.ts             design tokens read out of the reference PDF
src/stopmarks.ts           the stop bars, encoded as distance fields for MapLibre
src/                       MapLibre app (style, state, UI, controls, strings)
  live.ts                  every live request, to Transitous and to Deutsche Bahn
  routing.ts               journeys from Transitous
  iris.ts / db-live.ts     DB's station timetables, and laying them over the rest
  delay-estimate.ts        how late a journey's trains will be, by likely-late.ts
  planner.ts               the Plan tab
```

The IBM Plex Sans fonts and their OFL licence are vendored: static TTFs for the
map glyphs in `pipeline/fonts/`, from [IBM/plex](https://github.com/IBM/plex/tree/bc6a7e4b37634eb79785d59781893db63ee3edcb/packages/plex-sans),
and WOFF2 files for the interface in `src/fonts/`, from the
[`@ibm/plex-sans`](https://www.npmjs.com/package/@ibm/plex-sans) 2.0.0 package.
To refresh them, replace the files and licences, remove the cached glyphs with
`rm -rf public/fonts`, then run `npm run build:fonts`.

### Region switching

`config/regions.yaml` selects the extract. Germany (4.5 GB) is the deployed
default: extraction takes a few minutes, and so does the data build unless its
merged tracks are cached (see [`docs/performance.md`](docs/performance.md)).
Niedersachsen (479 MB) runs in about a minute and is what makes style iteration
bearable. Same code either way, and `REGION=niedersachsen` overrides the file
for a one-off run.

```yaml
active: germany   # or: niedersachsen
```

### Route stitching and bundling

Route geometry cannot be exported directly — osmium only builds geometry for
multipolygon and boundary relations — so `extract.sh` writes route
relations to OPL (tags plus member way ids) and all railway ways to GeoJSON. `build.ts` stitches them, flipping ways where needed so a corridor keeps
a consistent direction.

OSM maps every track as its own way, so lines that travel together are often
mapped on different ways: the two directions of a double-track line, or a dozen
platform tracks through a station. Bundling by way id would give one bundle per
track, stacked on top of each other and changing at every switch. So
`pipeline/lib/corridor.ts` first conflates the tracks into one shared graph per
corridor (heavy rail within 100 m, street track within 18 m, running the same
way), maps every line onto it, folds together paths that run side by side,
collapses junctions less than 350 m apart (50 m on streets) into one, and smooths
the result. Where a line moves from one alignment to another, the two are joined
there.

Bundling then falls out of the corridor graph: stretches carrying an identical
set of lines form one segment, and each line gets a perpendicular offset
ordinal — its rank among the lines actually on that segment, centred so the
bundle straddles its alignment.

Ranking per segment is a deliberate choice over ranking once per corridor and
letting a line hold that slot for the corridor's length. The corridor-wide
version moves less, but it reserves a band for every line in the corridor's
union, including the ones absent from the stretch being drawn — so a bundle
draws wider than the lines on it, with visible gaps where nothing runs and a
centre that has drifted off the alignment. A reserved band is invisible, so
nothing on screen explains either. Per-segment ranking spends the difference on
movement instead, and movement can be drawn: where membership changes, the line
ramps into its new band (below) rather than jumping to it.

An ordinal is only a *side* once the chains carrying it agree which way they
run, though, because `line-offset` is signed against a feature's own direction
of travel and the stitcher seeds each chain from whichever way it met first.
So before any slot is assigned, chain ends that meet and carry straight on are
made to agree — a parity problem over the chains, solved with a union-find that
carries a bit. Without it a corridor mirrored at every seam where the stitching
direction happened to flip: each line stepped across to the band opposite, and
the taper below dutifully ramped it there, drawing the seam as a bundle-wide
braid. That was 43 of 44 slot changes on a Braunschweig-area extract, and the
staircases they forced were half of all route features.

Every slot change is then drawn as a taper: L/2 metres trimmed off the line's
chain either side of the junction and the gap filled with short
constant-offset features stepping across, because `line-offset` is constant
along a feature and its rendered spread is zoom-dependent, so a diagonal baked
into the coordinates at one zoom is wrong at every other. L scales with how far
the line is moving and is then fitted to what those two chains can actually
spare — a ramp that does not fit is shortened, not skipped, since a skipped
ramp is exactly the sideways jump the taper exists to remove.

`build.ts` gathers the stitched chains, per-segment slots, and line modes;
`resolveTapers` in `pipeline/lib/taper.ts` owns the junction pairing,
orientation, and trim-collision decisions and returns staircase geometry,
per-chain trims, and diagnostics for the pipeline to emit and log.

Each taper can trim at most 40% from one end of a chain, so tapers at both
ends consume at most 80%; the resolver still retains and reports its
trim-collision guard as a backstop.

Directional variants (`A → B` and `B → A`) are collapsed into one logical line
keyed on `mode | network | ref`.

Because the offset is applied at draw time, the tiles have to be cut with room
for it. MapLibre clips each tile's lines to the tile's own square and only then
moves them sideways, so a band whose slot carries it over the edge is cut there
and the next tile — which does not hold that geometry — draws nothing in its
place: on a corridor crossing an edge at a shallow angle, the line vanishes from
the crossing until the track itself is clear of the edge by the whole offset,
several hundred metres of it, ending in a round cap in open country. So `build.ts`
measures the widest slot it emitted and writes the `--buffer` that covers it —
one buffer unit is 2 px of a tile drawn at its own zoom — and `tiles.sh` cuts
the tiles to that. Germany's busiest corridor carries 23 lines, whose outermost
band reaches 78 px, so the national build cuts at 40 against the default 5; a
Niedersachsen build fans less and pays less. `pipeline/tiles.test.ts` holds the
two ends of that arithmetic together. It is the one real cost of drawing the
bundle at render time rather than baking it in: on a Braunschweig-area extract
the archive grew by a fifth.

`tiles.sh` also shapes what the browser has to parse. Junction tapers go into a
`tapers` source layer that no style layer draws — the app reads them back and
curves them itself — and up to z8 the attributes only the line badges read are
left out so that matching features merge (`TILE_COARSE_MAXZOOM=3` turns that
off). The app expects the `tapers` layer, so tiles built before it need
rebuilding with `npm run build:tiles`.

### Station matching

PTv2 relations reference `public_transport=stop_position` nodes rather than the
`railway=station` node, so stop members are snapped to the nearest station within
300 m using a grid index. This lifted station coverage from 11 to 1,264 of 1,748
stations on the Niedersachsen extract, and yields 16,865 of 20,830 nationally.

### Station marks

Knowing *that* a station is served is not the same as knowing *which* of the six
bands running past it stop there, and that is the question a stop symbol exists
to answer. So each station gets a bar per corridor it is served from, spanning
the run of band ordinals belonging to the lines that call — the same centred
ordinals `build.ts` gives the route features, so the two agree without anything
having to be measured in pixels. Lines that run through without stopping leave a
gap, and the gap splits the bar in two.

Corridors that merely *change composition* at a station — a line terminating, a
branch peeling off — are two bundles on one alignment, and their two bars are
merged back into one: same heading, and anchors that differ along the corridor
rather than across it. Two alignments genuinely running side by side, an S-Bahn
beside its mainline, differ *across* and stay two bars.

Drawing it is one trick. MapLibre multiplies `icon-offset` by `icon-size` and
rotates it with `icon-rotate`, so setting `icon-size` to exactly the factor the
bundle spread uses at that zoom makes an offset of `mid × pitch` land on the band
that ordinal names, at every zoom, with neither expression knowing about the
other. The bar itself is a signed-distance image per span, added on demand — of
MapLibre's point primitives only a symbol can be a bar of arbitrary length at an
arbitrary angle measured in pixels. Its fill and outline are antialiased by
MapLibre at the displayed size, avoiding the jagged edges of a supersampled
bitmap shrunk without mipmaps. The price is that the bar's *thickness*
scales with the spread too, which is why below z11 — where the spread
deliberately collapses so national-scale bundles read as one trunk — the marks
are plain dots on the same anchors, and the bars fade in over the changeover.

### Which stops show at which zoom

Ranked in `shared/lnvg.ts` and written into the tiles a rank at a time — each
gets a tiling pass of its own, gated at its own minimum zoom — so a rank is not
merely hidden below its zoom, it is not carried there:

| rank | what it is | mark | name |
| --- | --- | --- | --- |
| 0 | a long-distance call, or an Hbf with three or more lines | z6 | z8 |
| 1 | an interchange: 3+ lines, more than one mode, or an Hbf — and a coach stop of its own, which is an intercity point and one of a few hundred | z9 | z10 |
| 2 | every other heavy-rail, S-Bahn and U-Bahn halt | z11 | z12 |
| 3 | tram-only stops | z12 | z13.5 |

Built from what the map already knows — the lines calling, and the name. The one
name test that earns its place is Hbf: a German Hauptbahnhof is its town's
principal station by definition, and a two-line Hbf is still the stop a regional
view should show before the halt one street over. Passenger figures would be the
better signal, and no open source publishes them for all 5,400 German stations.

Coach stops keep the quieter of the two name colours whatever rank they land on,
and they are the one kind of stop still marked on their own node: a coach line is
a GTFS shape rather than one of the bundles the bars are measured on, so there is
no corridor to lay a bar across.

### Colours

OSM `colour` is used **verbatim** where tagged, so Hamburg and Berlin S-Bahn and
every U-Bahn look locally correct. Untagged lines — most RE/RB — get a
deterministic colour hashed on `network` + `ref` from the reference palette, so a
line keeps its colour across nightly rebuilds. Long-distance stays red as one
family. `data/overrides.yaml` overrides either.

Nationally, 55% of lines carry an OSM `colour` (43% on the Niedersachsen extract).

## Running it locally

For the [design system](DESIGN.md), open [the interactive guide](docs/design/index.html)
directly in a browser. It uses the app's shared CSS and sample data, so you can
try the controls and compare logo proposals without building the map.

```bash
sudo apt-get install -y osmium-tool tippecanoe
npm ci

bash pipeline/fetch.sh          # download the extract
bash pipeline/extract.sh        # osmium filtering
npx tsx pipeline/closures.ts    # today's construction closures (optional)
npx tsx pipeline/coach.ts       # long-distance coach network (optional)
npx tsx pipeline/build.ts       # routes, bundling, stations
npx tsx pipeline/fonts.ts       # glyphs (cached after the first run)
npx tsx pipeline/logos.ts       # operator marks named by the manifest (optional)
bash pipeline/tiles.sh          # PMTiles
npm run publish:data            # committed data -> public/

npm run dev                     # http://localhost:5173
```

`npm run lint` (ESLint) and `npm run format` (Prettier) check and fix the
TypeScript; CI runs both, plus `format:check`, on every push and PR.
[`prek`](https://github.com/j178/prek) runs the same two on staged files before
each commit - `prek install` wires it into `.git/hooks` once per checkout.

The dev server draws the current zoom in the bottom-left corner of the map, to
two decimals — the map is a stack of zoom thresholds (`STOP_TIERS` in
[`shared/lnvg.ts`](shared/lnvg.ts), the dot-to-bar changeover and the closure
tiers in [`src/style.ts`](src/style.ts)) and several of them are fractional, so
tuning one means seeing which side of it the view is on. A built site shows the
same readout when it is opened with `?debug`.

Punctuality is refreshed separately, because its upstream files change monthly
rather than nightly and a pass costs ~0.9 GB of range requests:

```bash
npm run build:train-lines       # once per timetable year; commit data/train-lines.json
npm run build:punctuality       # ~15 min; commit the data/punctuality.json it writes
PUNCTUALITY_MONTHS=1 npm run build:punctuality   # one month, for development
npm run build:long-distance-stations             # afterwards; commit data/long-distance-stations.json
npm run build:punctuality-local # hours, ~60 GB; commit data/punctuality-local.json
```

The operator marks are matched separately, and by hand, because matching a
free-text OSM `operator` tag to a company is a guess that deserves a reviewer:
the resolver rewrites `data/operator-logos.json`, and the diff says which
company each operator was taken to be. Run it when the operator set has moved,
and correct what it got wrong in `data/logo-overrides.yaml`:

```bash
npm run resolve:logos           # ~4 min of paced Wikidata calls; commit the manifest
npm run build:logos             # download what the manifest names into public/logos/
```

The closure log is refreshed on its own daily schedule rather than with the map,
because a day missed is a day of the plan gone for good — see
[`.github/workflows/closures.yml`](.github/workflows/closures.yml). It has
`contents: write`, and it writes only the log, on a
branch of its own (`closure-log`) because `main` takes pull requests only:

```bash
npm run pull:closure-log        # bring data/closure-log/ up to that branch
npm run log:closures            # append today's changes to data/closure-log/
```

## Checking the deployed map

`e2e/` drives a real browser against a real deployment — the published site by
default — and covers the legend, which is the fiddliest part of the interface
because it is scoped to the view. It has its own `package.json` so the nightly
build never installs a browser to build tiles.

```bash
npm --prefix e2e install
npx playwright install chromium     # once, unless a browser is already present

node e2e/legend.mjs                                # https://jnslmk.github.io/OpenRailTransitmap/
node e2e/legend.mjs --url http://127.0.0.1:5173/   # a local dev server
node e2e/legend.mjs --headed                       # watch it run
node e2e/legend.mjs --url http://127.0.0.1:5173/ --case "tram badges" \
  --proof-dir /tmp/legend-proof                       # focused check with screenshots

node e2e/planner.mjs                               # the journey planner
```

`planner.mjs` is a live conversation with Transitous, so it pins down what must
hold whatever the timetable returns — that a place resolves, that the itinerary
is drawn on the map, that the bike slider reaches the request and that a link
restores the whole plan — rather than any particular journey.

A local run needs tiles, which the pipeline builds; the quickest way to get
them without running it is to copy the deployed ones into `public/`.

Run `node e2e/fare.mjs` to check the four automatic fare cases with local map
data. The runner starts Vite with a fixture endpoint. Playwright supplies the
basemap and fare responses. If you run those cases against your own Vite server,
start it with `VITE_RAIL_FARE_QUOTES_URL=/fare-quotes`.

The icon-edge regression runs against a local Vite server, without tiles or
external requests: `node e2e/stopmarks.mjs http://127.0.0.1:5173/`. It compares
small, fractional-size and enlarged bars at four angles with an area-averaged
reference. Set `PLAYWRIGHT_CHROMIUM` to use an existing Chromium executable.

The regional-city regression checks Hannover, Hildesheim, Göttingen and Kassel
in the real map, then zooms in to verify that station labels take over:
`node e2e/cities.mjs http://127.0.0.1:5173/`. It needs generated tiles, fonts and
`public/places.geojson`; the normal extraction/data build generates the latter.
It also supports `PLAYWRIGHT_CHROMIUM`.

## What is committed

`data/lines.json` — a small, diffable registry of every line with its colour,
mode, operator and stop count — plus `data/overrides.yaml`,
`data/line-stations.json` (each line's stations, the key the punctuality join
needs), `data/train-lines.json` (which line each long-distance train runs as),
and `data/punctuality.json` and `data/punctuality-local.json` (the scores
themselves). All but the registry are
committed because the build runs with `contents: read` and cannot push, so
anything it computed would be thrown away; a human refreshes them and commits
the diff.

Two jobs in CI may write, each to a branch of its own; the copy on `main` is
what that branch started from. `data/likely-late.json`, which says how likely a
train is to be late, is trained again twice a week on the `delay-model` branch
([`pipeline/delay-propagation/`](pipeline/delay-propagation/README.md)). Every
build of the site takes the newest one from there.

`data/closure-log/` is the other, on the `closure-log` branch. It is append-only and it is the archive: 4.6 MB seeded in
August 2026, 39 MB by December, one file per month. The closures the map *draws* are not committed at all —
they change daily, they ride in the tiles, and the build reads them fresh.

Tiles, glyphs and the extract are built in CI and shipped as the Pages artifact,
so the repository does not grow by tens of megabytes a night.

## Roadmap

Phases 1–3 (pipeline, style, interactions, scale-up) are the map itself.

**Phase 4 is a bike + train journey planner** — enter A and B, get itineraries
with a bike/train time split you can bias with a slider, "cycle an hour, take the
train an hour". It is **built**: see the feature list above, and
[`docs/buses-and-routing.md`](docs/buses-and-routing.md) §11 for the design and
the two places the API says something it does not mean.

What is left of Phase 4 is local bus *on the map*. The planner already routes
over it — that comes free with the feed — but drawing it is a different
proposition: 16,462 `route=bus` relations in Niedersachsen alone against 878 rail
ones, and 129,506 bus stops against 20,830 rail stations nationally. Which of
them belong on a rail map is a question the planner's own usage is better placed
to answer than a tag heuristic, so it waits.

That backend was validated up front — see
[`docs/spike-transitous.md`](docs/spike-transitous.md). Two findings worth
knowing: hour-long bike legs work fine on the public instance, so no self-hosted
routing engine is needed; but `requireBikeTransport` cannot be the default,
because most German GTFS feeds omit `bikes_allowed` and requiring it silently
returns zero regional journeys.

**Buses come with it.** MOTIS routes on the DELFI GTFS aggregate, so a plan
already returns local and regional bus legs — measured, a village near Rethem to
Hannover Hbf comes back as `bike 19 → bus 510 → RB38 → bike 4` with no pipeline
change at all. Drawing buses on the map is the separate, much larger question:
eighteen `route=bus` relations for every rail one in Niedersachsen alone. The
design for both, and for a Google-Maps-shaped planner that stays inside this map
instead of taking it over, is in
[`docs/buses-and-routing.md`](docs/buses-and-routing.md).

## Attribution and licensing

Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors,
licensed under the **ODbL**. The vector basemap uses
[OpenFreeMap](https://openfreemap.org/) tiles ([OpenMapTiles](https://openmaptiles.org/)
schema).
The map keeps its OSM credit visible in a quiet bottom-right text strip. Its
keyboard-accessible **Credits** disclosure lists other map sources without
covering the map on load, including in map-only view. The sidebar credits
Transitous for journey routing.

Live data for trains in Germany comes first from **Deutsche Bahn**'s public
station timetables ([IRIS](https://iris.noncd.db.de)): platforms and platform
changes, expected times, cancellations and the reason for them. Journeys and the
station departures appear with Transitous's data at once, and DB's is laid over
it when it arrives. A train is matched by its number and planned minute, plus
its line or a stop on the way; without a number, line, minute and direction must
fit one train only. Anything unmatched, and everything if DB does not answer,
stays as Transitous has it. So do trams, U-Bahn, buses, coaches and trains
abroad. DB publishes less than a day ahead, so a later train is marked "Usually
pl." with the platform it has at that time on the published day. `npm run test:db`
checks the endpoint itself; it needs the network and is not part of
`npm test`. See [`docs/live-data.md`](docs/live-data.md).

Construction closures come from **DB InfraGO**'s
[strecken.info](https://strecken-info.de), the infrastructure manager's own
public possession register. It is published as information rather than under an
open licence, so it is credited in the sidebar and in the map's attribution
control whenever a closure is on screen, and the feed itself is not
redistributed — only the change log described above.

Long-distance coach comes from **FlixBus**'s own GTFS feed, published by
FlixMobility Tech GmbH. Like the possession register it carries no licence — the
Transitous feed registry records one for BlaBlaCar and Optima and none for this
one — so it gets the same handling: the feed is not redistributed, only the
lines derived from it are drawn, and FlixMobility is credited in the sidebar and
in the map's attribution control whenever a coach line is in view.

Punctuality is derived from Deutsche Bahn's published delay record via the
[`piebro/deutsche-bahn-data`](https://huggingface.co/datasets/piebro/deutsche-bahn-data)
dataset, licensed **CC BY 4.0** — attributed to Deutsche Bahn in the sidebar and
in the map's own attribution control whenever a score is on screen. The
long-distance join also uses [gtfs.de](https://gtfs.de/) timetables (DELFI
e.V., CC BY 4.0).

The estimates in `data/punctuality-local.json` are derived from gtfs.de's
[GTFS-Realtime feed](https://gtfs.de/de/realtime/), archived by
[mirror.traines.eu](https://mirror.traines.eu/). That feed is **CC BY-SA 4.0**,
so this one data file is shared under CC BY-SA 4.0 too. It is kept separate from
the recorded scores for that reason.

Labels are set in IBM Plex Sans (SIL Open Font License) in place of the
reference document's proprietary DB Sans. This project is not affiliated with
LNVG or Deutsche Bahn; the reference document is used only as a design study.

Code is MIT licensed.
