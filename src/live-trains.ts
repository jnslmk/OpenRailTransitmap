import {
  Popup,
  type FilterSpecification,
  type GeoJSONSource,
  type Map as MapLibreMap,
  type MapMouseEvent,
} from 'maplibre-gl';
import { MODE_SPECS, STOP_TIER_BY_RANK, textOn, type Mode } from '../shared/lnvg.ts';
import { icon } from './icons.ts';
import { FONT_MEDIUM } from './style.ts';
import { CAPSULE_RISE, placeTrainLabels, type ScreenBox } from './train-capsule-layout.ts';
import { noteTexts, t } from './strings.ts';
import { askAboutTrain, type TrainWord } from './train-db.ts';
import {
  askTrainPosition,
  positionKey,
  reportedAgeMs,
  reportedAgeText,
  type ReportedPosition,
} from './train-position.ts';
import { LiveDataError } from './live.ts';
import { trainLanePoint } from './train-lane.ts';
import { estimateNote, NEUTRAL_TRAIN_COLOUR, type TrainBadge } from './train-line-style.ts';
import {
  TRAIN_MODES,
  fetchTrainRuns,
  trainPositions,
  type TrainBounds,
  type TrainPosition,
  type TrainRuns,
} from './train-positions.ts';
import { createVbnFallback } from './vbn-live.ts';

type ShownTrain = TrainPosition & {
  lineRef?: string;
  operator?: string;
  /** Deutsche Bahn's fresh coordinates for this train, where it reported any. */
  reported?: ReportedPosition;
};

export const LIVE_TRAIN_CAPSULES = 'live-train-points';
const CAPSULE_ANCHOR = 'live-train-anchor';
const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
const MIN_ZOOM = STOP_TIER_BY_RANK[0].mark;
// Transitous uses these zoom thresholds to include each class.
const FEED_ZOOM = { longdistance: 4, regional: 7, suburban: 8, tram: 10 } as const;
const CITY_ZOOM = 11;
const MAX_CAPSULES = 60;
const REFRESH_MS = 60_000;
const MAX_AGE_MS = 120_000;
const MIN_REQUEST_GAP_MS = 2_000;
/** Where dots lie on top of each other, a tap asks Deutsche Bahn about this many. */
const MAX_ASKED = 3;
const MAX_WIDTH = 0.6;
const MAX_HEIGHT = 0.35;

function capsuleImage(map: MapLibreMap, colour: string): string {
  const id = `live-train-capsule-${colour}`;
  if (map.hasImage(id)) return id;
  const canvas = document.createElement('canvas');
  canvas.width = 58;
  canvas.height = 42;
  const context = canvas.getContext('2d')!;
  context.beginPath();
  context.roundRect(0, 0, 58, 42, 21);
  context.fillStyle = '#fff';
  context.fill();
  context.beginPath();
  context.roundRect(3, 3, 52, 36, 18);
  context.fillStyle = colour;
  context.fill();
  map.addImage(id, context.getImageData(0, 0, canvas.width, canvas.height), {
    pixelRatio: 2,
    stretchX: [[21, 37]],
    stretchY: [[18, 24]],
  });
  return id;
}

function addTrainGlyphs(map: MapLibreMap) {
  const canvas = document.createElement('canvas');
  canvas.width = 22;
  canvas.height = 26;
  const context = canvas.getContext('2d')!;
  for (const ink of ['#000000', '#ffffff']) {
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.strokeStyle = ink;
    context.lineWidth = 2.5;
    context.lineCap = 'round';
    context.beginPath();
    context.roundRect(3, 2, 16, 18, 5);
    context.moveTo(4, 10);
    context.lineTo(18, 10);
    context.moveTo(7, 20);
    context.lineTo(4.5, 24);
    context.moveTo(15, 20);
    context.lineTo(17.5, 24);
    context.stroke();
    map.addImage(
      `live-train-glyph-${ink}`,
      context.getImageData(0, 0, canvas.width, canvas.height),
      {
        pixelRatio: 2,
      },
    );
  }
}

