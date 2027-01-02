---
name: Everyline Maps
description: A compact, geographic railway workbench for browsing the network and inspecting service evidence.
colors:
  ground: "#f2f2f2"
  grey: "#dadad9"
  ink: "#1a1a1a"
  muted: "#6b6b6b"
  accent: "#014895"
  panel: "#fff"
  bike-colour: "#3b5266"
  delay-punctual: "hsl(120 72% 33%)"
  delay-slight: "hsl(88 65% 33%)"
  delay-late: "hsl(36 88% 37%)"
  delay-severe: "hsl(4 75% 44%)"
  cancelled-dark: "#666666"
  cancelled-light: "#949494"
typography:
  body:
    fontFamily: "'IBM Plex Sans', system-ui, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "14px"
  control:
    fontSize: "13px"
    fontWeight: 500
  support:
    fontSize: "12px"
  badge:
    fontSize: "11px"
  heading:
    fontSize: "16px"
  title:
    fontSize: "18px"
  percentage:
    fontSize: "26px"
rounded:
  band: "2px"
  badge: "3px"
  sm: "4px"
  md: "6px"
  pill: "999px"
spacing:
  sm: "4px"
  md: "8px"
  lg: "12px"
components:
  panel:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.md}"
    padding: "12px"
  input:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    padding: "7px 10px"
  chip:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "4px 10px"
  chip-selected:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.panel}"
    rounded: "{rounded.pill}"
    padding: "4px 10px"
  tab-active:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    padding: "7px 10px"
---

# Design System: Everyline Maps

## Overview

Open the [interactive guide](docs/design/index.html) locally to try the controls
and compare the proposed identities. The guide reads the same
[CSS tokens and components](src/design-system.css) as the map. The folded
sections about Taktlos and other names are earlier sketches. The app uses the Everyline Maps
wordmark in `public/logo.svg` and its Y as the icon. `docs/design/everyline-icon.svg`
is the icon at full size and the source of the `pwa-*.png` files. `public/favicon.svg`
is a simpler drawing for 16px, with lighter colours for dark browser tabs.

In the wordmark and icon, a connector only joins lines of different colours. Do
not use one inside a single line.

The wordmark is 202 by 70px, which also fits the narrowest rail. The offline page
carries its own inline copy, because it has to load without the network. On dark
backgrounds, use `docs/design/everyline-wordmark-dark.svg`, as the README does.

The app loads the system through [styles.css](src/styles.css). Keep reusable
controls and their touch and focus states in the shared file. Keep map layout,
sheet behaviour and overrides such as `.map-search .search` in the app file.
Update the frontmatter here alongside changes to the shared values.

**Creative North Star: "The Railway Workbench"**

Everyline Maps is an information-dense, light railway workbench: a geographic map remains the working surface while compact controls and evidence panels make the network legible. Its incumbent LNVG-inspired character is practical rather than ornamental—light-grey ground, white working surfaces, a restrained blue interface accent, and workhorse sans typography sit beside the many route colours required by the map itself. The product preserves geographic route geometry and railway marks rather than turning the network into a schematic.

Desktop Plan uses a floating white planner card over the full map. Selected evidence takes the same slot while Plan is active. Explore keeps the full map under a floating inspector on the right at widths of 1200px and above or on the left on compact desktop (821–1199px). On phones (up to 820px), Plan and selected evidence share a contextual bottom sheet with peek, working, and expanded reading modes.

**Key Characteristics:**
- Map-first and geographically grounded.
- Compact, workhorse controls; information before decoration.
- Neutral application chrome alongside data-driven railway colours.
- One active compact-desktop card or phone content sheet, with visible access to map controls.

## Colors

The chrome palette is light and restrained; route and operator colours remain data marks, not extra interface accents.

### Primary
- **Railway Blue Accent** ({colors.accent}): Interface links, selected controls, focus outlines, and location affordances.

