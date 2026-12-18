/* global document, fetch, URL, location, Option, history */
import ml from 'maplibre-gl';
import { Protocol } from 'pmtiles';
ml.addProtocol('pmtiles', new Protocol().tile);
import 'maplibre-gl/dist/maplibre-gl.css';
import { buildStyle, FONT_BOLD } from '/src/style.ts';
const $ = (id) => document.getElementById(id);
let trips = [];
try {
  const response = await fetch('/gtfs-pilot-data/trips.json');
  if (response.ok) trips = await response.json();
} catch {
  /* historical data is optional */
}
const current = $('current');
try {
  const response = await fetch('/gtfs-pilot-data/current.json');
  if (!response.ok) throw new Error('No local extract');
  const feed = await response.json();
  const count = feed.alerts.reduce((n, a) => n + a.trips.length, 0);
  current.textContent =
    'Feed timestamp ' +
    feed.observedAt +
    ': ' +
    feed.alerts.length +
    ' coded or text-matched alerts with trip selectors; ' +
    count +
    ' trip selectors. No map location is inferred.';
  const catalog = document.createElement('details');
  const catalogTitle = document.createElement('summary');
  catalogTitle.textContent = 'Browse matching alerts';
  catalog.append(catalogTitle);
  current.append(catalog);
  const effectName = {
    1: 'no service',
    2: 'reduced service',
    3: 'significant delays',
    4: 'rerouted',
    5: 'additional service',
    6: 'modified service',
    7: 'other effect',
    8: 'unknown effect',
    9: 'stop moved',
  };
  for (const alert of feed.alerts) {
    const detail = document.createElement('details');
    const summary = document.createElement('summary');
    const hasPath =
      feed.geometry?.status === 'complete' &&
      Array.isArray(feed.geometry?.reroutes) &&
      feed.geometry.reroutes.some((route) => route.alertId === alert.id);
    const effect =
      alert.effect === 4
        ? hasPath
          ? 'rerouted; a path is available in the reroute viewer'
          : 'rerouted; no verified path in the reroute viewer'
        : effectName[alert.effect] || 'unknown effect';
    summary.textContent =
      (alert.title || 'Alert ' + alert.id) +
      ' (' +
      alert.selection +
      ', ' +
      effect +
      ', cause code ' +
      (alert.cause ?? 'unknown') +
      ')';
    detail.append(summary);
    const description = document.createElement('p');
    description.textContent = alert.description;
    detail.append(description);
    for (const period of alert.periods) {
      const validity = document.createElement('p');
      validity.textContent =
        'Validity: ' +
        (period.start ? new Date(period.start * 1000).toISOString() : 'unspecified') +
        ' to ' +
        (period.end ? new Date(period.end * 1000).toISOString() : 'unspecified');
      detail.append(validity);
    }
    const caveat = document.createElement('p');
    caveat.textContent =
      'Text matches are candidates. Trip/date matches are candidates: frequency schedules are not checked. A matched update does not prove the alert caused each change. Arrival-only predictions are not decoded.';
    detail.append(caveat);
    for (const trip of alert.trips) {
      const p = document.createElement('p');
      const update = trip.update;
      const changes = update
        ? [
            update.cancelled ? 'trip cancelled' : '',
            ...update.stops
              .map((s) =>
                s.skipped
                  ? (s.stopId || 'stop sequence ' + s.stopSequence) + ' skipped'
                  : s.departureDelay !== null
                    ? (s.stopId || 'stop sequence ' + s.stopSequence) +
                      ': predicted delay ' +
                      Math.round(s.departureDelay / 60) +
                      ' min'
                    : s.departureTime !== null
                      ? (s.stopId || 'stop sequence ' + s.stopSequence) +
                        ': predicted departure ' +
                        new Date(s.departureTime * 1000).toISOString()
                      : '',
              )
              .filter(Boolean),
          ]
            .filter(Boolean)
            .join('; ') || 'no decoded departure changes'
        : 'no unambiguous trip/date update';
      p.textContent =
        'Trip ' +
        trip.id +
        ', service date ' +
        (trip.day || 'unknown') +
        (trip.startTime ? ', start ' + trip.startTime : '') +
        (trip.stopId ? ', alert stop ' + trip.stopId : '') +
        (trip.routeId ? ', alert route ' + trip.routeId : '') +
        ': ' +
        (update ? 'candidate trip/date update; departure instance unverified: ' : '') +
        changes;
      detail.append(p);
    }
    catalog.append(detail);
  }
} catch {
  current.textContent = 'No current extract available.';
}
if (!trips.length) {
  for (const id of [
    'history-stamp',
    'historical-select',
    'historical-service',
    'historical-comparison',
    'historical-method',
    'historical-map',
  ])
    $(id).hidden = true;
  document.querySelector('main').classList.add('without-history');
  const missing = document.createElement('p');
  missing.textContent = 'Historical snapshot unavailable. See the pilot instructions.';
  current.parentElement.append(missing);
} else {
  const url = new URL(location.href);
  const dates = ['2026-11-23', '2026-11-30', '2026-12-07'];
  const dateName = (d) => d.slice(-2) + (d[6] === '1' ? ' Nov' : ' Dec');
  let date = dates.includes(url.searchParams.get('base')) ? url.searchParams.get('base') : dates[0];
  let t = trips.find((x) => x.id === (url.searchParams.get('trip') || 'ju8k')) || trips[0];
  const first = (x) => x.calls[0],
    last = (x) => x.calls.at(-1);
  const style = buildStyle({ base: '/', hover: false });
  delete style.sources.basemap;
  delete style.sources['smooth-tapers'];
  style.layers = style.layers.filter((l) => l.id === 'background' || l.id === 'city-labels');
  const city = style.layers.find((l) => l.id === 'city-labels');
  style.layers.splice(1, 0, {
    id: 'track',
    type: 'line',
    source: 'rail',
    'source-layer': 'routes',
    filter: ['in', ['get', 'mode'], ['literal', ['regional', 'longdistance', 'suburban']]],
    paint: {
      'line-color': '#c5cfd5',
      'line-width': ['interpolate', ['linear'], ['zoom'], 4, 0.65, 10, 1.6],
      'line-opacity': 0.65,
    },
  });
  city.minzoom = 3;
  city.filter = ['>=', ['get', 'population'], 300000];
  city.layout['text-size'] = 12;
  city.paint['text-color'] = '#617180';
  const map = new ml.Map({
    container: 'map',
    style,
    center: [9, 50],
    zoom: 5,
    attributionControl: false,
    renderWorldCopies: false,
  });
  map.addControl(new ml.NavigationControl({ showCompass: false }), 'top-right');

  const empty = { type: 'FeatureCollection', features: [] };
  const same = (a, b) =>
    Math.hypot((a.at[0] - b.at[0]) * Math.cos((a.at[1] * Math.PI) / 180), a.at[1] - b.at[1]) *
      111195 <
    600;
  function compare(r) {
    const old = r.history[date]?.calls;
    const rows = [];
    let j = 0;
    for (let c of r.calls) {
      const ix = old?.findIndex((o, i) => i >= j && same(c, o)) ?? -1;
      if (ix !== -1) while (j < ix) rows.push({ o: old[j++], kind: 'removed' });
      const o = ix < 0 ? null : old[j++];
      rows.push({
        c,
        o,
        kind: !old ? '' : !o ? 'added' : o.dep !== c.dep || o.arr !== c.arr ? 'changed' : '',
      });
    }
    while (j < (old?.length || 0)) rows.push({ o: old[j++], kind: 'removed' });
    return rows;
  }
  function put(parent, tag, txt, cls = '') {
    let e = document.createElement(tag);
    e.textContent = txt;
    e.className = cls;
    parent.append(e);
    return e;
  }
  function go(id) {
    t = trips.find((x) => x.id === id);
    render();
  }
  for (let r of trips.sort(
    (a, b) =>
      a.ref.localeCompare(b.ref, 'en', { numeric: true }) ||
      first(a).dep.localeCompare(first(b).dep),
  )) {
    $('trains').add(
      new Option(
        r.ref + '  ' + first(r).dep + '  ' + first(r).name + ' → ' + last(r).name + '  /  ' + r.id,
        r.id,
      ),
    );
  }
  $('trains').onchange = (e) => go(e.target.value);
  for (let [id, name] of [
    ['ju8k', 'Skipped stop'],
    ['d3h1', '+9 min'],
    ['bqux', 'Removed stop'],
    ['47h6', 'Possible match'],
  ]) {
    put($('examples'), 'button', name).onclick = () => {
      date = id === '47h6' ? dates[2] : dates[0];
      go(id);
    };
  }
  const popup = new ml.Popup({ closeButton: false, offset: 13 });
  const fit = () => {
    const b = new ml.LngLatBounds();
    for (let p of t.path) b.extend(p);
    for (let { o } of compare(t)) if (o) b.extend(o.at);
    map.fitBounds(b, {
      duration: 0,
      padding: {
        top: 85,
        left: Math.min(172, map.getContainer().clientWidth * 0.2),
        right: Math.min(172, map.getContainer().clientWidth * 0.2),
        bottom: 82,
      },
      maxZoom: 11,
    });
  };
  $('fit').onclick = fit;
  const types = {
    skip: 'Skipped',
    removed: 'Removed',
    added: 'Added',
    changed: 'Retimed',
    delay: 'Predicted departure delay',
  };
  function render() {
    popup.remove();
    $('trains').value = t.id;
    url.searchParams.set('trip', t.id);
    url.searchParams.set('base', date);
    history.replaceState(null, '', url);
    for (let id of ['date', 'diff', 'table', 'counts', 'legend', 'service', 'live'])
      $(id).replaceChildren();
    put($('service'), 'span', t.ref, 'badge');
    put($('service'), 'b', first(t).dep + ' → ' + last(t).arr + ' CET');
    $('route').textContent = first(t).name + ' → ' + last(t).name;
    $('operator').textContent = t.agency + ' / ' + t.cause;
    const hist = t.history[date],
      rows = compare(t);
    const skipped = t.calls.filter((c) => c.skip);
    const info = (parent, title, msg, cls = '') => {
      const box = put($(parent), 'div', '', 'impact ' + cls);
      put(box, 'b', title);
      put(box, 'span', msg);
    };
    if (t.status === 3)
      info('live', 'Trip cancelled', 'The trip descriptor reports a cancellation.', 'rt');
    const predicted = t.stops.filter((s) => s.delay !== null && !s.skip);
    if (predicted.length) {
      const shown = predicted.map((s) => {
        const call = t.calls.find((c) => c.id === s.id);
        return (
          (call?.name || s.id) +
          ': ' +
          (s.delay >= 0 ? '+' : '') +
          Math.round(s.delay / 60) +
          ' min'
        );
      });
      info('live', 'Predicted departure delay at snapshot', shown.join('; '), 'rt');
    } else put($('live'), 'p', 'No departure delay prediction reported.', 'muted');
    if (skipped.length)
      info(
        'live',
        skipped.length === t.calls.length
          ? 'All scheduled stops marked skipped'
          : skipped.map((c) => c.name).join(', ') + ' skipped',
        skipped.length === t.calls.length
          ? 'Whole-trip cancellation unconfirmed.'
          : 'Reported in the 18:05:14 UTC realtime snapshot.',
        'rt',
      );
    else put($('live'), 'p', 'No skipped stops reported.', 'muted');
    for (let d of dates) {
      let btn = put($('date'), 'button', dateName(d));
      btn.setAttribute('aria-pressed', d === date);
      btn.onclick = () => {
        date = d;
        render();
      };
    }
    const matches = trips.filter((r) => r.history[date]),
      unchanged = matches.filter((r) => r.history[date].status === 'Same').length,
      changed = matches.length - unchanged;
    for (let [value, txt] of [
      [unchanged, 'same'],
      [changed, 'changed'],
      [34 - matches.length, 'unmatched'],
    ]) {
      let s = put($('counts'), 'span', '');
      put(s, 'b', value);
      s.append(' ' + txt);
    }
    $('bar').innerHTML =
      '<i style="width:' +
      (unchanged / 34) * 100 +
      '%"></i><i style="width:' +
      (changed / 34) * 100 +
      '%"></i>';
    const candidate = t.tentative?.[date];
    if (!hist && candidate?.length === 1)
      info(
        'diff',
        'Possible match only',
        'Same stop sequence, but departure moved from ' +
          candidate[0].start +
          ' to ' +
          first(t).dep +
          '. Excluded from matched totals.',
      );
    else if (!hist) put($('diff'), 'p', 'No unique match in this archive.', 'muted');
    else if (hist.status === 'Same')
      put($('diff'), 'p', 'The scheduled stops and times match.', 'muted');
    else {
      const diff = rows
        .filter((r) => r.kind && r.kind !== 'changed')
        .map(({ kind, c, o }) => types[kind] + ' ' + (c || o).name);
      info(
        'diff',
        hist.delta
          ? 'Scheduled journey ' + (hist.delta > 0 ? '+' : '') + hist.delta + ' min'
          : 'Revised stopping pattern',
        diff.join('. ') ||
          'Arrival moved from ' + hist.calls.at(-1).arr + ' to ' + last(t).arr + '.',
      );
    }
    $('keys').textContent =
      'Trip ' + t.id + ' / Alert ' + t.alert + ' / Archive trip ' + (hist?.id ?? 'unmatched');
    let h = put($('table'), 'div', '', 'call head');
    for (let name of ['Departure / final arrival', dateName(date), '14 Dec']) put(h, 'span', name);
    const features = [],
      legend = new Set();
    put($('legend'), 'span', 'Scheduled route');
    if (t.status === 3) put($('legend'), 'span', 'Trip cancelled at snapshot', 'skip');
    for (let { c, o, kind } of rows) {
      const s = c || o,
        k = c?.skip ? 'skip' : kind;
      const matchingUpdates = c
        ? t.stops.filter((u) => u.id === c.id && u.delay !== null && !u.skip)
        : [];
      const delay =
        c && t.calls.filter((call) => call.id === c.id).length === 1 && matchingUpdates.length === 1
          ? matchingUpdates[0].delay
          : null;
      if (delay !== null) legend.add('delay');
      const row = put($('table'), 'button', '', 'call ' + k);
      const text = put(row, 'span', s.name);
      if (k)
        put(
          text,
          'strong',
          types[k] + (k === 'changed' && o.arr !== c.arr && o.dep === c.dep ? ' arrival' : ''),
        );
      const time = (x) =>
        !x
          ? '—'
          : same(x, last(t)) || (o && c && o.arr !== c.arr && o.dep === c.dep)
            ? x.arr
            : x.dep;
      put(row, 'span', time(o));
      put(row, 'span', time(c));
      row.onclick = () => {
        map.jumpTo({ center: s.at, zoom: 10 });
        popup
          .setLngLat(s.at)
          .setText(s.name + ' / ' + (types[k] || 'Scheduled call'))
          .addTo(map);
      };
      if (k) legend.add(k);
      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: s.at },
        properties: {
          name:
            s.name +
            (delay !== null
              ? ' (' + (delay >= 0 ? '+' : '') + Math.round(delay / 60) + ' min predicted)'
              : ''),
          kind: k || (delay !== null ? 'delay' : 'normal'),
          rank: k || delay !== null ? 0 : s === first(t) || s === last(t) ? 1 : 2,
        },
      });
    }
    for (let k of legend) put($('legend'), 'span', types[k], k);
    if (map.getSource('journey')) {
      map.getSource('journey').setData({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: t.path },
        properties: {},
      });
      map.getSource('calls').setData({ ...empty, features });
      fit();
    }
  }
  render();
  map.on('style.load', () => {
    map.addSource('journey', { type: 'geojson', data: empty });
    map.addSource('calls', { type: 'geojson', data: empty });
    for (let w of [9, 5])
      map.addLayer(
        {
          id: 'line' + w,
          type: 'line',
          source: 'journey',
          layout: { 'line-join': 'round' },
          paint: { 'line-width': w, 'line-color': w === 9 ? 'white' : '#014895' },
        },
        'city-labels',
      );
    const color = [
      'match',
      ['get', 'kind'],
      'skip',
      '#b32c2b',
      'removed',
      '#a24c05',
      'added',
      '#006a53',
      'changed',
      '#a24c05',
      '#123660',
    ];
    map.addLayer({
      id: 'stops',
      type: 'circle',
      source: 'calls',
      paint: {
        'circle-color': 'white',
        'circle-radius': ['case', ['==', ['get', 'rank'], 0], 8, 4],
        'circle-stroke-color': color,
        'circle-stroke-width': 2,
      },
    });
    map.addLayer({
      id: 'symbols',
      type: 'symbol',
      source: 'calls',
      layout: {
        'text-field': [
          'match',
          ['get', 'kind'],
          'skip',
          '×',
          'added',
          '+',
          'removed',
          '−',
          'changed',
          'Δ',
          '',
        ],
        'text-allow-overlap': true,
        'text-font': FONT_BOLD,
        'text-size': 15,
      },
      paint: { 'text-color': color },
    });
    map.addLayer({
      id: 'names',
      type: 'symbol',
      source: 'calls',
      layout: {
        'text-field': ['get', 'name'],
        'text-font': FONT_BOLD,
        'text-size': 13,
        'text-variable-anchor': ['left', 'right', 'top', 'bottom'],
        'text-radial-offset': 1,
        'text-padding': 4,
        'symbol-sort-key': ['get', 'rank'],
      },
      paint: { 'text-color': color, 'text-halo-color': 'white', 'text-halo-width': 2 },
    });
    map.on('click', 'names', (e) => {
      const f = e.features[0];
      map.jumpTo({ center: f.geometry.coordinates, zoom: 10 });
      popup
        .setLngLat(f.geometry.coordinates)
        .setText(f.properties.name + ' / ' + (types[f.properties.kind] || 'Scheduled call'))
        .addTo(map);
    });
    map.on('click', 'stops', (e) => {
      const f = e.features[0];
      popup
        .setLngLat(f.geometry.coordinates)
        .setText(f.properties.name + ' / ' + (types[f.properties.kind] || 'Scheduled call'))
        .addTo(map);
    });
    render();
  });
  map.on('resize', () => {
    if (map.getSource('journey')) fit();
  });
}