function boundsLimit(zoom: number): [width: number, height: number] {
  // Keep the city-scale footprint cap at close zooms. At wider zooms the
  // feed itself returns fewer transport classes.
  const scale = 2 ** Math.max(0, CITY_ZOOM - zoom);
  return [MAX_WIDTH * scale, MAX_HEIGHT * scale];
}

function paddedBounds(bounds: TrainBounds, zoom: number): TrainBounds {
  const [west, south, east, north] = bounds;
  const [maxWidth, maxHeight] = boundsLimit(zoom);
  const dx = Math.min((east - west) * 0.15, (maxWidth - (east - west)) / 2);
  const dy = Math.min((north - south) * 0.15, (maxHeight - (north - south)) / 2);
  return [west - dx, south - dy, east + dx, north + dy];
}

function surrounds(a: TrainBounds, b: TrainBounds): boolean {
  return a[0] <= b[0] && a[1] <= b[1] && a[2] >= b[2] && a[3] >= b[3];
}

function visiblePart(part: string): FilterSpecification {
  return ['all', ['==', ['get', 'part'], part], ['>=', ['zoom'], ['get', 'minZoom']]];
}

function addLayers(map: MapLibreMap) {
  addTrainGlyphs(map);
  map.addSource(LIVE_TRAIN_CAPSULES, { type: 'geojson', data: EMPTY });
  for (const [id, width, colour] of [
    ['live-train-leader-casing', 4, '#fff'],
    ['live-train-leader', 2, ['get', 'colour']],
  ] as const) {
    map.addLayer({
      id,
      type: 'line',
      source: LIVE_TRAIN_CAPSULES,
      filter: visiblePart('leader'),
      layout: { 'line-cap': 'round' },
      paint: {
        'line-width': width,
        'line-color': typeof colour === 'string' ? colour : ['get', 'colour'],
      },
    });
  }
  map.addLayer({
    id: CAPSULE_ANCHOR,
    type: 'circle',
    source: LIVE_TRAIN_CAPSULES,
    filter: visiblePart('anchor'),
    paint: {
      'circle-radius': ['case', ['get', 'scheduled'], 2.5, 3.5],
      'circle-color': ['case', ['get', 'scheduled'], '#fff', ['get', 'colour']],
      'circle-stroke-width': 1.5,
      'circle-stroke-color': ['case', ['get', 'scheduled'], ['get', 'colour'], '#fff'],
    },
  });
  map.addLayer({
    id: LIVE_TRAIN_CAPSULES,
    type: 'symbol',
    source: LIVE_TRAIN_CAPSULES,
    filter: visiblePart('label'),
    layout: {
      'icon-image': ['get', 'image'],
      'icon-text-fit': 'both',
      'icon-text-fit-padding': [3, 7, 3, 7],
      'icon-allow-overlap': true,
      'text-field': [
        'format',
        ['image', ['concat', 'live-train-glyph-', ['get', 'ink']]],
        {},
        ['concat', ' ', ['get', 'ref']],
        {},
      ],
      'text-font': FONT_MEDIUM,
      'text-size': 12,
      'text-max-width': 30,
      'text-anchor': 'bottom',
      'text-offset': [0, -10 / 12],
      'text-allow-overlap': true,
      'symbol-z-order': 'viewport-y',
    },
    paint: { 'text-color': ['get', 'ink'] },
  });
}