### Neutral
- **Light Map Ground** ({colors.ground}): The page and exposed workspace ground behind map and controls.
- **Divider Grey** ({colors.grey}): Panel edges, separators, inactive tab bed, and quiet controls.
- **Ink** ({colors.ink}): Primary text and high-contrast marks.
- **Muted Text** ({colors.muted}): Secondary labels, supporting copy, and inactive navigation.
- **White Panel** ({colors.panel}): Cards, inputs, active tabs, and panel surfaces.

Use `--ink` for text and `--muted` for secondary text on white or map ground.
Reserve `--grey` for separators and control surfaces. Use `--bike-colour` for
cycling legs. A route badge gets its own contrasting text and background from
the service palette.

Use the four `--delay-*` colours in order for departures on the minute,
1–5 minutes late, 6–15 minutes late and 16 or more minutes late. Use
`--cancelled-dark` and `--cancelled-light` for the diagonal hatch. Keep the
hatch visible at small sizes so a cancellation has a distinct texture.

**The Chrome-Not-Route Rule.** Use the blue accent for interface state and focus; line, operator, punctuality, and construction colours communicate their own map or evidence data and are not a general-purpose UI palette.

## Typography

**Display Font:** None; the interface has no display-headline role.
**Body Font:** IBM Plex Sans, with system, Apple, Segoe UI, and sans-serif fallbacks.
**Label/Mono Font:** No distinct label or mono family is established.

**Character:** One compact sans family supports a workmanlike, scan-friendly interface. Body text is 14px; smaller supporting labels and uppercase section labels create hierarchy without introducing a separate display voice.

### Hierarchy
- **Title** (500, 18px): The main workspace heading, where present.
- **Section label** (regular, 12px, 0.06em letter spacing, uppercase): Quiet panel section headings.
- **Body** (regular, 14px): Default controls, rows, and readable content.
- **Supporting text** (regular, 12px): Subtitles, metadata, and secondary labels; muted unless it is an interactive link or evidence highlight.

**The Workhorse Type Rule.** Keep hierarchy compact and functional; do not add a display face or oversized marketing headline to this map workspace.

## Layout

Explore opens with a full-width map and **Lines in view** collapsed. On desktop, **Plan** opens a 288px floating card by default, with a 10px left inset and a separate **Explore map** control above it. Selecting evidence in Plan replaces the contents of that slot. The card fits its content up to the available viewport height. Longer results and evidence scroll within the card. Journey fits reserve room for the visible card and map controls. In short landscape windows Explore keeps a floating inspector and Plan uses a left drawer. On phones, Plan and evidence share a content slot below the map, with shared controls for peek, working, and expanded reading modes. Map-only viewing folds away the chrome and retains the selection and its highlight.

When a left panel is open on desktop (the Plan card or the compact Explore card), its right edge is a drag handle (a separator with a small grip): dragging sets the panel width between 260px and 560px, with a tighter limit as the window narrows. Dragging most of the way shut collapses to map-only. In map-only mode the grip stays at the window's left edge to drag chrome back; double-click or Enter toggles, and the arrow, Home and End keys resize and collapse. The chosen width is remembered per browser, not shared in the URL. On phones the sheet handle plays this part whenever a sheet is active or in map-only mode: a centered grabber with no Minimize label or Expand button drags smoothly to any height without snapping to fixed positions, collapsing when dragged below the floor (and hiding to map-only when swiped down again from peek); ArrowUp, ArrowDown, Home and End resize and collapse it. At peek the handle names what it holds: the line's badge and name, the station, or the trip as From → To.

Shared URLs retain a line selection only while that line exists in the loaded registry and remains visible under the URL's mode and operator filters. On restore or a filter change, an unknown or filtered-out selection is removed from both the view and its URL so the network returns to normal emphasis and station visibility.

Keep layer controls and the collapsed view-scoped **Lines in view** disclosure in the collapsible **Map layers** control during exploring, planning and selection. In desktop Plan, anchor **Map layers** at the top right, level with **Explore map**. It opens downwards and stays clear of the planner as it resizes. The legend scrolls independently and opens over the phone sheet without changing its size. In the inspector, keep the selection identity/header fixed and let evidence scroll. The mobile sheet controls remain visible between map and content when a sheet is active; scrolling belongs to the active panel, not the page. Preserve comfortable touch targets on coarse pointers and allow long evidence to scroll within its panel.

