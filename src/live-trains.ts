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
import { trainLanePoint } from './train-lane.ts';
import { NEUTRAL_TRAIN_COLOUR, type TrainBadge } from './train-line-style.ts';
import {
  TRAIN_MODES,
  fetchTrainRuns,
  trainPositions,
  type TrainBounds,
  type TrainPosition,
  type TrainRuns,
} from './train-positions.ts';

export const LIVE_TRAIN_CAPSULES = 'live-train-points';
const CAPSULE_ANCHOR = 'live-train-anchor';
const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
const MIN_ZOOM = STOP_TIER_BY_RANK[0].mark;
// Transitous returns additional transport classes through z11.
const FULL_FEED_ZOOM = 11;
const REFRESH_MS = 60_000;
const MAX_AGE_MS = 120_000;
const MIN_REQUEST_GAP_MS = 10_000;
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
  const scale = 2 ** Math.max(0, FULL_FEED_ZOOM - zoom);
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
      'circle-radius': 2.5,
      'circle-color': ['get', 'colour'],
      'circle-stroke-width': 1.5,
      'circle-stroke-color': '#fff',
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
) {
  const control = document.createElement('div');
  control.className = 'maplibregl-ctrl live-trains';
  control.innerHTML = `
    <button type="button" class="live-trains-toggle" aria-pressed="false" aria-describedby="live-trains-status">
      <span>Train &amp; tram positions</span>
    </button>
    <span id="live-trains-status" class="live-trains-status sr-only" role="status"></span>`;
  const button = control.querySelector<HTMLButtonElement>('button')!;
  button.prepend(icon('train'));
  button.title = button.textContent.trim();
  const status = control.querySelector<HTMLElement>('.live-trains-status')!;
  let active = false;
  let ready = false;
  let runs: TrainRuns | undefined;
  let cachedBounds: TrainBounds | undefined;
  let cachedZoom = -Infinity;
  let loadedAt = 0;
  let attemptedAt = -Infinity;
  let failed = false;
  let request: { controller: AbortController; bounds: TrainBounds } | undefined;
  let refreshTimer: number | undefined;
  let paintTimer: number | undefined;
  let positions: TrainPosition[] = [];
  let labelOffsets = new Map<string, [number, number]>();
  let opened: { popup: Popup; ids: ReadonlySet<string>; signature: string } | undefined;
  const measure = document.createElement('canvas').getContext('2d')!;
  measure.font = '500 12px "Fira Sans", sans-serif';

  function say(message: string, visible = true) {
    if (status.textContent !== message) status.textContent = message;
    status.classList.toggle('sr-only', !message || !visible);
  }

  function viewport(): TrainBounds {
    const bounds = map.getBounds();
    return [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()];
  }

  function feedZoom(): number {
    const zoom = Math.floor(map.getZoom());
    // Some lines serve only early stop tiers. Ask for their class as soon as
    // the map can draw the line, even if Transitous enables that class later.
    if (zoom === 7 && modes.has('suburban')) return 8;
    if (zoom === 6 && modes.has('regional')) return 7;
    return Math.min(FULL_FEED_ZOOM, zoom);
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

  function paint(next: TrainPosition[]) {
    if (!ready || (!positions.length && !next.length)) return;
    positions = [];
    const markerFeatures: GeoJSON.Feature[] = [];
    const capsules = new Map<
      string,
      {
        at: [number, number];
        attached: boolean;
        properties: {
          trainId: string;
          lineId: string;
          colour: string;
          ref: string;
          minZoom: number;
        };
      }
    >();
    const zoom = map.getZoom();
    const visible = next.flatMap((train) => {
      const badge = badgeFor(train);
      return badge && zoom >= badge.minZoom ? [{ train, badge }] : [];
    });
    // A scheduled copy of a live service can have a different feed trip ID.
    const hasLiveTrams = visible.some(({ train }) => train.mode === 'tram' && train.realTime);
    for (const { train, badge } of visible) {
      if (hasLiveTrams && !train.realTime) continue;
      positions.push(train);
      const lane = badge.lineId && trainLanePoint(map, train.at, badge.lineId, train.mode);
      capsules.set(train.id, {
        at: lane || train.at,
        attached: !!lane,
        properties: {
          trainId: train.id,
          colour: lane ? badge.colour : NEUTRAL_TRAIN_COLOUR,
          lineId: (lane && badge.lineId) || '',
          ref: train.realTime ? badge.ref : `${badge.ref} Scheduled`,
          minZoom: badge.minZoom,
        },
      });
    }
    const labels = [...capsules].map(
      ([
        id,
        {
          at,
          attached,
          properties: { ref },
        },
      ]) => {
        const { x, y } = map.project(at);
        return {
          id,
          at: [x, y] as [number, number],
          attached,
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
    for (const { at, attached, properties } of capsules.values()) {
      if (!attached) continue;
      markerFeatures.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: at },
        properties: { ...properties, part: 'anchor' },
      });
    }
    for (const { id, center, attached } of placements) {
      const { at, properties } = capsules.get(id)!;
      const [x, y] = center;
      if (attached) {
        markerFeatures.push({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: [at, map.unproject(center).toArray()] },
          properties: { ...properties, part: 'leader' },
        });
      }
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
    if (runs && cachedBounds && surrounds(cachedBounds, bounds) && now - loadedAt < MAX_AGE_MS) {
      paint(trainPositions(runs, now, modes, bounds));
      if (failed) say('Update unavailable. Showing the last estimate.');
      else if (positions.some((position) => !position.realTime))
        say('Scheduled trams use timetable estimates.', false);
      else if (positions.length) say('Estimates from live stop times', false);
      else say('No vehicle estimates here.');
    } else {
      paint([]);
      say(failed ? 'Vehicle positions unavailable. Retrying…' : 'Loading vehicle positions…');
    }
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
    const covered = cachedZoom >= zoom && cachedBounds && surrounds(cachedBounds, bounds);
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
      const result = await fetchTrainRuns(flight.bounds, zoom, now, flight.controller.signal);
      if (request !== flight) return;
      runs = result;
      cachedBounds = flight.bounds;
      cachedZoom = zoom;
      loadedAt = now;
      failed = false;
    } catch {
      if (request === flight) failed = true;
    } finally {
      clearTimeout(timeout);
      if (request === flight) {
        request = undefined;
        if (!map.isMoving()) render();
        if (!failed && feedZoom() > zoom) scheduleRefresh(MIN_REQUEST_GAP_MS - (Date.now() - now));
        else scheduleRefresh(REFRESH_MS - (Date.now() - now));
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
    scheduleRefresh(250);
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    paintTimer = window.setInterval(
      () => {
        // Lane and label placement both query the map. Let moveend refresh the
        // estimates once for the resulting view instead of competing with input.
        if (!map.isMoving()) render();
      },
      reducedMotion ? 5_000 : 1_000,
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

  function timeLabel(train: TrainPosition): string {
    const time = new Intl.DateTimeFormat('en-GB', {
      timeStyle: 'short',
      timeZone: train.timezone || 'Europe/Berlin',
    }).format(train.nextTime);
    const departure = train.kind === 'dwell';
    const prefix = train.realTime ? (departure ? 'ETD' : 'ETA') : departure ? 'Dep.' : 'Arr.';
    return `${prefix} ${time}`;
  }

  function describe(train: TrainPosition): HTMLElement {
    const row = document.createElement('li');
    const title = document.createElement('strong');
    title.textContent = train.label;
    const location = document.createElement('p');
    location.textContent =
      train.kind === 'dwell' ? `At ${train.to}` : `${train.from} → ${train.to}`;
    const timing = document.createElement('p');
    const description = train.realTime ? 'Estimate from live stop times' : 'Timetable estimate';
    timing.textContent = `${description}. ${timeLabel(train)}.`;
    row.append(title, location, timing);
    return row;
  }

  function updatePopup() {
    if (!opened) return;
    const trains = positions.filter(({ id }) => opened?.ids.has(id));
    if (!trains.length) {
      opened.popup.remove();
      return;
    }
    const signature = JSON.stringify(
      trains.map((t) => [t.id, t.label, t.kind, t.realTime, t.from, t.to, t.nextTime, t.timezone]),
    );
    if (signature === opened.signature) return;
    opened.signature = signature;
    const details = document.createElement('ul');
    details.append(...trains.map(describe));
    opened.popup.setDOMContent(details);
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
    opened = { popup, ids, signature: '' };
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