export function mountLiveTrains(
  map: MapLibreMap,
  modes: ReadonlySet<Mode>,
  inExplore: () => boolean,
  badgeFor: (train: TrainPosition) => TrainBadge | null,
  showAttribution: (visible: boolean) => void,
  onDbLiveUsed: () => void,
  showVbnAttribution: (visible: boolean) => void,
) {
  const vbn = createVbnFallback();
  const control = document.createElement('div');
  control.className = 'maplibregl-ctrl live-trains';
  control.innerHTML = `
    <button type="button" class="live-trains-toggle" aria-pressed="false" aria-describedby="live-trains-status">
      <span>Train &amp; tram positions</span>
    </button>
    <span id="live-trains-status" class="live-trains-status sr-only" role="status"></span>`;
  const button = control.querySelector<HTMLButtonElement>('button')!;
  button.prepend(icon('train'));
  const status = control.querySelector<HTMLElement>('.live-trains-status')!;
  let active = false;
  let ready = false;
  let runs: TrainRuns | undefined;
  let cachedBounds: TrainBounds | undefined;
  let cachedZoom = -Infinity;
  let cachedPrecision = 0;
  let loadedAt = 0;
  let attemptedAt = -Infinity;
  let failed = false;
  let request: { controller: AbortController; bounds: TrainBounds } | undefined;
  let refreshTimer: number | undefined;
  let paintTimer: number | undefined;
  let positions: ShownTrain[] = [];
  let labelOffsets = new Map<string, [number, number]>();
  let opened:
    | {
        popup: Popup;
        ids: ReadonlySet<string>;
        signature: string;
        /** Deutsche Bahn's word, by train and stop. */
        words: Map<string, { asked: number; word: TrainWord | null }>;
        /** Deutsche Bahn's reported positions, by train and stop. */
        reports: Map<string, { asked: number; position: ReportedPosition | null }>;
      }
    | undefined;
  const measure = document.createElement('canvas').getContext('2d')!;
  measure.font = '500 12px "IBM Plex Sans", sans-serif';

  function say(message: string, presentation: 'visible' | 'sr-only' | 'spinner' = 'visible') {
    if (status.textContent !== message) status.textContent = message;
    status.classList.toggle('sr-only', !message || presentation !== 'visible');
    if (presentation === 'spinner') button.setAttribute('aria-busy', 'true');
    else button.removeAttribute('aria-busy');
  }

  function viewport(): TrainBounds {
    const bounds = map.getBounds();
    return [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()];
  }

  function feedZoom(): number {
    const zoom = map.getZoom();
    return Math.max(
      ...TRAIN_MODES.filter((mode) => modes.has(mode) && zoom >= MODE_SPECS[mode].minzoom).map(
        (mode) => FEED_ZOOM[mode],
      ),
    );
  }

  function eligible(bounds: TrainBounds): boolean {
    const zoom = map.getZoom();
    const [maxWidth, maxHeight] = boundsLimit(zoom);
    return (
      ready &&
      active &&
      inExplore() &&
      !document.hidden &&
      zoom >= MIN_ZOOM &&
      bounds[2] - bounds[0] <= maxWidth &&
      bounds[3] - bounds[1] <= maxHeight &&
      TRAIN_MODES.some((mode) => modes.has(mode) && zoom >= MODE_SPECS[mode].minzoom)
    );
  }

  function freshReport(train: TrainPosition, now: number): ReportedPosition | null {
    const position = opened?.reports.get(positionKey(train))?.position;
    return position && reportedAgeMs(position, now) !== null ? position : null;
  }

  function paint(next: TrainPosition[]) {
    if (!ready || (!positions.length && !next.length)) return;
    const now = Date.now();
    const shown: ShownTrain[] = [];
    const markerFeatures: GeoJSON.Feature[] = [];
    const capsules = new Map<
      string,
      {
        at: [number, number];
        properties: {
          trainId: string;
          lineId: string;
          colour: string;
          ref: string;
          minZoom: number;
          scheduled: boolean;
        };
      }
    >();
    const zoom = map.getZoom();
    const candidates = next.filter((train) => zoom >= MODE_SPECS[train.mode].minzoom);
    // Give live vehicles first choice of the limited space for full labels.
    candidates.sort((a, b) => Number(b.realTime) - Number(a.realTime));
    for (const train of candidates) {
      const badge = badgeFor(train);
      // A subway that is no tram line here is a U-Bahn, which is not shown.
      if (!badge || (train.subway && !badge.lineId)) continue;
      const reported = freshReport(train, now);
      const target: [number, number] = reported ? [reported.lon, reported.lat] : train.at;
      const lane = trainLanePoint(map, target, train.mode, badge.lineId ?? undefined);
      // A reported point stays on the map even where no drawn band is near it.
      const at = lane?.at ?? (reported ? target : undefined);
      if (!at) continue;
      const matched = lane?.matched ?? false;
      shown.push({
        ...train,
        at,
        lineRef: matched ? badge.ref : undefined,
        operator: badge.operator,
        ...(reported ? { reported } : {}),
      });
      const ref =
        train.mode === 'longdistance' || (badge.lineId && !matched) ? train.label : badge.ref;
      const properties = {
        trainId: train.id,
        colour: matched ? badge.colour : NEUTRAL_TRAIN_COLOUR,
        lineId: (matched && badge.lineId) || '',
        ref: train.realTime ? ref : `${ref} Scheduled`,
        minZoom: MODE_SPECS[train.mode].minzoom,
        scheduled: !train.realTime,
      };
      markerFeatures.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: at },
        properties: { ...properties, part: 'anchor' },
      });
      if (zoom >= badge.minZoom && capsules.size < MAX_CAPSULES) {
        capsules.set(train.id, { at, properties: { ...properties, minZoom: badge.minZoom } });
      }
    }
    const labels = [...capsules].map(
      ([
        id,
        {
          at,
          properties: { ref },
        },
      ]) => {
        const { x, y } = map.project(at);
        return {
          id,
          at: [x, y] as [number, number],
          attached: true,
          width: Math.max(32, Math.ceil(measure.measureText(ref).width) + 31),
        };
      },
    );
    const canvas = map.getCanvas();
    const { clientWidth, clientHeight } = canvas;
    const controls: ScreenBox[] = [];
    if (labels.length) {
      const { left: mapLeft, top: mapTop } = canvas.getBoundingClientRect();
      for (const control of map.getContainer().querySelectorAll('.maplibregl-ctrl')) {
        const { left, top, right, bottom, width, height } = control.getBoundingClientRect();
        if (width && height)
          controls.push([left - mapLeft, top - mapTop, right - mapLeft, bottom - mapTop]);
      }
    }
    const placements = placeTrainLabels(
      labels,
      [clientWidth, clientHeight],
      labelOffsets,
      controls,
    );
    labelOffsets = new Map(placements.map(({ id, offset }) => [id, offset]));
    for (const { id, center } of placements) {
      const { at, properties } = capsules.get(id)!;
      const [x, y] = center;
      markerFeatures.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: [at, map.unproject(center).toArray()] },
        properties: { ...properties, part: 'leader' },
      });
      markerFeatures.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: map.unproject([x, y + CAPSULE_RISE]).toArray() },
        properties: {
          ...properties,
          part: 'label',
          image: capsuleImage(map, properties.colour),
          ink: textOn(properties.colour),
        },
      });
    }
    if (!positions.length && !shown.length) return;
    positions = shown;
    if (opened?.ids.size === 1) {
      const active = opened;
      const only = shown.find((train) => active.ids.has(train.id));
      if (only) active.popup.setLngLat(only.at).setOffset(CAPSULE_RISE + 18);
    }
    showVbnAttribution(shown.some((train) => train.source === 'vbn'));
    map.getSource<GeoJSONSource>(LIVE_TRAIN_CAPSULES)?.setData({
      type: 'FeatureCollection',
      features: markerFeatures,
    });
    updatePopup();
  }

  function render() {
    const bounds = viewport();
    if (!eligible(bounds)) {
      paint([]);
      if (document.hidden || !active) return;
      if (!ready) say('Loading map…');
      else if (!TRAIN_MODES.some((mode) => modes.has(mode)))
        say('Enable a supported rail mode to see vehicles.');
      else say('Zoom in to see vehicles.');
      return;
    }
    const now = Date.now();
    if (runs && cachedBounds && now - loadedAt < MAX_AGE_MS) {
      // Keep the part of the last result still on screen during a pan.
      const overlap: TrainBounds = [
        Math.max(bounds[0], cachedBounds[0]),
        Math.max(bounds[1], cachedBounds[1]),
        Math.min(bounds[2], cachedBounds[2]),
        Math.min(bounds[3], cachedBounds[3]),
      ];
      const hasOverlap = overlap[0] <= overlap[2] && overlap[1] <= overlap[3];
      paint(hasOverlap ? trainPositions(vbn.apply(runs, now), now, modes, overlap) : []);
    } else {
      paint([]);
    }
    if (failed)
      say(
        positions.length
          ? 'Update unavailable. Showing the last estimate.'
          : 'Vehicle positions unavailable. Retrying…',
      );
    else if (positions.some((position) => !position.realTime)) say(estimateNote(positions));
    else if (positions.length) say('Estimates from live stop times', 'sr-only');
    else if (
      cachedBounds &&
      surrounds(cachedBounds, bounds) &&
      cachedZoom >= feedZoom() &&
      now - loadedAt < MAX_AGE_MS
    )
      say('No vehicle estimates here.');
    else say('Loading vehicle positions…', 'spinner');
  }

  function scheduleRefresh(delay: number) {
    clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(() => void refresh(), delay);
  }

  async function refresh() {
    const bounds = viewport();
    if (!eligible(bounds) || request || map.isMoving()) return;
    const now = Date.now();
    const zoom = feedZoom();
    const precision = map.getZoom() < 11 ? 4 : 5;
    const covered =
      cachedZoom >= zoom &&
      cachedPrecision >= precision &&
      cachedBounds &&
      surrounds(cachedBounds, bounds);
    const wait = (covered || failed ? REFRESH_MS : MIN_REQUEST_GAP_MS) - (now - attemptedAt);
    if (wait > 0) {
      scheduleRefresh(wait);
      return;
    }

    attemptedAt = now;
    const flight = {
      controller: new AbortController(),
      bounds: paddedBounds(bounds, map.getZoom()),
    };
    request = flight;
    const timeout = window.setTimeout(() => flight.controller.abort(), 15_000);
    try {
      const result = await fetchTrainRuns(
        flight.bounds,
        zoom,
        precision,
        now,
        flight.controller.signal,
      );
      if (request !== flight) return;
      runs = result;
      cachedBounds = flight.bounds;
      cachedZoom = zoom;
      cachedPrecision = precision;
      loadedAt = now;
      failed = false;
      // The timetable estimate shows at once; VBN's times follow.
      void vbn.load(result).then((fresh) => {
        if (fresh && !map.isMoving()) render();
      });
    } catch {
      if (request === flight) failed = true;
    } finally {
      clearTimeout(timeout);
      if (request === flight) {
        request = undefined;
        if (!map.isMoving()) render();
        scheduleRefresh(failed ? REFRESH_MS - (Date.now() - now) : 0);
      }
    }
  }

  function sync() {
    clearTimeout(refreshTimer);
    clearInterval(paintTimer);
    const exploring = inExplore();
    control.hidden = !exploring;
    showAttribution(active && exploring);
    if (!active || !exploring) say('');
    const bounds = viewport();
    const canRender = eligible(bounds);
    if (!canRender || (request && !surrounds(request.bounds, bounds))) {
      const flight = request;
      request = undefined;
      flight?.controller.abort();
    }
    opened?.popup.remove();
    render();
    if (!canRender) return;
    scheduleRefresh(0);
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    paintTimer = window.setInterval(
      () => {
        // Lane and label placement both query the map. Let moveend refresh the
        // estimates once for the resulting view instead of competing with input.
        if (!map.isMoving()) render();
      },
      reducedMotion ? 5_000 : 2_000,
    );
  }

  function toggle() {
    active = !active;
    button.setAttribute('aria-pressed', String(active));
    sync();
  }

  map.addControl(
    {
      onAdd: () => control,
      onRemove: () => control.remove(),
    },
    'top-right',
  );
  button.addEventListener('click', toggle);
  void map.once('style.load', () => {
    addLayers(map);
    ready = true;
    sync();
  });
  map.on('moveend', sync);
  document.addEventListener('visibilitychange', sync);
  map.on('remove', () => {
    clearTimeout(refreshTimer);
    clearInterval(paintTimer);
    const flight = request;
    request = undefined;
    flight?.controller.abort();
    document.removeEventListener('visibilitychange', sync);
  });

  function timeLabel(train: TrainPosition, at = train.nextTime): string {
    const time = new Intl.DateTimeFormat('en-GB', {
      timeStyle: 'short',
      timeZone: train.timezone || 'Europe/Berlin',
    }).format(at);
    const departure = train.kind === 'dwell';
    const prefix = train.realTime ? (departure ? 'ETD' : 'ETA') : departure ? 'Dep.' : 'Arr.';
    return `${prefix} ${time}`;
  }

  const wordKey = (train: TrainPosition) => `${train.id}|${train.kind}|${train.to}`;
  const wordOn = (train: TrainPosition) => opened?.words.get(wordKey(train))?.word ?? null;

  /** What Deutsche Bahn says of the stop ahead, in place of the feed's time for it. */
  function dbLines(train: ShownTrain, word: TrainWord): HTMLElement[] {
    const s = t();
    const line = (text: string, className = '') => {
      const p = document.createElement('p');
      p.textContent = text;
      if (className) p.className = className;
      return p;
    };
    const { platform, platformWas, expected, late } = word;
    const where = platform
      ? s.platform(platform) + (platformWas ? ` (${s.platformWas(platformWas)})` : '')
      : '';
    const facts = word.cancelled
      ? [s.timetableCancelledAt(train.to)]
      : [
          ...(expected === null
            ? []
            : [
                timeLabel({ ...train, realTime: true }, expected),
                late ? s.timetableLate(late) : s.timetableOnTime,
              ]),
          where,
        ];
    const said = facts.filter(Boolean).join(', ');
    const notes = noteTexts(word.notes);
    return [
      ...(said ? [line(`${said}.`, word.cancelled || late ? 'live-train-late' : '')] : []),
      ...(notes.length ? [line(notes.join(' · '))] : []),
      ...(said || notes.length ? [line(s.trainDbSource, 'live-train-source')] : []),
    ];
  }

  function describe(train: ShownTrain): HTMLElement {
    const s = t();
    const row = document.createElement('li');
    const title = document.createElement('strong');
    title.textContent = train.label;
    const location = document.createElement('p');
    location.textContent =
      train.kind === 'dwell' ? `At ${train.to}` : `${train.from} → ${train.to}`;
    const timing = document.createElement('p');
    const description = !train.realTime
      ? 'Timetable estimate'
      : train.source === 'vbn'
        ? 'Estimate from VBN live delays'
        : 'Estimate from live stop times';
    const word = wordOn(train);
    const timed = word && (word.cancelled || word.expected !== null);
    const age = train.reported ? reportedAgeMs(train.reported, Date.now()) : null;
    const reported = age === null ? null : s.trainReportedPosition(reportedAgeText(age));
    timing.textContent = timed
      ? `${reported ?? s.trainPosition(description)}.`
      : `${reported ?? description}. ${timeLabel(train)}.`;
    row.append(title);
    if (train.lineRef && train.lineRef !== train.label) {
      const line = document.createElement('p');
      line.textContent = `Line ${train.lineRef}`;
      row.append(line);
    }
    row.append(location, ...(word ? dbLines(train, word) : []), timing);
    return row;
  }

  function updatePopup() {
    if (!opened) return;
    const trains = positions.filter(({ id }) => opened?.ids.has(id));
    if (!trains.length) {
      opened.popup.remove();
      return;
    }
    trains.slice(0, MAX_ASKED).forEach(ask);
    const now = Date.now();
    const signature = JSON.stringify(
      trains.map((t) => {
        const age = t.reported ? reportedAgeMs(t.reported, now) : null;
        return [
          t.id,
          t.label,
          t.lineRef,
          t.kind,
          t.realTime,
          t.source,
          t.from,
          t.to,
          t.nextTime,
          t.timezone,
          wordOn(t),
          t.reported?.timestamp ?? null,
          age === null ? null : Math.floor(age / 1000),
        ];
      }),
    );
    if (signature === opened.signature) return;
    opened.signature = signature;
    const details = document.createElement('ul');
    details.append(...trains.map(describe));
    opened.popup.setDOMContent(details);
  }

  /** Asked again each minute for as long as the details are open. */
  function ask(train: ShownTrain) {
    if (!opened) return;
    const { popup, words, reports } = opened;
    const now = Date.now();
    const key = wordKey(train);
    const known = words.get(key);
    if (!known || now - known.asked >= REFRESH_MS) {
      words.set(key, { asked: now, word: known?.word ?? null });
      askAboutTrain(train).then(
        (word) => {
          if (opened?.popup !== popup) return;
          words.set(key, { asked: now, word });
          if (word) onDbLiveUsed();
          updatePopup();
        },
        (err: unknown) => console.error('[live-trains] Deutsche Bahn failed unexpectedly:', err),
      );
    }
    const reportKey = positionKey(train);
    const knownReport = reports.get(reportKey);
    if (knownReport && now - knownReport.asked < REFRESH_MS) return;
    reports.set(reportKey, { asked: now, position: knownReport?.position ?? null });
    askTrainPosition(train).then(
      (position) => {
        if (opened?.popup !== popup) return;
        reports.set(reportKey, { asked: now, position });
        if (position) {
          onDbLiveUsed();
          if (!map.isMoving()) render();
          else updatePopup();
        } else updatePopup();
      },
      (err: unknown) => {
        if (
          err instanceof LiveDataError ||
          (err instanceof DOMException && err.name === 'AbortError')
        )
          return;
        console.error('[live-trains] Deutsche Bahn position failed unexpectedly:', err);
      },
    );
  }

  function openAt(event: MapMouseEvent, exactBadge = false): boolean {
    if (!active || !positions.length) return false;
    const [x, y] = [event.point.x, event.point.y];
    const hits = map.queryRenderedFeatures(
      exactBadge
        ? event.point
        : [
            [x - 6, y - 6],
            [x + 6, y + 6],
          ],
      { layers: [LIVE_TRAIN_CAPSULES, CAPSULE_ANCHOR] },
    );
    const ids = new Set(hits.map((feature) => String(feature.properties.trainId)));
    if (!positions.some(({ id }) => ids.has(id))) return false;
    opened?.popup.remove();
    const popup = new Popup({ className: 'live-train-popup', offset: 9, maxWidth: '240px' });
    popup.on('close', () => {
      if (opened?.popup === popup) opened = undefined;
    });
    opened = { popup, ids, signature: '', words: new Map(), reports: new Map() };
    updatePopup();
    popup.setLngLat(event.lngLat).addTo(map);
    return true;
  }
  function capsuleAt({ x, y }: { x: number; y: number }) {
    if (!active || !positions.length) return;
    const [capsule] = map.queryRenderedFeatures([x, y], {
      layers: [LIVE_TRAIN_CAPSULES, CAPSULE_ANCHOR],
    });
    if (!capsule) return;
    const lineId: unknown = capsule.properties.lineId;
    const train = positions.find(({ id }) => id === capsule.properties.trainId);
    return {
      lineId: typeof lineId === 'string' && lineId ? lineId : null,
      details: train && {
        label: train.realTime ? train.label : `${train.label} (scheduled)`,
        stop: train.to,
        time: timeLabel(train),
      },
    };
  }
  return { openAt, sync, capsuleAt };
}