In desktop Explore, keep **Map layers** at the bottom left and navigation at the bottom right, both 10px from the map edges. Map attribution sits along the bottom just left of navigation over a soft feathered translucent backing. Short map views stack navigation above attribution. The linked OpenStreetMap credit is always visible (shortened to `© OpenStreetMap` on phones); a native **Credits** disclosure opens other map-source links, build metadata, and the source repository link above the strip. It remains accessible in map-only view, stays above the phone sheet, and gives touch links comfortable 44px-high targets extending upward from the bottom edge. The Plan workspace groups live train data, journey planning, licences and build metadata in the **Sources & info** disclosure. Departure attribution sits above it, and Transitous is credited on the map while live vehicles are visible or after routing results have been shown.

At regional zooms, larger cities are geographic anchors above the railway bands:
IBM Plex Sans Bold, dark ink and a white text halo, with collision placement favouring
larger populations. Use OSM city centres, not station coordinates or names.
Station marks remain visible; city labels fade between z11 and z12 as station
names and the detailed basemap take over.

## Elevation & Depth

Route geometry and evidence marks provide visual emphasis. White working surfaces sit against the light-grey ground.

**Surface edges and tonal fills.** Use fine grey borders at card edges and a soft tonal fill for secondary fields and chips inside white cards. Use clear focus outlines. In Plan, floating chrome over the map uses 10–12px corners and a subtle shadow to separate the planner, **Explore map** control, legend and map controls from route geometry.

## Shapes

Use `--space-sm` (4px) between a swatch and its label, `--space-md` (8px)
between related controls and `--space-lg` (12px) inside a panel.
Use `--radius-sm` for fields, `--radius-md` for panels and `--radius-pill`
for filter chips. Preserve the tighter radii on badges and delay bands.

Controls and cards use restrained, mostly small corners: inputs and outlined buttons use 4px; panels use 6px; filter chips are fully pill-shaped (999px). Tabs sit in a softly rounded segmented control. Borders are thin and functional; map stations, route strokes, and closure hatching retain their domain-specific geometry rather than being softened into generic UI shapes.

## Components

### Shared styles and behaviour

| Pattern | HTML and state | Interaction |
| --- | --- | --- |
| Search and select | Label an `input.search` or `select.select` by ID | Preserve native editing and keyboard selection. |
| Mode filters | Group `button.chip` elements in `.row` | Toggle `.on` and `aria-pressed` together. Multiple modes can be active. |
| Evidence views | Use `.tabs` with `button.tab` and linked tab panels | Keep `.on`, `aria-selected` and the single tab stop together. Left and Right cycle between views. Home and End select the first and last. |
| Outlined button | Use `button.button` | Blue 13px label on white, 32px high, 4px corners. Hover turns the border blue. |
| Line identifier | Use `.badge` in a list and `.badge.big` for the selected service | Show the line number in text. Give the enclosing control an accessible name. |
| Delay distribution | Pair `.punct-bands` with `.punct-legend` | Count all scheduled departures, including cancellations. Give every band a label and count or share. |

Use `--text-body` for 14px body copy, `--text-control` for 13px tab labels
and `--text-support` for 12px captions. Apply `--focus-ring` to keyboard focus
and leave room for its offset. On coarse pointers the shared fields, buttons, tabs and
chips use `--target-touch` for a 44px minimum height.

Keep the line name visible while data loads. If coverage is missing, say which
data is unavailable. If a request fails, offer Retry and return focus to a
stable control when the retry button disappears. See the [inspector
examples](docs/design/index.html#components) for each state.

### Buttons and controls
Compact, familiar controls keep their labels visible. Outlined controls use a white surface, grey stroke, and blue interaction cue. Focus remains a visible 2px blue outline. Coarse-pointer controls retain at least a 44px target where implemented.

### Chips
Filter chips are white, grey-outlined pills with dark text; hover shifts the border to blue. An active chip becomes blue with white text so selected filters remain unambiguous.

### Cards / Containers
Panels are white with a 1px grey border, 6px corners, and 12px internal padding. The Explore inspector sits 10px from the top and side of the map and fits its contents. Long reports keep the heading fixed while the body scrolls. Leave at least 10px clear below the card.

### Inputs / Fields
Search and select fields use white fill, a 1px grey border, 4px corners, 7px by 10px padding and a 36px minimum height. Selects reserve 32px on the right for the arrow. Focus receives a 2px blue outline inset by 1px. Keep native input semantics and visible focus.

### Navigation
Explore is the default view and opens full-screen with a single floating search field at the top left of the map (aligned with the collapsed legend button on phones). Typing in search opens a floating results dropdown directly beneath the search field for stations, lines, and debounced Transitous places. Station and place results have a borderless directions icon that fills the destination and opens Plan. Enter in the search field uses the first destination when station or place results lead. A line ref that leads the results still opens the line. Entering Plan opens the planner card or sheet and hides the floating search field so **From** and **To** are the only place inputs on screen, with a persistent **Explore map** control at the top left of the map to return to full-screen Explore. Keep the query and planner inputs mounted across switches.

In Plan, focusing an empty From or To field opens current location, pick on the map, and clearable browser-local recent trips and places in flow below both place fields so the destination stays visible. Right-clicking or holding any point on the map drops a draggable pin with **From here** and **To here**.

### Plan card and mobile sheet

On desktop the planner floats over the map and shares its slot with selected evidence. The form has a compact wordmark. Once results replace the form, the route summary leads the card and the journey rows use its full inner width. The borderless Back chevron shares a row with the selection title and keeps its accessible name and keyboard focus ring. On phones, a shared control row appears between the map and the active sheet whenever Plan or a selection is open. Closing evidence restores the planner’s filters, disclosures, inputs, scroll and visible focus. Collapsing and reopening the chrome retains selected evidence and its map highlight. Sheet sizing transitions briefly unless reduced motion is requested.

### Evidence inspector
Keep selected identity before evidence. Pin the header while evidence scrolls, and keep dates, coverage, snapshot qualifications, and unavailable/error/empty states close to the claims they qualify. Native disclosures hold secondary metadata and explanatory legends without displacing the primary evidence.

For live disruptions, pair each service type with its impact. Keep the time window and freshness visible before likely affected lines and possible bypasses. Fold the original German report and infrastructure route numbers into a disclosure.

A line's punctuality and its timetable take turns behind a segmented control (a
grey bed with the chosen tab raised in white), below the line's identity. The
choice carries over to the next line selected, so lines can be compared one
after another.

A station uses the same control for **Departures** and **Lines & punctuality**,
under its From here and To here buttons, and opens on departures. Where a
departure's line has a score, a dot in the punctuality colour and the share in
words sit under its destination, saying whether it is this station's or the
whole line's. Show the threshold and cancellation exclusion once above the board.
Hovering or focusing that note reveals the recorded period. In **Lines & punctuality**,
show only the line count above one scrollable list of all services. Hovering over
a station record or focusing its row reveals the score definition and period.
Hovering or focusing the station name reveals its UIC and stop identifiers.
Back from a line restores the row and scroll position.

### Line timetable
Controls run in the order of the questions: day, direction, departure, then the
stops of that one run. A week stays on one row, down to the 288px Plan card. The stop list always describes a real run with clock
times. Its rail wears the line's colour with the map's white stop marks over it,
and a longer leg is drawn taller, up to a limit. Minutes are counted between the
times shown, so they can be checked. Sparse days list full times; dense ones are
set by the hour and start folded, as the list does on phones. Changing the day,
direction or stop keeps the nearest departure to the one being read.

Today, delays are laid over the plan without moving it: planned times stay in
place, a late departure gets its minutes under it in the station board's red,
a late stop its expected time under the planned one, and a cancelled one is
struck through and says so. The run's heading says how late it is at the next
stop it has not left. Only trains running now or within three hours are asked
about; anything else reads as planned.

### Planner form
From and To share one soft-tinted block (`#f4f5f6`, 6px corners): a ring, a
dotted line and a pin mark the direction, the fields lose their own borders and
keep the blue focus outline, and a round swap button sits at the right.
**Depart / Arrive** is a segmented control with a compact **Find routes** beside
it: picking a place or changing an option already searches, so the button only
serves typed text. Below are the date and time, reading **Today** and **Now**
until one is chosen, with **Now** to clear a chosen time. Options in force are a
row of chips (ticket, BahnCard, bike); a chip opens its controls across the row.

### Comparing journeys
A search answers with a list under a **Connections** heading, with **Earlier**
on its right and **Later** after the last row. Every row is closed; the first is
drawn on the map and marked by an accent edge and light tint. A row is read top
down: the day when it is not the searched one, clock times and duration with a
chevron, the journey's own bar, the time there is to change (walking is part of
the gap, not the headline), then the catch chance or on-time share at the left
and fares at the right. The bar spans the row and gives each leg its share of
that journey's minutes, with waits as dotted gaps. Names are never cut: a bar
too crowded to fit wraps, and is then to scale only within each line. The service name stands above
its segment and the departure platform, where given, below it. Rows do not share
a clock: clock times and duration compare journeys. Bars carry the journey-leg
colours. A score is shown only when the data covers it, in green, amber or red
with the words that say what it is.

An open row shows the route first, then connection reliability, then price and
booking. A change with room to spare is a line or two: minutes, walk, and an
inline **If you miss it**, fetched only on request. It opens to both times and
platforms when at most two minutes are spare after the walk, when it no longer
works, or when a time or platform moved. A tight change does the sum in amber
("5 min to change, 5 min walk, no spare time"); it never states odds that are not
in the punctuality data. In the 288px card a change is indented 16px and **If you miss it**
goes under it. **View trip stops** shows one run in place of the results: the
travel modes step aside and a segmented control moves between its legs.
A change shorter than its walk is flagged in red on its row
and card, names the walk on its map label, and claims no catch chance.

Chosen dates and times are German time, like the results. A time the clock change
skips is refused under the fields and nothing is searched; of a repeated time the
first is searched, and a note says so. A failed search says what went wrong and
what to do next, with **Try again** only where asking again can help.

### A journey under way
The planned time stands struck through over the live one when they differ, with
"4 min late" in words; "On time" is said only where a live feed confirms it, never of
the end of a walk, and
"planned times" where there is none. Platforms are outlined pills at both ends of
a service; a train without one says "Platform not given", a bus stop says nothing;
"Usually pl. 5" is set lighter than a platform given for the day.

What live data broke is named in a red banner at the top of the open journey,
with one button to look for another connection. It scrolls with the journey and
never covers it. Close to its time, the journey leads with a pale blue box giving
the next action large and the countdown under it; the current step is tinted and
tagged **Now**, finished ones go grey but stay at full opacity.

A journey in the list carries the same struck-through times at both ends, with
"Leaves 30 min late" or "Arrives 16 min late" under them. The walk to the first
service moves with it, so a journey that starts on foot shows both start times
too. While a service is late beyond the punctuality threshold, past figures say
so in grey with no colour: "usually 81% on time" or "usually 92% catch" in the
list, "usually 92% chance to catch it" at a change, and a note over the
reliability panel. A journey with a cancelled service or a missed change claims
no late arrival.

**Our delay estimate** is ours and must never pass for Deutsche Bahn's word. It
always begins "Our estimate:" and says "about": "leaves about 3 min late" on a
list row, "about 3 min late" on its own line under a stop. It is set in the quiet
grey of a side note, moves no time, strikes nothing through and counts for no
change or missed connection. Only when we are at least 80% sure of 5 minutes or
more, and DB shows less, does it turn amber and bold and begin "Likely late."; the
words carry it, not the colour. It appears from an hour to 5 minutes ahead, for
regional and S-Bahn trains. Nothing is shown in its place otherwise, since no
estimate does not mean on time. An open journey further ahead says when to expect
one. The fold **About our delay estimate** under the stops says how far to trust
it and credits the data.

"Updated 3 min ago" always stands with an open journey. A failed update keeps the
old times and says so beside their age.

On a touch phone the form folds as soon as both places are chosen. The map
corner keeps the location button and shows the compass while turned. Desktop
keeps zoom buttons in the map corner, and touch phones put them under
**Map layers**. Up to 820px wide the legend is an icon at the head of the
right-hand column. Map-only view keeps the zoom, location and compass controls
in the map corner.

### Journey legibility
In Plan, a selected journey is the foreground: keep its bold white casing, hide
the coloured network bands and line badges so the neutral grey basemap rail
tracks ground the route without competing dashes, and hide network station
marks while retaining active mode, operator and line-selection filters for
restoration. Generic basemap city and town labels fade to muted grey, and city
labels that collide with the journey's own stops are suppressed so duplicate
place names do not overlap. Origin, destination and interchange labels sit above
the route with white text halos, and intermediate transit stops appear as
smaller white pips with lighter labels underneath them in collision priority.
Explore or clearing the journey restores crisp city labels, normal network
marks and full route emphasis.

Other journeys are grey lines, with at most one callout box per genuinely
distinct geographic corridor — same-corridor departures (e.g. a later train on
the same line) are not stacked on the map, and the selected journey's departure
time is never repeated. Each callout is a white, grey-bordered box with its
changes and duration over its departure time. The box is a button (44px on
touch) that sits beside the route, clear of the selected line, change names and
map controls, and is dropped when there is no room. Pointing at a list row or an
alternative draws that route in ink over a white casing and marks the row; this
uses its own GeoJSON source so that pointing never restyles the itinerary. A
change's name carries the minutes and platforms on a second line.

Successive transit legs use Okabe–Ito hues (blue, vermilion, green, purple and
contrast-darkened amber), shared by map strokes, numbered badges and timeline
bars. These colours identify journey legs, not official lines; Explore retains
the network palette. Service text and leg numbers carry the meaning without
colour. The palette cycles on longer journeys without equal adjacent leg colours.

Each transit-to-transit connection has one larger white, dark-outline numbered
marker with a persistent station label and a matching sidebar change number.
Walking arrival/departure boundaries form one interchange, including zero-length
walks and adjacent trains; access/egress is not a train change. The stops on
either side name the station; the change states the walk. One grouped marker
is retained at every zoom; choosing it in the sidebar fits the walking connection.

Use native, visible-focus buttons beside the timeline to select a leg or a change,
never nested inside the itinerary overview button. A pressed leg keeps its map
segment vivid while other legs quieten; a pressed change emphasizes its numbered
mark and fits the connection. Touch targets are at least 44px on coarse pointers. Focused-leg
state is temporary, resets when the itinerary changes, and does not alter trip
URL state. Added map fitting is immediate for reduced-motion users.


## Do's and Don'ts

### Do:
- **Do** preserve the LNVG-inspired workhorse map identity, geographic routes, and station marks.
- **Do** use the exact light-ground, grey-divider, ink, muted, blue-accent, and white-panel roles documented above.
- **Do** open Explore full-screen without a default sidebar; use one floating slot for desktop Plan and one content slot on phones. Float Explore evidence over the full desktop map.
- **Do** keep focus visible, controls labelled, touch targets comfortable, and long evidence independently scrollable.
- **Do** state evidence dates and source coverage limits beside the relevant facts.

### Don't:
- **Don't** invent a dark theme, new identity palette, prestige styling, warmth, or gradients.
- **Don't** use the blue UI accent as a substitute for line, operator, punctuality, or construction data colours.
- **Don't** stack planning and evidence. In Plan and on phones, use the shared content slot for the active panel.
- **Don't** turn this dense map interface into a dashboard or oversized display-led landing page.
