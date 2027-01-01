#!/usr/bin/env node
/**
 * Performance harness: "is every interaction snappy?"
 *
 *   node e2e/perf.mjs [baseUrl] [--profile desktop|throttled|phone|all] [--scenario a,b]
 *                     [--runs N] [--out DIR] [--dist DIR] [--cpuprofile] [--list] [--serve-only]
 *
 * With no baseUrl the harness serves ./dist (build first: `npm run build`) from an
 * in-process static server that mimics GitHub Pages (gzip for text, Range for the
 * PMTiles archive, `cache-control: max-age=600`), so results do not depend on
 * `vite preview`. Every run uses the same Chromium + the same GL backend (printed
 * in the header and stored in the JSON) so rounds are comparable.
 *
 * Profiles
 *   desktop   1440x900 @1x, no throttle
 *   throttled 1440x900 @1x, CDP CPU 4x slowdown; cold loads also get 1.6 Mbps / 150 ms RTT
 *   phone     390x844 @3x, touch + mobile UA flags, CPU 4x slowdown
 *
 * Thresholds ("snappy") are in THRESHOLDS below; they are never relaxed to make a
 * scenario pass. Raw numbers are always printed.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DEFAULT_OUT =
  '/tmp/claude-1000/-home-jonas-worktrees-OpenRailTransitmap-t3-655c9989-8010fe523da4d443/f13fa87d-2940-48ab-9b6d-176dbea7c07e/scratchpad/perf';

// ---------------------------------------------------------------------------
// Args
// ---------------------------------------------------------------------------
const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
};
const has = (name) => argv.includes(`--${name}`);
const VALUE_FLAGS = new Set([
  '--profile',
  '--scenario',
  '--runs',
  '--out',
  '--dist',
  '--gpu',
  '--port',
  '--views',
]);
const positional = argv.filter(
  (a, i) => !a.startsWith('--') && !(i > 0 && VALUE_FLAGS.has(argv[i - 1])),
);

// ---------------------------------------------------------------------------
// Thresholds (never silently relaxed)
// ---------------------------------------------------------------------------
export const THRESHOLDS = {
  desktop: {
    // inputP95: pure-DOM interactions (filters disclosure, tab switch, search, legend, planner typing).
    // inputMapP95: interactions that re-style / re-parse the map (requester-revised in round 2,
    // Web Vitals INP "good" 200 ms desktop / "needs improvement" 500 ms mid-range; strict value kept
    // in oldInputMapP95 and printed beside it).
    inputP95: 100,
    inputMapP95: 200,
    oldInputMapP95: 100,
    frameP95: 20,
    frameMax: 100,
    longTasksPer5s: 2,
    idleAfterMove: 1000,
    bodyReady: 2500, // requester-revised in round 2 (was 1500)
    oldBodyReady: 1500,
    railPaint: 2500,
    overlays: 3500,
    tbt: 300,
  },
  throttled: {
    inputP95: 200,
    inputMapP95: 500, // requester-revised in round 2 (strict value 200)
    oldInputMapP95: 200,
    frameP95: 33,
    frameMax: 100,
    longTasksPer5s: 2,
    idleAfterMove: 2000,
    bodyReady: 1500, // not specified for throttled; kept at desktop value on purpose
    railPaint: 2500,
    overlays: 5500, // informational since round 2: network floor (1.55 MiB at 1.6 Mbps = 7.9 s) is above it
    tbt: 300,
  },
};
THRESHOLDS.phone = THRESHOLDS.throttled;

// ---------------------------------------------------------------------------
// Static server (GitHub-Pages-like)
// ---------------------------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.geojson': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.pbf': 'application/x-protobuf',
  '.pmtiles': 'application/octet-stream',
  '.woff2': 'font/woff2',
};
const COMPRESSIBLE = new Set([
  '.html',
  '.js',
  '.css',
  '.json',
  '.geojson',
  '.webmanifest',
  '.svg',
  '.pbf',
]);

export const HITS = [];
export async function startServer(dist, port = 0) {
  const gz = new Map();
  const server = http.createServer((req, res) => {
    HITS.push(req.url);
    let url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (url.endsWith('/')) url += 'index.html';
    const file = path.join(dist, url);
    if (!file.startsWith(dist)) return res.writeHead(403).end();
    let st;
    try {
      st = fs.statSync(file);
      if (!st.isFile()) throw new Error('nf');
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
      return;
    }
    const ext = path.extname(file);
    const headers = {
      'content-type': MIME[ext] ?? 'application/octet-stream',
      'cache-control': 'max-age=600',
      etag: `"${st.size}-${st.mtimeMs}"`,
      'accept-ranges': 'bytes',
      'access-control-allow-origin': '*',
    };
    if (req.headers['if-none-match'] === headers.etag) return res.writeHead(304, headers).end();
    const range = req.headers.range?.match(/bytes=(\d*)-(\d*)/);
    if (range) {
      const start = range[1] ? Number(range[1]) : 0;
      const end = range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
      res.writeHead(206, {
        ...headers,
        'content-range': `bytes ${start}-${end}/${st.size}`,
        'content-length': end - start + 1,
      });
      fs.createReadStream(file, { start, end }).pipe(res);
      return;
    }
    if (COMPRESSIBLE.has(ext) && /gzip/.test(req.headers['accept-encoding'] ?? '')) {
      let buf = gz.get(file);
      if (!buf) gz.set(file, (buf = zlib.gzipSync(fs.readFileSync(file), { level: 6 })));
      res.writeHead(200, {
        ...headers,
        'content-encoding': 'gzip',
        'content-length': buf.length,
        vary: 'accept-encoding',
      });
      res.end(buf);
      return;
    }
    res.writeHead(200, { ...headers, 'content-length': st.size });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return { server, url: `http://127.0.0.1:${server.address().port}/` };
}

// ---------------------------------------------------------------------------
// Browser
// ---------------------------------------------------------------------------
function chromiumPath() {
  if (process.env.PLAYWRIGHT_CHROMIUM) return process.env.PLAYWRIGHT_CHROMIUM;
  const dir = path.join(os.homedir(), '.cache/ms-playwright');
  const shells = fs
    .readdirSync(dir)
    .filter((d) => d.startsWith('chromium_headless_shell-'))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  for (const d of shells) {
    const p = path.join(dir, d, 'chrome-headless-shell-linux64/chrome-headless-shell');
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}
const GPU = flag('gpu', 'egl');
const GPU_ARGS = {
  egl: [
    '--use-gl=angle',
    '--use-angle=gl-egl',
    '--ignore-gpu-blocklist',
    '--enable-gpu-rasterization',
  ],
  vulkan: [
    '--use-gl=angle',
    '--use-angle=vulkan',
    '--enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan',
    '--ignore-gpu-blocklist',
    '--enable-gpu-rasterization',
    '--disable-vulkan-surface',
  ],
  swiftshader: [],
}[GPU];

export const PROFILES = {
  desktop: { viewport: { width: 1440, height: 900 }, dsf: 1, cpu: 1, touch: false, netCold: false },
  throttled: {
    viewport: { width: 1440, height: 900 },
    dsf: 1,
    cpu: 4,
    touch: false,
    netCold: true,
  },
  phone: { viewport: { width: 390, height: 844 }, dsf: 3, cpu: 4, touch: true, netCold: true },
};
const NET = {
  latency: 150,
  downloadThroughput: (1.6 * 1e6) / 8,
  uploadThroughput: (0.75 * 1e6) / 8,
};

let browserPromise;
function getBrowser() {
  return (browserPromise ??= chromium.launch({
    headless: true,
    executablePath: chromiumPath(),
    args: [
      ...GPU_ARGS,
      '--enable-precise-memory-info',
      '--js-flags=--expose-gc',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--force-color-profile=srgb',
      '--autoplay-policy=no-user-gesture-required',
    ],
  }));
}

/**
 * In-page instrumentation, installed before any app script runs.
 * window.__p exposes everything the harness reads.
 */
const INSTRUMENT = () => {
  const P = (window.__p = {
    t0: performance.now(),
    longtasks: [],
    loaf: [],
    events: [],
    marks: {},
    frames: null,
    fn: {}, // wrapped map method accounting: name -> {n, ms, max}
    renders: 0,
    idles: 0,
    sourceData: 0,
  });
  const mark = (name) => (P.marks[name] ??= performance.now());
  P.mark = mark;
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) P.longtasks.push({ s: e.startTime, d: e.duration });
    }).observe({ type: 'longtask', buffered: true });
  } catch {
    /* unsupported or racing: ignore */
  }
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) {
        P.loaf.push({
          s: e.startTime,
          d: e.duration,
          block: e.blockingDuration,
          style: e.styleAndLayoutStart ? e.startTime + e.duration - e.styleAndLayoutStart : 0,
          scripts: (e.scripts || []).map((s) => ({
            src:
              (s.sourceFunctionName || '') +
              '@' +
              (s.sourceURL || '').split('/').pop() +
              ':' +
              s.sourceCharPosition,
            kind: s.invokerType,
            d: s.duration,
            forced: s.forcedStyleAndLayoutDuration,
          })),
        });
      }
    }).observe({ type: 'long-animation-frame', buffered: true });
  } catch {
    /* unsupported or racing: ignore */
  }
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries())
        P.events.push({
          n: e.name,
          s: e.startTime,
          d: e.duration,
          pd: e.processingEnd - e.processingStart,
          id: e.interactionId,
        });
    }).observe({ type: 'event', durationThreshold: 16, buffered: true });
  } catch {
    /* unsupported or racing: ignore */
  }
  // frame sampler
  let raf = 0;
  let last = 0;
  P.startFrames = () => {
    P.frames = [];
    last = 0;
    P.pending = 0;
    P.pendingFrames = 0;
    const tick = (t) => {
      if (last) {
        P.frames.push(t - last);
        P.pendingFrames++;
        try {
          if (window.__map && !window.__map.areTilesLoaded()) P.pending++;
        } catch {
          /* unsupported or racing: ignore */
        }
      }
      last = t;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  };
  P.stopFrames = () => {
    cancelAnimationFrame(raf);
    const f = P.frames || [];
    P.frames = null;
    return f;
  };
  // input timestamps (trusted events carry the time the browser received them)
  P.inputs = [];
  for (const type of [
    'pointerdown',
    'pointerup',
    'click',
    'keydown',
    'input',
    'change',
    'touchstart',
    'mousedown',
    'wheel',
  ]) {
    window.addEventListener(type, (e) => P.inputs.push({ type, t: e.timeStamp }), {
      capture: true,
      passive: true,
    });
  }
  // idle-rAF detection: count rAF callbacks scheduled by anyone while we watch
  P.rafCount = 0;
  const origRaf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => {
    P.rafCount++;
    return origRaf(cb);
  };
  // body.ready
  const obs = new MutationObserver(() => {
    if (document.body?.classList.contains('ready')) {
      mark('bodyReady');
      obs.disconnect();
    }
    if (document.querySelector('canvas.maplibregl-canvas')) mark('canvasCreated');
  });
  obs.observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['class'],
  });
  // wrap the map once it is exposed
  const wrapTargets = [
    'queryRenderedFeatures',
    'querySourceFeatures',
    'setFilter',
    'setPaintProperty',
    'setLayoutProperty',
    'setFeatureState',
    'resize',
    'setStyle',
    'getBounds',
    'project',
  ];
  const poll = setInterval(() => {
    const map = window.__map;
    if (!map) return;
    clearInterval(poll);
    mark('mapExposed');
    P.map = map;
    const acc = (name, ms) => {
      const o = (P.fn[name] ??= { n: 0, ms: 0, max: 0 });
      o.n++;
      o.ms += ms;
      if (ms > o.max) o.max = ms;
    };
    for (const m of wrapTargets) {
      const orig = map[m]?.bind(map);
      if (!orig) continue;
      map[m] = (...a) => {
        const t = performance.now();
        try {
          return orig(...a);
        } finally {
          acc(m, performance.now() - t);
        }
      };
    }
    // GeoJSON setData accounting
    for (const id of Object.keys(map.style?.sourceCaches ?? {})) {
      const src = map.getSource(id);
      if (src && typeof src.setData === 'function') {
        const orig = src.setData.bind(src);
        src.setData = (...a) => {
          const t = performance.now();
          try {
            return orig(...a);
          } finally {
            acc('setData:' + id, performance.now() - t);
          }
        };
      }
    }
    map.on('render', () => P.renders++);
    map.on('idle', () => {
      P.idles++;
      mark('firstIdle');
    });
    map.on('sourcedata', () => P.sourceData++);
    // milestone probes (cheap: throttled; stop querying once seen)
    // The style may not be loaded yet when the map is exposed (layers are added on style.load), so the
    // probe resolves its layer lists lazily at probe time instead of snapshotting getStyle() here.
    const MODES_RE = '(coach|tram|subway|suburban|regional|longdistance)';
    const probeDefs = {
      // only the drawn per-mode stroke layers (not route-count / route-badges / hover or focus overlays)
      railPaint: (id) => new RegExp(`^(route|taper)-${MODES_RE}$`).test(id),
      stationMarks: (id) => /^stop-marks-/.test(id),
      closures: (id) => /^closures-.*-(casing|hazard|point)$/.test(id),
      labels: (id) => id === 'city-labels',
    };
    let resolved = null; // getStyle() serialises the whole style: resolve once, as soon as the layers exist
    const resolveProbes = () => {
      if (resolved) return resolved;
      const ids = map.getStyle()?.layers?.map((l) => l.id) ?? [];
      const out = Object.fromEntries(Object.entries(probeDefs).map(([k, f]) => [k, ids.filter(f)]));
      if (out.railPaint.length && out.stationMarks.length) resolved = out;
      return out;
    };
    let lastProbe = 0;
    let probesOff = false;
    const probe = () => {
      const now = performance.now();
      if (probesOff || now - lastProbe < 40) return;
      lastProbe = now;
      // Keep probing until every milestone is seen, or 3 s after the first idle (a milestone that never
      // appears, e.g. closures where there are none in view, must not keep querying for ever).
      if (P.marks.firstIdle && now - P.marks.firstIdle > 3000) probesOff = true;
      const probes = resolveProbes();
      P.probes = probes;
      for (const [name, layers] of Object.entries(probes)) {
        if (P.marks[name] || !layers.length) continue;
        try {
          if (map.queryRenderedFeatures({ layers }).length) {
            mark(name);
            if (P.marks.firstIdle) P.late[name] = true; // first seen only after idle: time is an upper bound
          }
        } catch {
          /* style mid-update */
        }
      }
    };
    P.late = {};
    P.probeNow = () => {
      lastProbe = 0;
      probe();
    };
    map.on('render', probe);
    map.on('idle', () => P.probeNow());
  }, 4);
};

export async function newPage(profileName, { netThrottle = false } = {}) {
  const profile = PROFILES[profileName];
  const browser = await getBrowser();
  const context = await browser.newContext({
    viewport: profile.viewport,
    deviceScaleFactor: profile.dsf,
    hasTouch: profile.touch,
    isMobile: profile.touch,
    serviceWorkers: 'allow',
    locale: 'en-GB',
    timezoneId: 'Europe/Berlin',
  });
  const page = await context.newPage();
  await page.addInitScript(INSTRUMENT);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  if (profile.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpu });
  if (netThrottle) await cdp.send('Network.emulateNetworkConditions', { offline: false, ...NET });
  const requests = new Map();
  cdp.on('Network.requestWillBeSent', (e) =>
    requests.set(e.requestId, {
      url: e.request.url,
      t: e.timestamp,
      type: e.type,
      start: e.timestamp,
      initiator: e.initiator?.type,
      hdrRange: e.request.headers?.Range ?? e.request.headers?.range,
    }),
  );
  cdp.on('Network.responseReceived', (e) => {
    const r = requests.get(e.requestId);
    if (r)
      Object.assign(r, {
        status: e.response.status,
        fromCache: e.response.fromDiskCache || e.response.fromPrefetchCache,
        mime: e.response.mimeType,
        ttfb: e.timestamp,
      });
  });
  cdp.on('Network.loadingFinished', (e) => {
    const r = requests.get(e.requestId);
    if (r) Object.assign(r, { enc: e.encodedDataLength, end: e.timestamp });
  });
  const consoleErrors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200));
  });
  page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + String(e).slice(0, 200)));
  return { page, context, cdp, requests, profile, profileName, consoleErrors };
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------
const dbg = (...a) => process.env.PERF_DEBUG && console.error('  [dbg]', ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export function pct(arr, p) {
  if (!arr.length) return NaN;
  const s = [...arr].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[i];
}
const median = (a) =>
  pct(
    a.filter((x) => x != null && !Number.isNaN(x)),
    50,
  );
const r1 = (x) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : x);

function frameStats(frames) {
  return {
    n: frames.length,
    p50: r1(pct(frames, 50)),
    p95: r1(pct(frames, 95)),
    max: r1(Math.max(0, ...frames)),
    dropped: frames.filter((f) => f > 25).length,
  };
}

async function waitReady(page, timeout = 60000) {
  await page.waitForSelector('body.ready', { timeout, state: 'attached' });
}
/** Resolves when the map is idle (loaded, not moving) after `since` idle events, then two animation frames. */
export async function waitIdle(page, { since = 0, timeout = 30000 } = {}) {
  await page.waitForFunction(
    (n) => {
      const m = window.__map;
      window.__waitStart ??= performance.now();
      const ok =
        !!m &&
        m.loaded() &&
        !m.isMoving() &&
        (window.__p.idles > n || performance.now() - window.__waitStart > 1500);
      if (ok) window.__waitStart = undefined;
      return ok;
    },
    since,
    { timeout, polling: 'raf' },
  );
}
export const idleCount = (page) => page.evaluate(() => window.__p.idles);
const T = (page) => page.evaluate(() => performance.now());

/** Long tasks / LoAF inside [from, to] (performance.now() ms). */
async function windowStats(page, from, to) {
  return page.evaluate(
    ([from, to]) => {
      const P = window.__p;
      const lt = P.longtasks.filter((x) => x.s >= from && x.s <= to);
      const loaf = P.loaf.filter((x) => x.s >= from && x.s <= to);
      return {
        longtasks: lt.length,
        longMax: Math.max(0, ...lt.map((x) => x.d)),
        blocking: lt.reduce((a, x) => a + Math.max(0, x.d - 50), 0),
        loaf: loaf
          .map((x) => ({ d: x.d, scripts: x.scripts.sort((a, b) => b.d - a.d).slice(0, 3) }))
          .sort((a, b) => b.d - a.d)
          .slice(0, 3),
      };
    },
    [from, to],
  );
}

export const CITIES = {
  hannover: { lat: 52.3759, lon: 9.732, name: 'Hannover' },
  berlin: { lat: 52.5251, lon: 13.3694, name: 'Berlin' },
  hamburg: { lat: 53.553, lon: 10.0067, name: 'Hamburg' },
  koeln: { lat: 50.9432, lon: 6.9586, name: 'Köln' },
  muenchen: { lat: 48.1402, lon: 11.5586, name: 'München' },
  ruhr: { lat: 51.4556, lon: 7.0116, name: 'Ruhrgebiet (Essen)' },
  rheinmain: { lat: 50.1071, lon: 8.6637, name: 'Rhein-Main (Frankfurt)' },
  altmark: { lat: 52.75, lon: 11.45, name: 'Altmark (rural)' },
};
/** The app's hash format is zoom/lat/lon (src/state.ts). */
export const hashFor = (c, z) => `#${z}/${c.lat}/${c.lon}`;

const results = []; // {scenario, profile, metrics:[{key, value, unit, limit, op, pass, note}], detail}
export function record(scenario, profile, metrics, detail = {}) {
  results.push({ scenario, profile, metrics, detail });
}
/** metric helper: op 'le' => PASS if value <= limit */
/**
 * Metric record. `extra.old` = the limit used in rounds 0/1 when a limit was revised, printed next to the
 * current one; `extra.info` = informational: shown with a limit but never counted as PASS/FAIL.
 */
const M = (key, value, unit, limit = null, op = 'le', note, extra = {}) => {
  const ok = Number.isFinite(value) ? (op === 'le' ? value <= limit : value >= limit) : false;
  return {
    key,
    value: r1(value),
    unit,
    limit,
    op,
    oldLimit: extra.old ?? null,
    informational: !!extra.info,
    pass: limit == null || extra.info ? null : ok,
    infoOk: extra.info && limit != null ? ok : null,
    note,
  };
};

// ---------------------------------------------------------------------------
// External dependencies are pinned so runs are deterministic:
//  * tiles.openfreemap.org (the basemap) is record/replayed from a disk cache
//    (first run fetches it from the real CDN) with a synthetic latency;
//  * the Transitous API (geocode/plan/stoptimes) is answered from fixtures.
// ---------------------------------------------------------------------------
const OUT = path.resolve(flag('out', DEFAULT_OUT));
const CACHE_DIR = path.join(OUT, 'basemap-cache');
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(CACHE_DIR, { recursive: true });

/** The pinned basemap's answer to `url`, recorded on first use; null when it cannot be had. */
async function basemapAnswer(url, netThrottle) {
  const wait = netThrottle ? 150 : 40;
  const key = path.join(CACHE_DIR, Buffer.from(url).toString('base64url').slice(-120));
  let rec;
  if (fs.existsSync(key + '.bin')) {
    rec = {
      body: fs.readFileSync(key + '.bin'),
      type: fs.readFileSync(key + '.type', 'utf8'),
      status: Number(fs.readFileSync(key + '.status', 'utf8')),
    };
  } else {
    try {
      const res = await fetch(url);
      const body = Buffer.from(await res.arrayBuffer());
      rec = {
        body,
        type: res.headers.get('content-type') ?? 'application/octet-stream',
        status: res.status,
      };
      if (res.status === 200 || res.status === 204 || res.status === 404) {
        fs.writeFileSync(key + '.bin', body);
        fs.writeFileSync(key + '.type', rec.type);
        fs.writeFileSync(key + '.status', String(rec.status));
      }
    } catch {
      return null;
    }
  }
  // synthetic latency (+ transfer time when the network profile is throttled)
  await sleep(wait + (netThrottle ? (rec.body.length / NET.downloadThroughput) * 1000 : 0));
  return {
    status: rec.status,
    body: rec.body,
    headers: {
      'content-type': rec.type,
      'access-control-allow-origin': '*',
      'cache-control': 'max-age=600',
      ...(rec.body[0] === 0x1f && rec.body[1] === 0x8b ? { 'content-encoding': 'gzip' } : {}),
    },
  };
}

export async function installRoutes(ctx, profileName, { netThrottle = false } = {}) {
  await ctx.route(/^https:\/\/tiles\.openfreemap\.org\//, async (route) => {
    const answer = await basemapAnswer(route.request().url(), netThrottle);
    if (!answer) return route.abort();
    await route.fulfill(answer).catch(() => {});
  });
  await installTransitous(ctx);
}

/**
 * The same pinned answers for a warm load. `context.route` turns the browser's
 * HTTP cache off, so a "warm" load through it fetched everything again; CDP
 * interception of the two outside hosts leaves the cache on for the site
 * itself. It reaches the map's workers too.
 */
async function installCachingRoutes(cdp) {
  cdp.on('Fetch.requestPaused', async ({ requestId, request }) => {
    const answer = request.url.startsWith('https://api.transitous.org/')
      ? await transitousAnswer(request.url)
      : await basemapAnswer(request.url, false);
    await (
      answer
        ? cdp.send('Fetch.fulfillRequest', {
            requestId,
            responseCode: answer.status,
            responseHeaders: Object.entries(answer.headers).map(([name, value]) => ({
              name,
              value,
            })),
            body: Buffer.from(answer.body).toString('base64'),
          })
        : cdp.send('Fetch.failRequest', { requestId, errorReason: 'Failed' })
    ).catch(() => {});
  });
  await cdp.send('Fetch.enable', {
    patterns: [
      { urlPattern: 'https://tiles.openfreemap.org/*' },
      { urlPattern: 'https://api.transitous.org/*' },
    ],
  });
}

// ---------------------------------------------------------------------------
// Scenario: cold / warm page load
// ---------------------------------------------------------------------------
export const LOAD_VIEWS = {
  default: { hash: '', label: 'default view (#7/52.63/9.73)' },
  regional: { hash: '#7.69/51.6/9.8', label: 'regional deep link z7.69' },
  hannover: { hash: hashFor(CITIES.hannover, 14), label: 'Hannover z14' },
  berlin: { hash: hashFor(CITIES.berlin, 14), label: 'Berlin z14' },
  koeln: { hash: hashFor(CITIES.koeln, 14), label: 'Köln z14' },
};

export async function loadOnce(profileName, base, view, { warmCtx, netThrottle }) {
  let h;
  if (warmCtx) h = warmCtx;
  else h = await newPage(profileName, { netThrottle });
  const { page, context, requests } = h;
  if (!warmCtx) await installRoutes(context, profileName, { netThrottle });
  // Going to the address already shown only moves the hash: no load at all.
  if (warmCtx) await page.goto('about:blank');
  requests.clear();
  const url = base + view.hash;
  const t0 = Date.now();
  const hits0 = HITS.length;
  await page.goto(url, { waitUntil: 'commit' });
  await waitReady(page, 90000);
  // wait for idle + give milestone probes a moment
  await page.waitForFunction(() => window.__p?.marks.firstIdle, null, {
    timeout: 90000,
    polling: 100,
  });
  await page.waitForFunction(() => window.__map.loaded() && !window.__map.isMoving(), null, {
    timeout: 90000,
    polling: 100,
  });
  // milestones that were only detectable after idle: poll the probe for up to 3 s (rail paint must always be found)
  for (let i = 0; i < 20; i++) {
    const seen = await page.evaluate(() => {
      window.__p.probeNow?.();
      return !!window.__p.marks.railPaint && !!window.__p.marks.stationMarks;
    });
    if (seen) break;
    await sleep(150);
  }
  await sleep(netThrottle ? 400 : 250);
  const data = await page.evaluate(() => {
    const P = window.__p;
    const nav = performance.getEntriesByType('navigation')[0];
    const paint = Object.fromEntries(
      performance.getEntriesByType('paint').map((e) => [e.name, e.startTime]),
    );
    const res = performance.getEntriesByType('resource').map((e) => ({
      n: e.name.replace(location.origin, ''),
      s: e.startTime,
      rs: e.responseStart,
      e: e.responseEnd,
      tx: e.transferSize,
      dec: e.decodedBodySize,
      init: e.initiatorType,
    }));
    const scripts = res.filter((r) => /\.js(\?|$)/.test(r.n));
    const lt = P.longtasks;
    // TBT between FCP and the last milestone
    const fcp = paint['first-contentful-paint'] ?? 0;
    return {
      marks: P.marks,
      late: P.late,
      nav: { ttfb: nav.responseStart, dcl: nav.domContentLoadedEventEnd, load: nav.loadEventEnd },
      paint,
      res,
      jsEnd: scripts.length ? Math.max(...scripts.map((s) => s.e)) : null,
      longtasks: lt,
      fcp,
      renders: P.renders,
      fn: P.fn,
      heap: performance.memory?.usedJSHeapSize ?? null,
      loaf: P.loaf.sort((a, b) => b.d - a.d).slice(0, 4),
      dom: document.querySelectorAll('*').length,
    };
  });
  const end = Math.max(data.marks.firstIdle ?? 0, data.marks.bodyReady ?? 0);
  const tbt = data.longtasks
    .filter((x) => x.s >= data.fcp && x.s <= end + 50)
    .reduce((a, x) => a + Math.max(0, x.d - 50), 0);
  const tbtAll = data.longtasks
    .filter((x) => x.s <= end + 50)
    .reduce((a, x) => a + Math.max(0, x.d - 50), 0);
  const reqs = [...requests.values()].filter((r) => r.url.startsWith('http'));
  const classify = (u) =>
    u.includes('openfreemap')
      ? 'basemap'
      : u.includes('rail.pmtiles')
        ? 'rail-tiles'
        : /\/fonts\//.test(u)
          ? 'fonts'
          : /\/logos\//.test(u)
            ? 'logos'
            : /\.json|geojson/.test(u)
              ? 'json'
              : /\.js/.test(u)
                ? 'js'
                : /\.css/.test(u)
                  ? 'css'
                  : 'other';
  const byClass = {};
  for (const r of reqs) {
    const c = classify(r.url);
    const o = (byClass[c] ??= { n: 0, bytes: 0 });
    o.n++;
    o.bytes += r.enc ?? 0;
  }
  const out = {
    view: view.label,
    bodyReady: data.marks.bodyReady,
    canvasCreated: data.marks.canvasCreated,
    mapExposed: data.marks.mapExposed,
    railPaint: data.marks.railPaint ?? null,
    lateMarks: Object.keys(data.late ?? {}).join(','),
    stationMarks: data.marks.stationMarks ?? null,
    closures: data.marks.closures ?? null,
    labels: data.marks.labels ?? null,
    firstIdle: data.marks.firstIdle,
    fcp: data.fcp,
    jsEnd: data.jsEnd,
    ttfb: data.nav.ttfb,
    tbt,
    tbtAll,
    longtasks: data.longtasks.filter((x) => x.s <= end + 50).length,
    longMax: Math.max(0, ...data.longtasks.filter((x) => x.s <= end + 50).map((x) => x.d)),
    nReq: reqs.length,
    bytes: reqs.reduce((a, r) => a + (r.enc ?? 0), 0),
    byClass,
    reqs: reqs
      .map((r) => ({
        url: r.url.replace(base, '/').replace('https://tiles.openfreemap.org', 'ofm:'),
        type: r.type,
        enc: r.enc ?? 0,
        status: r.status,
        start: r.start,
        end: r.end,
        range: r.hdrRange,
        cache: !!r.fromCache,
      }))
      .sort((a, b) => a.start - b.start),
    res: data.res,
    loaf: data.loaf,
    dom: data.dom,
    serverHits: HITS.length - hits0,
    consoleErrors: h.consoleErrors.slice(),
    wall: Date.now() - t0,
  };
  const t00 = Math.min(...reqs.map((r) => r.start));
  for (const r of out.reqs) {
    r.start = r5(r.start - t00);
    r.end = r5(r.end - t00);
  }
  if (!warmCtx) await context.close();
  return out;
}
const r5 = (x) => Math.round(x * 1000) / 1000;
const agg = (arr, key) => median(arr.map((a) => a[key]).filter((v) => v != null));

async function scenarioColdLoad(profileName, base, { runs, views }) {
  const prof = PROFILES[profileName];
  const th = THRESHOLDS[profileName];
  const net = prof.netCold;
  for (const viewKey of views) {
    const view = LOAD_VIEWS[viewKey];
    const n =
      viewKey === 'default'
        ? runs
        : Math.max(3, Math.min(runs, profileName === 'desktop' ? runs : 3));
    const samples = [];
    for (let i = 0; i < n; i++)
      samples.push(await loadOnce(profileName, base, view, { netThrottle: net }));
    const med = (k) => agg(samples, k);
    const ovl = median(
      samples.map((s) =>
        Math.max(s.railPaint ?? NaN, s.stationMarks ?? 0, s.closures ?? 0, s.labels ?? 0),
      ),
    );
    const metrics = [
      M('ttfb-html', med('ttfb'), 'ms'),
      M('js-loaded', med('jsEnd'), 'ms'),
      M('map-canvas-created', med('canvasCreated'), 'ms'),
      M('body.ready', med('bodyReady'), 'ms', th.bodyReady, 'le', undefined, {
        old: th.oldBodyReady,
      }),
      M('rail-lines-painted', med('railPaint'), 'ms', th.railPaint),
      M('station-marks', med('stationMarks'), 'ms'),
      M('closures', med('closures'), 'ms', null, 'le', 'null when no closure feature in view'),
      M('labels', med('labels'), 'ms'),
      M(
        'overlays-all-drawn',
        ovl,
        'ms',
        th.overlays,
        'le',
        net
          ? `informational: network floor ${r1((med('bytes') * 8) / 1.6e6)} s for ${r1(med('bytes') / 1024)} KiB at 1.6 Mbps`
          : undefined,
        { info: net },
      ),
      ...(net
        ? [
            M(
              'network floor for transferred bytes (info)',
              ((med('bytes') * 8) / 1.6e6) * 1000,
              'ms',
            ),
          ]
        : []),
      M('first-idle', med('firstIdle'), 'ms'),
      M('TBT', med('tbt'), 'ms', th.tbt),
      M('TBT(all, from nav start)', med('tbtAll'), 'ms'),
      M('longest-task', med('longMax'), 'ms'),
      M('requests', med('nReq'), '#'),
      M('transferred', med('bytes') / 1024, 'KiB'),
    ];
    record(`cold-load:${viewKey}`, profileName, metrics, {
      runs: n,
      net,
      samples: samples.map((smp) =>
        Object.fromEntries(
          Object.entries(smp).filter(([k]) => !['reqs', 'res', 'loaf'].includes(k)),
        ),
      ),
      reqs: samples[0].reqs,
      loaf: samples[0].loaf,
      view: view.label,
    });
    // one warm sample (HTTP cache warm, same context)
    if (viewKey === 'default' || viewKey === 'hannover') {
      const warmSamples = [];
      const h = await newPage(profileName, { netThrottle: false });
      await installCachingRoutes(h.cdp);
      await loadOnce(profileName, base, view, { warmCtx: h });
      for (let i = 0; i < Math.min(3, runs); i++)
        warmSamples.push(await loadOnce(profileName, base, view, { warmCtx: h }));
      await h.context.close();
      const wm = (k) => agg(warmSamples, k);
      record(
        `warm-load:${viewKey}`,
        profileName,
        [
          M('body.ready', wm('bodyReady'), 'ms', th.bodyReady, 'le', undefined, {
            old: th.oldBodyReady,
          }),
          M('rail-lines-painted', wm('railPaint'), 'ms', th.railPaint),
          M(
            'overlays-all-drawn',
            median(
              warmSamples.map((s) =>
                Math.max(s.railPaint ?? NaN, s.stationMarks ?? 0, s.closures ?? 0, s.labels ?? 0),
              ),
            ),
            'ms',
            th.overlays,
          ),
          M('TBT', wm('tbt'), 'ms', th.tbt),
          M('requests reaching the server', median(warmSamples.map((s) => s.serverHits)), '#'),
          M('requests (incl. cache)', median(warmSamples.map((s) => s.nReq)), '#'),
        ],
        { runs: warmSamples.length },
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Transitous fixtures (geocode / plan / stoptimes) - shapes copied from e2e/planner.mjs
// ---------------------------------------------------------------------------
function polyline(points) {
  let lat = 0,
    lon = 0,
    enc = '';
  for (const p of points) {
    const nl = Math.round(p.lat * 1e5),
      no = Math.round(p.lon * 1e5);
    for (let v of [nl - lat, no - lon]) {
      v = v < 0 ? ~(v << 1) : v << 1;
      while (v >= 0x20) {
        enc += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
        v >>= 5;
      }
      enc += String.fromCharCode(v + 63);
    }
    lat = nl;
    lon = no;
  }
  return { points: enc, precision: 5 };
}
function planFixture() {
  const stop = (name, lon, lat = 52.3759, track = null) => ({
    name,
    stopId: name,
    lon,
    lat,
    track,
    tz: 'Europe/Berlin',
  });
  const pts = [
    stop('Origin', 9.724),
    stop('Hannover Hbf', 9.732),
    stop('Lehrte', 9.974, 52.376, '2'),
    stop('Lehrte tram', 9.976, 52.377, '4'),
    stop('East', 10.12, 52.36, '1'),
    stop('Destination', 10.2, 52.35),
  ];
  const time = (c) => `2026-10-03T${c}:00+02:00`;
  const leg = (mode, from, to, s, e, d, geo = true) => ({
    mode,
    duration: d,
    routeShortName: mode === 'WALK' ? '' : 'RE1',
    routeColor: 'ff0000',
    agencyName: 'Fixture rail',
    from: { ...from, departure: time(s) },
    to: { ...to, arrival: time(e) },
    ...(geo ? { legGeometry: polyline(densify(from, to)) } : {}),
  });
  function densify(a, b) {
    const out = [];
    for (let i = 0; i <= 120; i++)
      out.push({
        lat: a.lat + ((b.lat - a.lat) * i) / 120 + Math.sin(i / 7) * 0.002,
        lon: a.lon + ((b.lon - a.lon) * i) / 120,
      });
    return out;
  }
  const [o, c, l1, l2, e, d] = pts;
  const itins = [];
  for (let k = 0; k < 6; k++) {
    const sh = (m) => {
      const [h, mm] = m.split(':').map(Number);
      const t = h * 60 + mm + k * 15;
      return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
    };
    itins.push({
      startTime: time(sh('08:55')),
      endTime: time(sh('10:00')),
      duration: 3900,
      transfers: 2,
      legs: [
        leg('WALK', o, c, sh('08:55'), sh('09:00'), 300),
        leg('REGIONAL_RAIL', c, l1, sh('09:00'), sh('09:20'), 1200),
        leg('WALK', l1, l2, sh('09:20'), sh('09:23'), 180),
        leg('REGIONAL_RAIL', l2, e, sh('09:25'), sh('09:40'), 900),
        leg('REGIONAL_RAIL', e, d, sh('09:45'), sh('10:00'), 900),
      ],
    });
  }
  return { itineraries: itins, direct: [] };
}
const PLACES = [
  {
    type: 'STOP',
    id: 'hbf',
    name: 'Hannover Hbf',
    lat: 52.3759,
    lon: 9.732,
    modes: ['REGIONAL_RAIL'],
  },
  { type: 'PLACE', category: 'place_city', name: 'Hannover', lat: 52.37, lon: 9.73 },
  {
    type: 'STOP',
    id: 'hbf2',
    name: 'Hannover Hbf (Busbahnhof)',
    lat: 52.377,
    lon: 9.74,
    modes: ['BUS'],
  },
  { type: 'ADDRESS', name: 'Hannover Hauptbahnhof 1', lat: 52.376, lon: 9.74 },
].map((p) => ({
  ...p,
  areas: [{ name: 'Hannover', adminLevel: 8, default: true }],
  country: 'DE',
}));
async function transitousAnswer(url) {
  const u = new URL(url);
  await sleep(60); // typical API latency, not throttled: this is not what is being measured
  const json = (value, status = 200) => ({
    status,
    body: JSON.stringify(value),
    headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
  });
  if (u.pathname.endsWith('/geocode')) return json(PLACES);
  if (u.pathname.endsWith('/reverse-geocode')) return json(PLACES.slice(0, 1));
  if (u.pathname.endsWith('/plan')) return json(planFixture());
  if (u.pathname.endsWith('/stoptimes')) {
    const mk = (i) => ({
      routeShortName: ['RE 2', 'RB 41', 'ICE 12', 'S 1', 'RE 70', 'RB 33'][i % 6],
      routeColor: '',
      headsign: 'Somewhere ' + i,
      mode: 'REGIONAL_RAIL',
      realTime: i % 2 === 0,
      place: {
        scheduledDeparture: new Date(Date.now() + i * 600000).toISOString(),
        departure: new Date(Date.now() + i * 600000 + (i % 3) * 120000).toISOString(),
        track: String(1 + i),
        tz: 'Europe/Berlin',
      },
    });
    return json({ stopTimes: Array.from({ length: 6 }, (_, i) => mk(i)) });
  }
  return json({}, 404);
}
async function installTransitous(ctx) {
  await ctx.route(/^https:\/\/api\.transitous\.org\//, async (route) => {
    await route.fulfill(await transitousAnswer(route.request().url())).catch(() => {});
  });
}

// ---------------------------------------------------------------------------
// Shared scenario plumbing: open a warm app at a view
// ---------------------------------------------------------------------------
export async function openApp(profileName, base, hashStr = '', { query = '' } = {}) {
  const h = await newPage(profileName);
  await installRoutes(h.context, profileName);
  await h.page.goto(`${base}${query}${hashStr}`, { waitUntil: 'commit' });
  await waitReady(h.page, 90000);
  await waitIdle(h.page, { since: 0, timeout: 90000 });
  await sleep(300);
  return h;
}
/** Visible map box (excluding the desktop sidebar overlap) in CSS px. */
export async function mapRect(page) {
  return page.evaluate(() => {
    const r = document.getElementById('map').getBoundingClientRect();
    const sb = document.getElementById('sidebar')?.getBoundingClientRect();
    const left =
      sb &&
      sb.width > 0 &&
      sb.right > r.left &&
      sb.left <= r.left + 2 &&
      sb.height > innerHeight * 0.5 &&
      innerWidth > 820
        ? Math.max(r.left, sb.right) + 40
        : r.left + 20;
    return {
      x: left,
      y: r.top + 60,
      w: r.right - left - 70,
      h: Math.min(r.height, innerHeight) - 160,
    };
  });
}
export const jump = (page, c, z) =>
  page.evaluate(
    ([c, z]) => void window.__map.jumpTo({ center: [c.lon, c.lat], zoom: z, bearing: 0, pitch: 0 }),
    [c, z],
  );

/** Time `fn` (which triggers motion) until moveend, sampling frames; then time to idle.  */
export async function measureMotion(h, fn, { settleTimeout = 30000, idleTimeout = 25000 } = {}) {
  const { page } = h;
  const idle0 = await idleCount(page);
  await page.evaluate(() => {
    const P = window.__p;
    P.moveEnd = null;
    P.reqBefore = 0;
    window.__map.once('moveend', () => (P.moveEnd = performance.now()));
    P.startFrames();
    P.fn_before = JSON.parse(JSON.stringify(P.fn));
    P.renders0 = P.renders;
  });
  h.requests.clear();
  const t0 = await T(page);
  dbg('motion start');
  await fn();
  dbg('fn done');
  await page.waitForFunction(() => window.__p.moveEnd != null, null, {
    timeout: settleTimeout,
    polling: 'raf',
  });
  const frames = await page.evaluate(() => window.__p.stopFrames());
  // keep sampling nothing; now wait for idle
  const moveEnd = await page.evaluate(() => window.__p.moveEnd);
  await page
    .waitForFunction(
      (n) => window.__map.loaded() && !window.__map.isMoving() && window.__p.idles > n,
      idle0,
      { timeout: idleTimeout, polling: 'raf' },
    )
    .catch(() => {});
  const idleAt = await T(page);
  dbg('idle', Math.round(idleAt - moveEnd));
  const st = await windowStats(page, t0, moveEnd);
  const post = await windowStats(page, moveEnd, idleAt);
  const fnDelta = await page.evaluate(() => {
    const P = window.__p,
      out = {};
    for (const [k, v] of Object.entries(P.fn)) {
      const b = P.fn_before[k] ?? { n: 0, ms: 0 };
      if (v.n - b.n > 0)
        out[k] = {
          n: v.n - b.n,
          ms: Math.round((v.ms - b.ms) * 10) / 10,
          max: Math.round(v.max * 10) / 10,
        };
    }
    return out;
  });
  const tiles = [...h.requests.values()].filter((r) => /rail\.pmtiles|openfreemap/.test(r.url));
  return {
    frames,
    dur: moveEnd - t0,
    toIdle: idleAt - moveEnd,
    motion: st,
    post,
    fn: fnDelta,
    nTileReq: tiles.length,
    tileBytes: tiles.reduce((a, r) => a + (r.enc ?? 0), 0),
    renders: await page.evaluate(() => window.__p.renders - window.__p.renders0),
  };
}
function summarizeMotion(samples, th) {
  const frames = samples.flatMap((s) => s.frames);
  const fs_ = frameStats(frames);
  const dur = samples.reduce((a, s) => a + s.dur, 0) / 1000;
  const lt = samples.reduce((a, s) => a + s.motion.longtasks, 0);
  const lt5 = dur > 0 ? (lt / dur) * 5 : 0;
  const idleMed = median(samples.map((s) => s.toIdle));
  const idleMax = Math.max(...samples.map((s) => s.toIdle));
  return [
    M('frame p50', fs_.p50, 'ms'),
    M('frame p95', fs_.p95, 'ms', th.frameP95),
    M('frame max', fs_.max, 'ms', th.frameMax),
    M('frames>25ms', fs_.dropped, '#', null, 'le', `of ${fs_.n}`),
    M('long tasks /5s', lt5, '#', th.longTasksPer5s),
    M('longest task in motion', Math.max(...samples.map((s) => s.motion.longMax)), 'ms'),
    M('moveend→idle p50', idleMed, 'ms', th.idleAfterMove),
    M('moveend→idle max', idleMax, 'ms'),
  ];
}
const mergeFn = (samples) => {
  const out = {};
  for (const s of samples)
    for (const [k, v] of Object.entries(s.fn)) {
      const o = (out[k] ??= { n: 0, ms: 0, max: 0 });
      o.n += v.n;
      o.ms = r1(o.ms + v.ms);
      o.max = Math.max(o.max, v.max);
    }
  return out;
};

// ---------------------------------------------------------------------------
// Scenario: zoom
// ---------------------------------------------------------------------------
async function scenarioZoom(profileName, base, { runs }) {
  const th = THRESHOLDS[profileName];
  const places = profileName === 'desktop' ? ['ruhr', 'altmark'] : ['ruhr'];
  if (has('quick')) places.splice(1);
  for (const placeKey of places) {
    const c = CITIES[placeKey];
    // A: scripted chain with easeTo (900 ms) z5 -> 7 -> 10 -> 14 -> 17 and back; first pass = cold tiles for that zoom, second = warm.
    const h = await openApp(profileName, base, hashFor(c, 5));
    const steps = [7, 10, 14, 17];
    const cold = {},
      warm = {};
    for (const phase of profileName === 'desktop' ? ['cold', 'warm'] : ['cold']) {
      await jump(h.page, c, 5);
      await waitIdle(h.page, { since: await idleCount(h.page) });
      for (const z of steps) {
        const s = await measureMotion(h, () =>
          h.page.evaluate((z) => void window.__map.easeTo({ zoom: z, duration: 900 }), z),
        );
        (phase === 'cold' ? cold : warm)[z] = s;
      }
      // and back down
      for (const z of [14, 10, 7, 5]) {
        const s = await measureMotion(h, () =>
          h.page.evaluate((z) => void window.__map.easeTo({ zoom: z, duration: 900 }), z),
        );
        (phase === 'cold' ? cold : warm)['down' + z] = s;
      }
    }
    for (const [phase, set] of [
      ['cold-tiles', cold],
      ['warm-tiles', warm],
    ]) {
      const samples = Object.values(set);
      if (!samples.length) continue;
      const m = summarizeMotion(samples, th);
      if (phase === 'cold-tiles')
        m.push(
          M(
            'cold dense-city worst step moveend→idle (own 1500 ms line)',
            Math.max(...samples.map((x) => x.toIdle)),
            'ms',
            1500,
            'le',
            'requester-revised: cold Ruhr tiles reported separately, p50 line unchanged',
          ),
        );
      // per-step idle table in detail
      record(`zoom-chain:${placeKey}:${phase}`, profileName, m, {
        perStep: Object.fromEntries(
          Object.entries(set).map(([k, s]) => [
            k,
            {
              frames: frameStats(s.frames),
              toIdle: r1(s.toIdle),
              longtasks: s.motion.longtasks,
              longMax: r1(s.motion.longMax),
              post: s.post,
              nTileReq: s.nTileReq,
              tileKB: Math.round(s.tileBytes / 1024),
              loaf: s.motion.loaf,
            },
          ]),
        ),
        fn: mergeFn(samples),
      });
    }
    await h.context.close();
  }
  // B: user-input driven: wheel, dblclick, +/- button, pinch-like (ctrl+wheel)
  const c = CITIES.ruhr;
  const h = await openApp(profileName, base, hashFor(c, 9));
  const { page } = h;
  const mr = await mapRect(page);
  const cx = Math.round(mr.x + mr.w / 2),
    cy = Math.round(mr.y + mr.h / 2);
  const inputs = {
    wheel: async () => {
      await page.mouse.move(cx, cy);
      for (let i = 0; i < 8; i++) {
        await page.mouse.wheel(0, -120);
        await sleep(30);
      }
    },
    dblclick: async () => {
      await page.mouse.dblclick(cx, cy);
    },
    'plus-button': async () => {
      await page.click('.maplibregl-ctrl-zoom-in');
    },
    'minus-button': async () => {
      await page.click('.maplibregl-ctrl-zoom-out');
    },
    flyTo: async () => {
      await page.evaluate(
        () => void window.__map.flyTo({ center: [8.66, 50.11], zoom: 13, speed: 1.2 }),
      );
    },
    'pinch(ctrl+wheel)': async () => {
      await page.mouse.move(cx, cy);
      await page.keyboard.down('Control');
      for (let i = 0; i < 10; i++) {
        await page.mouse.wheel(0, -40);
        await sleep(16);
      }
      await page.keyboard.up('Control');
    },
  };
  const bySamples = {};
  for (let r = 0; r < Math.max(2, Math.min(runs, 3)); r++) {
    for (const [name, fn] of Object.entries(inputs)) {
      if (PROFILES[profileName].touch && /wheel|pinch/.test(name)) continue;
      if (profileName === 'phone' && name === 'wheel') {
        /* still fine with mouse events */
      }
      await jump(page, c, 9);
      await waitIdle(page, { since: await idleCount(page) });
      const s = await measureMotion(h, fn);
      (bySamples[name] ??= []).push(s);
    }
  }
  for (const [name, samples] of Object.entries(bySamples)) {
    record(`zoom-input:${name}`, profileName, summarizeMotion(samples, th), {
      fn: mergeFn(samples),
      runs: samples.length,
      loaf: samples
        .map((s) => s.motion.loaf)
        .flat()
        .slice(0, 3),
    });
  }
  await h.context.close();
}

// ---------------------------------------------------------------------------
// Scenario: pan (mouse drag / touch drag), hover
// ---------------------------------------------------------------------------
async function touchDrag(h, from, to, steps = 36, gap = 16) {
  const { cdp } = h;
  const pt = (x, y, id = 1) => [{ x, y, id, radiusX: 4, radiusY: 4, force: 1 }];
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: pt(from[0], from[1]),
  });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: pt(
        from[0] + ((to[0] - from[0]) * i) / steps,
        from[1] + ((to[1] - from[1]) * i) / steps,
      ),
    });
    await sleep(gap);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
export async function mouseDrag(h, from, to, steps = 36, gap = 16) {
  const { page } = h;
  await page.mouse.move(from[0], from[1]);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(
      from[0] + ((to[0] - from[0]) * i) / steps,
      from[1] + ((to[1] - from[1]) * i) / steps,
    );
    await sleep(gap);
  }
  await page.mouse.up();
}
function pendingFrac(page) {
  return page.evaluate(() =>
    window.__p.pendingFrames ? window.__p.pending / window.__p.pendingFrames : 0,
  );
}

async function scenarioPan(profileName, base) {
  const th = THRESHOLDS[profileName];
  const prof = PROFILES[profileName];
  const places = has('all-places')
    ? ['ruhr', 'berlin', 'hamburg', 'muenchen', 'rheinmain']
    : profileName === 'desktop'
      ? ['ruhr', 'berlin', 'muenchen']
      : ['ruhr'];
  const zooms = [8, 11, 14];
  /** Strokes inside the visible map area (phone: the sheet covers the lower half, desktop: the sidebar the left). */
  const strokesFor = (r) => {
    const mx = (f) => r.x + r.w * f,
      my = (f) => r.y + r.h * f;
    return [
      [
        [mx(0.85), my(0.5)],
        [mx(0.15), my(0.5)],
      ],
      [
        [mx(0.5), my(0.75)],
        [mx(0.5), my(0.25)],
      ],
      [
        [mx(0.15), my(0.4)],
        [mx(0.85), my(0.6)],
      ],
    ];
  };
  const all = {};
  for (const placeKey of places) {
    const c = CITIES[placeKey];
    const h = await openApp(profileName, base, hashFor(c, 8));
    const strokes = strokesFor(await mapRect(h.page));
    for (const z of zooms) {
      await jump(h.page, c, z);
      await waitIdle(h.page, { since: await idleCount(h.page) });
      const samples = [];
      let pend = [];
      for (let rep = 0; rep < 1; rep++) {
        for (const [a, b] of strokes) {
          const s = await measureMotion(h, () =>
            prof.touch ? touchDrag(h, a, b) : mouseDrag(h, a, b),
          );
          pend.push(await pendingFrac(h.page));
          samples.push(s);
        }
      }
      (all[`z${z}`] ??= []).push(
        ...samples.map((s) => ({ ...s, place: placeKey, pend: pend.shift() })),
      );
    }
    await h.context.close();
  }
  for (const [zk, samples] of Object.entries(all)) {
    const m = summarizeMotion(samples, th);
    m.push(M('frames with tiles pending', median(samples.map((s) => s.pend)) * 100, '%'));
    record(`pan:${zk}`, profileName, m, {
      places,
      runs: samples.length,
      perPlace: Object.fromEntries(
        places.map((pk) => [
          pk,
          frameStats(samples.filter((s) => s.place === pk).flatMap((s) => s.frames)),
        ]),
      ),
      fn: mergeFn(samples),
      loaf: samples
        .map((s) => s.motion.loaf)
        .flat()
        .sort((a, b) => b.d - a.d)
        .slice(0, 3),
    });
  }
}

async function scenarioHover(profileName, base) {
  const th = THRESHOLDS[profileName];
  if (PROFILES[profileName].touch) return; // no hover on touch devices (the handler bails out)
  const out = [];
  for (const [placeKey, z] of [
    ['hannover', 11],
    ['hannover', 14],
    ['ruhr', 12],
  ]) {
    const c = CITIES[placeKey];
    const h = await openApp(profileName, base, hashFor(c, z));
    const { page } = h;
    const vp = PROFILES[profileName].viewport;
    await page.evaluate(() => {
      window.__p.fn_before = JSON.parse(JSON.stringify(window.__p.fn));
      window.__p.events.length = 0;
      window.__p.startFrames();
    });
    const t0 = await T(page);
    // two sweeps across the viewport, 360 moves at ~60 Hz
    for (let sweep = 0; sweep < 2; sweep++) {
      for (let i = 0; i < 180; i++) {
        const x = 330 + ((vp.width - 400) * i) / 180;
        const y = vp.height * (0.35 + 0.3 * sweep) + Math.sin(i / 6) * 90;
        await page.mouse.move(x, y);
        await sleep(12);
      }
    }
    const frames = await page.evaluate(() => window.__p.stopFrames());
    const t1 = await T(page);
    const st = await windowStats(page, t0, t1);
    const info = await page.evaluate(() => {
      const P = window.__p,
        d = {};
      for (const [k, v] of Object.entries(P.fn)) {
        const b = P.fn_before[k] ?? { n: 0, ms: 0 };
        if (v.n > b.n)
          d[k] = {
            n: v.n - b.n,
            ms: Math.round((v.ms - b.ms) * 10) / 10,
            max: Math.round(v.max * 10) / 10,
          };
      }
      const ev = P.events.filter((e) => /pointermove|mousemove/.test(e.n)).map((e) => e.d);
      return { d, ev, cursor: window.__map.getCanvas().style.cursor };
    });
    const q = info.d.queryRenderedFeatures;
    const fsx = frameStats(frames);
    out.push({ key: `${placeKey}@z${z}`, fsx, st, q, ev: info.ev });
    record(
      `hover:${placeKey}@z${z}`,
      profileName,
      [
        M('frame p50', fsx.p50, 'ms'),
        M('frame p95', fsx.p95, 'ms', th.frameP95),
        M('frame max', fsx.max, 'ms', th.frameMax),
        M('long tasks /5s', (st.longtasks / ((t1 - t0) / 1000)) * 5, '#', th.longTasksPer5s),
        M('queryRenderedFeatures calls', q?.n ?? 0, '#'),
        M('queryRenderedFeatures avg', q ? q.ms / q.n : 0, 'ms'),
        M('queryRenderedFeatures max', q?.max ?? 0, 'ms'),
        M(
          'pointermove event dur p95',
          info.ev.length ? pct(info.ev, 95) : 16,
          'ms',
          th.inputP95,
          'le',
          info.ev.length ? `${info.ev.length} slow events` : 'none above 16ms',
        ),
      ],
      { fn: info.d, loaf: st.loaf },
    );
    await h.context.close();
  }
}

// ---------------------------------------------------------------------------
// Scenario: interactions (input -> next paint / settled map)
// ---------------------------------------------------------------------------
/**
 * Runs `fn` (which dispatches trusted input through Playwright/CDP) and measures
 *   latency  = time from the browser receiving the first input event to the paint
 *              after `pred` became true (pred runs in the page),
 *   eventDur = max Event Timing duration produced by the action (input -> next paint),
 *   toIdle   = for map-affecting actions, time until the map is idle again.
 */
async function act(h, fn, pred = null, { map = false, timeout = 15000 } = {}) {
  const { page } = h;
  const idle0 = await idleCount(page);
  await page.evaluate(() => {
    const P = window.__p;
    P.inputs.length = 0;
    P.events.length = 0;
    P.startFrames();
    P.actStart = performance.now();
  });
  await fn();
  let ok = true;
  if (pred) {
    ok = await page
      .waitForFunction(pred, null, { timeout, polling: 'raf' })
      .then(() => true)
      .catch(() => false);
  }
  const res = await page.evaluate(async () => {
    // two rAFs ~= the next paint after the result became visible
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const P = window.__p;
    const done = performance.now();
    const first = P.inputs[0]?.t ?? P.actStart;
    return { latency: done - first, frames: P.stopFrames(), start: P.actStart, done };
  });
  let toIdle = null;
  if (map) {
    const ok2 = await page
      .waitForFunction(
        (n) => window.__map.loaded() && !window.__map.isMoving() && window.__p.idles > n,
        idle0,
        { timeout: 20000, polling: 'raf' },
      )
      .then(() => true)
      .catch(() => false);
    toIdle = ok2 ? (await T(page)) - (res.done - res.latency) : NaN;
  }
  await sleep(60);
  const ev = await page.evaluate(() => window.__p.events.map((e) => e.d));
  const st = await windowStats(page, res.start, res.done + 50);
  return {
    ok,
    latency: res.latency,
    eventDur: ev.length ? Math.max(...ev) : 0,
    toIdle,
    longMax: st.longMax,
    longtasks: st.longtasks,
    frames: res.frames,
    loaf: st.loaf,
  };
}

const DOM_ONLY =
  /^(ui:filters-disclosure|ui:tab-switch|ui:search-keystroke|ui:legend-disclosure|plan:type-endpoint)/;
function summarizeActs(name, profileName, samples, th, extra = {}) {
  const lat = samples.map((s) => s.latency);
  const evd = samples.map((s) => Math.max(s.eventDur, 0));
  const domOnly = DOM_ONLY.test(name);
  const limit = domOnly ? th.inputP95 : th.inputMapP95;
  const old = domOnly ? undefined : th.oldInputMapP95;
  const rest = lat.slice(1);
  const m = [
    M(
      'input→result p95',
      pct(lat, 95),
      'ms',
      limit,
      'le',
      `n=${samples.length} p50=${r1(pct(lat, 50))}`,
      { old },
    ),
    M('input→result p50', pct(lat, 50), 'ms'),
    M(
      'p95 excl. first rep (info)',
      pct(rest, 95),
      'ms',
      limit,
      'le',
      'first-use JIT/style compile discarded; verdict uses all-reps p95',
      { info: true },
    ),
    M(
      'event timing max',
      Math.max(...evd),
      'ms',
      limit,
      'le',
      evd.some((x) => x === 0) ? '0 = below 16ms threshold' : '',
      { old },
    ),
    M('longest task', Math.max(...samples.map((s) => s.longMax)), 'ms'),
  ];
  if (!domOnly)
    m.splice(
      2,
      0,
      M(
        'p95 vs strict limit (info)',
        pct(lat, 95),
        'ms',
        th.oldInputMapP95,
        'le',
        'round-0/1 limit, informational',
        { info: true },
      ),
    );
  const ti = samples.map((s) => s.toIdle).filter((x) => x != null);
  if (ti.length) m.push(M('map settled (idle) p95', pct(ti, 95), 'ms', th.idleAfterMove));
  const failed = samples.filter((s) => !s.ok).length;
  if (failed) m.push(M('predicate timeouts', failed, '#', 0));
  record(name, profileName, m, {
    ...extra,
    loaf: samples
      .map((s) => s.loaf)
      .flat()
      .sort((a, b) => b.d - a.d)
      .slice(0, 3),
    samples: samples.map((s) => ({ lat: r1(s.latency), ev: r1(s.eventDur), idle: r1(s.toIdle) })),
  });
}

async function scenarioInteractions(profileName, base, { runs }) {
  const th = THRESHOLDS[profileName];
  const phone = PROFILES[profileName].touch;
  const reps = Math.max(8, runs);
  const h = await openApp(profileName, base, hashFor(CITIES.hannover, 11), {
    query: '?tab=explore',
  });
  const { page } = h;
  const click = async (sel) => (phone ? page.tap(sel) : page.click(sel));
  const S = (name, samples, extra) => summarizeActs(name, profileName, samples, th, extra);
  const guard = async (name, fn) => {
    try {
      await fn();
    } catch (e) {
      record(`ui:SKIPPED ${name}`, profileName, [M('section failed (harness or app)', 1, '', 0)], {
        error: String(e.message ?? e)
          .split('\n')[0]
          .slice(0, 300),
      });
    }
  };

  // 1. filters disclosure
  await guard('1. filters disclosure', async () => {
    const s = [];
    for (let i = 0; i < reps; i++) {
      s.push(
        await act(
          h,
          () => click('.filter-disclosure > summary'),
          () => document.querySelector('.filter-disclosure').open === true,
        ),
      );
      s.push(
        await act(
          h,
          () => click('.filter-disclosure > summary'),
          () => document.querySelector('.filter-disclosure').open === false,
        ),
      );
    }
    S('ui:filters-disclosure', s);
  });
  await page.evaluate(() => (document.querySelector('.filter-disclosure').open = true));
  await sleep(200);

  // 2. mode toggles (checkbox in legend: modes panel)
  await guard('2. mode toggles (checkbox in lege', async () => {
    const s = [];
    const boxes = await page.$$('.filter-content .panel:nth-child(1) .toggle input');
    for (let i = 0; i < reps; i++) {
      const idx = i % 3; // long-distance, regional, S-Bahn
      const sel = `.filter-content .panel:nth-child(1) .toggle:nth-child(${idx + 2}) input`;
      const before = await page.$eval(sel, (e) => e.checked);
      const cond = (v) => `document.querySelector(${JSON.stringify(sel)}).checked === ${!v}`;
      s.push(
        await act(h, () => (phone ? page.tap(sel) : page.click(sel)), cond(before), { map: true }),
      );
      s.push(
        await act(h, () => (phone ? page.tap(sel) : page.click(sel)), cond(!before), { map: true }),
      );
    }
    void boxes;
    S('ui:mode-toggle', s);
  });
  // 3. closures toggle
  await guard('3. closures toggle', async () => {
    const s = [];
    const idx = await page.evaluate(() =>
      [...document.querySelectorAll('.filter-content .toggle')].findIndex((l) =>
        /closure|construction|works|bau/i.test(l.textContent),
      ),
    );
    const handle = (await page.$$('.filter-content .toggle'))[idx];
    for (let i = 0; i < reps; i++) {
      s.push(await act(h, () => (phone ? handle.tap() : handle.click()), null, { map: true }));
      s.push(await act(h, () => (phone ? handle.tap() : handle.click()), null, { map: true }));
    }
    S('ui:closures-toggle', s, { note: 'idx ' + idx });
  });
  // 4. operator toggle + "all operators" master
  await guard('4. operator toggle + "all operato', async () => {
    const s = [];
    await click('.legend-operators > summary');
    const labels = await page.$$('.legend-operators .toggle');
    for (let i = 0; i < reps; i++) {
      const l = labels[1 + (i % Math.max(1, labels.length - 1))];
      s.push(await act(h, () => (phone ? l.tap() : l.click()), null, { map: true }));
      s.push(await act(h, () => (phone ? l.tap() : l.click()), null, { map: true }));
    }
    s.push(await act(h, () => labels[0].click(), null, { map: true }));
    s.push(await act(h, () => labels[0].click(), null, { map: true }));
    S('ui:operator-toggle', s, { operators: labels.length });
  });
  await page.evaluate(() => (document.querySelector('.filter-disclosure').open = false));

  // 5. search typing (every keystroke)
  await guard('5. search typing (every keystroke', async () => {
    const s = [];
    const word = 'hannover hbf';
    for (let rep = 0; rep < 2; rep++) {
      await page.fill('input.search', '');
      await sleep(200);
      await page.focus('input.search');
      for (let i = 0; i < word.length; i++) {
        const prefix = word.slice(0, i + 1);
        s.push(
          await act(
            h,
            () => page.keyboard.type(word[i]),
            new Function(
              `return document.querySelector('input.search').value === ${JSON.stringify(prefix)}`,
            ),
          ),
        );
        await sleep(40);
      }
      // result list visible after debounce
      s.push(
        await act(
          h,
          async () => {},
          () => document.querySelectorAll('.results > *').length > 0,
          { timeout: 5000 },
        ),
      );
    }
    S('ui:search-keystroke', s, { note: 'includes final results appear after 120ms debounce' });
    await page.fill('input.search', '');
  });

  // 6. select a line from the list, close it
  await guard('6. select a line from the list, c', async () => {
    const s = [],
      c = [];
    for (let i = 0; i < reps; i++) {
      await page.evaluate(() => {
        const legend = document.querySelector('details.filter-disclosure');
        if (legend) legend.open = true;
        const lines = document.querySelector('details.legend-lines');
        if (lines) lines.open = true;
      });
      await sleep(80);
      const row = (await page.$$('.legend-lines .line-row[data-line]'))[i * 3 + 2];
      if (!row) break;
      s.push(
        await act(
          h,
          () => row.click(),
          () =>
            document.getElementById('detail')?.classList.contains('open') &&
            !!document.querySelector('#detail .inspector-body *'),
          { map: true },
        ),
      );
      c.push(
        await act(
          h,
          async () => {
            const b = await page.$('#detail :is(.close,.inspector-back):visible');
            if (b) await (phone ? b.tap() : b.click());
          },
          () => !document.getElementById('detail')?.classList.contains('open'),
          { map: true },
        ),
      );
    }
    await page.evaluate(() => {
      const legend = document.querySelector('details.filter-disclosure');
      if (legend) legend.open = false;
    });
    S('ui:line-open (panel+highlight+fit)', s);
    S('ui:line-close', c);
  });

  // 7. station: open from the search list (departures board + fly), and a plain map click on a mark
  await guard('7. station: open from the search ', async () => {
    const s = [],
      c = [],
      m = [];
    // Health check with the user's real motion preference: the map must survive opening a station.
    {
      const probe = await openApp(profileName, base, hashFor(CITIES.hannover, 11), {
        query: '?tab=explore',
      });
      await probe.page.fill('input.search', 'hannover');
      await probe.page
        .waitForSelector('.station-matches .line-row[data-stop]', { timeout: 5000 })
        .catch(() => {});
      const r0 = await probe.page.$('.station-matches .line-row[data-stop]');
      if (r0) await (phone ? r0.tap() : r0.click());
      await sleep(2500);
      const alive = await probe.page.evaluate(
        () => Number.isFinite(window.__map.getZoom()) && !window.__map.isMoving(),
      );
      record(
        'ui:station-open-map-health',
        profileName,
        [
          M(
            'map alive 2.5 s after opening a station (1=yes)',
            alive ? 1 : 0,
            '',
            1,
            'ge',
            alive
              ? 'ok: zoom finite and map not stuck moving'
              : 'BROKEN: zoom is NaN or the map is stuck moving',
          ),
        ],
        { errors: probe.consoleErrors.slice(0, 3) },
      );
      await probe.context.close();
    }
    // The timing runs below use reduced motion (duration 0) so a broken flyTo cannot poison them.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (let i = 0; i < reps; i++) {
      await page.fill('input.search', 'hannover');
      await page
        .waitForSelector('.station-matches .line-row[data-stop]', { timeout: 5000 })
        .catch(() => {});
      const row = (await page.$$('.station-matches .line-row[data-stop]'))[i % 3];
      if (!row) break;
      s.push(
        await act(
          h,
          () => (phone ? row.tap() : row.click()),
          () =>
            document.getElementById('detail')?.classList.contains('open') &&
            !!document.querySelector('#detail .inspector-body *'),
          { map: true },
        ),
      );
      await page
        .waitForFunction(
          () => !!document.querySelector('#detail .dep-row, #detail .text-action'),
          null,
          { timeout: 8000 },
        )
        .catch(() => {});
      c.push(
        await act(
          h,
          async () => {
            const b = await page.$('#detail :is(.close,.inspector-back):visible');
            if (b) await (phone ? b.tap() : b.click());
          },
          () => !document.getElementById('detail')?.classList.contains('open'),
          { map: true },
        ),
      );
      await page.fill('input.search', '');
    }
    S('ui:station-open (panel+fly)', s);
    S('ui:station-close', c);
    await jump(page, CITIES.hannover, 13.5);
    await waitIdle(page, { since: await idleCount(page) });
    await sleep(300);
    if (phone) {
      // earlier sections leave the sheet expanded; bring the map back to its working size
      for (let k = 0; k < 2; k++) {
        const odd = await page.evaluate(() =>
          /sheet-(expanded|collapsed)/.test(document.body.className),
        );
        if (!odd) break;
        await page.tap('.sheet-handle');
        await sleep(900);
      }
      await jump(page, CITIES.hannover, 13.5);
      await waitIdle(page, { since: await idleCount(page) });
    }
    const mr2 = await mapRect(page);
    const pts = await page.evaluate((mr) => {
      const map = window.__map;
      const layers = map
        .getStyle()
        .layers.map((l) => l.id)
        .filter((id) => /^stop-marks-/.test(id));
      const seen = new Map();
      for (const f of map.queryRenderedFeatures({ layers })) {
        const p = map.project(f.geometry.coordinates);
        if (p.x > mr.x && p.x < mr.x + mr.w && p.y > mr.y && p.y < mr.y + mr.h)
          seen.set(f.properties.name, { x: p.x, y: p.y });
      }
      return [...seen.values()].slice(0, 6);
    }, mr2);
    for (let pi = 0; pi < reps; pi++) {
      const p = pts[pi % pts.length];
      m.push(
        await act(
          h,
          () => (phone ? page.touchscreen.tap(p.x, p.y) : page.mouse.click(p.x, p.y)),
          null,
          { map: true },
        ),
      );
      {
        const cb = await page.$('#detail.open :is(.close,.inspector-back):visible');
        if (cb) await (phone ? cb.tap() : cb.click());
      }
      await page.keyboard.press('Escape');
      await sleep(150);
    }
    S('ui:map-click-station-mark', m, { marks: pts.length });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
  });

  // 8. open directions from search and return to Explore
  await guard('8. tab switch explore <-> plan', async () => {
    const s = [];
    for (let i = 0; i < reps; i++) {
      await preparePlannerSearch(page);
      s.push(
        await act(
          h,
          () => click('.station-matches .search-go'),
          () => !document.getElementById('panel-plan').hidden,
          { map: true },
        ),
      );
      s.push(
        await act(
          h,
          () => click('.plan-back'),
          () => !document.body.classList.contains('tab-plan'),
          { map: true },
        ),
      );
    }
    S('ui:tab-switch', s);
  });

  // 9. legend / key disclosures (details) and closure list
  await guard('9. legend / key disclosures (deta', async () => {
    await page.evaluate(() => (document.querySelector('.filter-disclosure').open = true));
    await sleep(200);
    const s = [];
    for (let i = 0; i < 4; i++) {
      s.push(
        await act(
          h,
          () => click('.filter-disclosure[open] .legend-disclosure > summary'),
          () => document.querySelector('.filter-disclosure .legend-disclosure').open === true,
        ),
      );
      s.push(
        await act(
          h,
          () => click('.filter-disclosure[open] .legend-disclosure > summary'),
          () => document.querySelector('.filter-disclosure .legend-disclosure').open === false,
        ),
      );
    }
    S('ui:legend-disclosure', s);
  });

  // 10. planner
  await guard('10. planner', () => scenarioPlanner(h, profileName, th, reps, click));

  // 11. window resize (desktop) / orientation (phone)
  await guard('11. window resize', async () => {
    const s = [];
    const base0 = PROFILES[profileName].viewport;
    const sizes0 = phone
      ? [
          [844, 390],
          [390, 844],
        ]
      : [
          [1200, 800],
          [1440, 900],
          [1000, 700],
          [1440, 900],
        ];
    const sizes = phone ? [...sizes0, ...sizes0, ...sizes0, ...sizes0] : [...sizes0, ...sizes0];
    for (const [w, hh] of sizes) {
      s.push(
        await act(
          h,
          () => page.setViewportSize({ width: w, height: hh }),
          `window.__map.getContainer().clientWidth > 0 && window.__map.getCanvas().clientWidth === window.__map.getContainer().clientWidth && innerWidth === ${w}`,
          { map: true },
        ),
      );
    }
    await page.setViewportSize(base0);
    S('ui:window-resize', s);
  });

  if (phone) {
    // Sheet handle: tap (peek <-> full) and swipe up/down (full <-> expanded), re-measuring the handle each time
    // because the sheet moves under the finger.
    await guard('12. sheet handle', async () => {
      await preparePlannerSearch(page);
      await click('.station-matches .search-go');
      await sleep(250);
      const s = [];
      const handleXY = async () => {
        await page.locator('.sheet-handle').scrollIntoViewIfNeeded();
        const b = await page.locator('.sheet-handle').boundingBox();
        return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
      };
      for (let i = 0; i < 3; i++) {
        s.push(
          await act(
            h,
            async () => {
              const c = await handleXY();
              await touchDrag(h, [c.x, c.y], [c.x, Math.max(10, c.y - 180)], 10, 16);
            },
            null,
            { map: true },
          ),
        );
        s.push(
          await act(
            h,
            async () => {
              const c = await handleXY();
              await touchDrag(h, [c.x, c.y], [c.x, c.y + 180], 10, 16);
            },
            null,
            { map: true },
          ),
        );
        s.push(await act(h, () => page.tap('.sheet-handle'), null, { map: true }));
        s.push(await act(h, () => page.tap('.sheet-handle'), null, { map: true }));
      }
      await click('.plan-back');
      await sleep(200);
      S('ui:sheet-handle', s);
    });
  }
  await h.context.close();
}

async function preparePlannerSearch(page) {
  const search = page.locator('.map-search input.search');
  await search.fill('Hannover Hbf');
  await search.click();
  await page.locator('.station-matches .search-go').first().waitFor();
}

async function scenarioPlanner(h, profileName, th, reps, click) {
  const { page } = h;
  await preparePlannerSearch(page);
  await click('.station-matches .search-go');
  await sleep(300);
  const S = (name, samples) => summarizeActs(name, profileName, samples, th);
  const from = '.plan-field input[name="from"]';
  const to = '.plan-field input[name="to"]';
  const sug = '.plan-suggestion';
  const s1 = [],
    s2 = [],
    s3 = [],
    s4 = [],
    s5 = [];
  // Results fold the form away behind "Edit trip".
  const showForm = async () => {
    const edit = page.locator('.plan-edit:visible').first();
    if (await edit.count()) await edit.click();
    await page.waitForSelector(from);
  };
  for (let i = 0; i < reps; i++) {
    await showForm();
    await page.fill(to, '');
    // type an endpoint -> suggestions
    await page.fill(from, '');
    await page.focus(from);
    await page.keyboard.type('Hannover Hb', { delay: 25 });
    await page.waitForSelector(sug, { timeout: 5000 }).catch(() => {});
    await sleep(400);
    await page.evaluate(
      () => (window.__sugRef = document.querySelector('.plan-field .plan-suggestion')),
    );
    s1.push(
      await act(
        h,
        () => page.keyboard.type('f'),
        () => document.querySelector('.plan-field .plan-suggestion') !== window.__sugRef,
      ),
    );
    // pick suggestion
    s2.push(
      await act(
        h,
        () => page.click(sug + ':first-child'),
        () =>
          document.querySelector('.plan-field input[name="from"]').getAttribute('aria-expanded') ===
          'false',
      ),
    );
    await page.focus(to);
    await page.keyboard.type('Han', { delay: 25 });
    await page.waitForSelector(`#plan-to-suggestions ${sug}`, { timeout: 5000 }).catch(() => {});
    await page.evaluate(
      () => (document.querySelector('.plan-field input[name="to"]').dataset.perf = '1'),
    );
    // choose a different second suggestion so from != to
    s2.push(
      await act(
        h,
        async () => {
          const opts = await page.$$(`#plan-to-suggestions ${sug}`);
          await (opts[1] ?? opts[0]).click();
        },
        () =>
          document.querySelector('.plan-field input[name="to"]').getAttribute('aria-expanded') ===
          'false',
      ),
    );
    // route request + results rendering
    s3.push(
      await act(
        h,
        () => page.click('.plan-submit'),
        () => document.querySelectorAll('.itin-wrap, .itin').length >= 2,
        { map: true },
      ),
    );
    // select itinerary
    const n = await page.locator('.itin-wrap').count();
    for (const k of [2, 3])
      if (n > k)
        s4.push(
          await act(
            h,
            () => page.locator('.itin-wrap').nth(k).locator('.itin').first().click(),
            () => document.querySelector('.itin-wrap.open') !== null,
            { map: true },
          ),
        );
    // swap
    await showForm();
    s5.push(await act(h, () => page.click('.plan-swap'), null, { map: true }));
  }
  S('plan:type-endpoint (suggestions)', s1);
  S('plan:pick-suggestion', s2);
  S('plan:route-request→results', s3);
  S('plan:select-itinerary', s4);
  S('plan:swap', s5);
  await click('.plan-back');
}

// ---------------------------------------------------------------------------
// Scenario: idle CPU + memory growth
// ---------------------------------------------------------------------------
async function metricsOf(cdp) {
  const { metrics } = await cdp.send('Performance.getMetrics');
  return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
}
async function scenarioIdle(profileName, base) {
  const h = await openApp(profileName, base, hashFor(CITIES.hannover, 11));
  const { page, cdp } = h;
  await cdp.send('Performance.enable');
  await sleep(1500);
  const m0 = await metricsOf(cdp);
  const p0 = await page.evaluate(() => ({
    r: window.__p.renders,
    raf: window.__p.rafCount,
    lt: window.__p.longtasks.length,
    t: performance.now(),
    idles: window.__p.idles,
  }));
  await sleep(5000);
  const m1 = await metricsOf(cdp);
  const p1 = await page.evaluate(() => ({
    r: window.__p.renders,
    raf: window.__p.rafCount,
    lt: window.__p.longtasks.length,
    t: performance.now(),
    idles: window.__p.idles,
  }));
  const wall = (p1.t - p0.t) / 1000;
  const busy = ((m1.TaskDuration - m0.TaskDuration) / wall) * 100;
  const script = ((m1.ScriptDuration - m0.ScriptDuration) / wall) * 100;
  record(
    'idle',
    profileName,
    [
      M('map renders in 5 s idle', p1.r - p0.r, '#', 0),
      M('rAF callbacks in 5 s idle', p1.raf - p0.raf, '#', 0),
      M('main-thread busy', busy, '%', 1),
      M('script time', script, '%'),
      M('long tasks', p1.lt - p0.lt, '#', 0),
    ],
    { wall },
  );
  await h.context.close();
}

function rng(seed) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
}
async function scenarioMemory(profileName, base) {
  const h = await openApp(profileName, base, hashFor(CITIES.hannover, 8));
  const { page, cdp } = h;
  const seconds = profileName === 'desktop' ? 60 : 25;
  const rand = rng(42);
  const heap = async () => {
    await cdp.send('HeapProfiler.collectGarbage').catch(() => {});
    return page.evaluate(() => ({
      js: performance.memory?.usedJSHeapSize ?? 0,
      dom: document.querySelectorAll('*').length,
      ready: window.__map.loaded(),
    }));
  };
  await page.evaluate(() => window.__p.startFrames());
  const h0 = await heap();
  const samples = [];
  const t0 = Date.now();
  let steps = 0;
  while ((Date.now() - t0) / 1000 < seconds) {
    const lon = 6 + rand() * 8,
      lat = 47.7 + rand() * 6,
      zoom = 5.5 + rand() * 9.5;
    await page.evaluate(
      ([lon, lat, zoom]) =>
        void window.__map.easeTo({ center: [lon, lat], zoom, duration: 700 + Math.random() * 300 }),
      [lon, lat, zoom],
    );
    await sleep(900);
    steps++;
    if (steps % 10 === 0)
      samples.push({ t: Math.round((Date.now() - t0) / 1000), ...(await heap()) });
  }
  const frames = await page.evaluate(() => window.__p.stopFrames());
  await waitIdle(page, { since: await idleCount(page) }).catch(() => {});
  await sleep(500);
  const h1 = await heap();
  const mb = (x) => x / 1048576;
  const peak = Math.max(h0.js, ...samples.map((s) => s.js));
  record(
    'memory',
    profileName,
    [
      M('JS heap start', mb(h0.js), 'MiB'),
      M('JS heap end (after GC)', mb(h1.js), 'MiB'),
      M(
        'JS heap growth after GC',
        mb(h1.js - h0.js),
        'MiB',
        60,
        'le',
        'limit chosen by harness: >60 MiB growth in a session is suspicious',
      ),
      M('JS heap peak', mb(peak), 'MiB'),
      M('DOM nodes end', h1.dom, '#', 3000),
      M('frame p95 during session', frameStats(frames).p95, 'ms'),
      M('frame max during session', frameStats(frames).max, 'ms'),
    ],
    { samples: samples.map((s) => ({ t: s.t, MiB: r1(mb(s.js)), dom: s.dom })), steps, seconds },
  );
  await h.context.close();
}

// ---------------------------------------------------------------------------
// CPU-profile scenario (attribute main-thread cost to functions). Best run on an
// unminified build:  npx vite build --minify false --outDir <dir> && perf.mjs --dist <dir> --cpuprofile
// ---------------------------------------------------------------------------
const fnKey = (n) =>
  `${n.callFrame.functionName || '(anon)'} ${(n.callFrame.url || '').split('/').pop().slice(0, 28)}:${(n.callFrame.lineNumber ?? 0) + 1}`;
function analyseNodes(nodes, samples, deltas, topN = 16) {
  const parent = new Map();
  for (const n of nodes.values()) {
    if (n.parent != null) parent.set(n.id, n.parent);
    for (const c of n.children ?? []) parent.set(c, n.id);
  }
  const self = new Map(),
    total = new Map();
  let all = 0;
  for (let i = 0; i < samples.length; i++) {
    const n = nodes.get(samples[i]);
    if (!n) continue;
    const dt = (deltas[i] ?? 0) / 1000;
    const name = n.callFrame.functionName;
    if (name === '(idle)' || name === '(program)' || name === '(root)') continue;
    all += dt;
    self.set(fnKey(n), (self.get(fnKey(n)) ?? 0) + dt);
    const seen = new Set();
    for (let id = n.id; id != null; id = parent.get(id)) {
      const nd = nodes.get(id);
      if (!nd) break;
      const k = fnKey(nd);
      if (seen.has(k)) continue;
      seen.add(k);
      total.set(k, (total.get(k) ?? 0) + dt);
    }
  }
  const top = (m) =>
    [...m]
      .sort((a, b) => b[1] - a[1])
      .slice(0, topN)
      .map(([k, v]) => `${Math.round(v)}ms  ${k}`);
  return { activeMs: Math.round(all), self: top(self), total: top(total) };
}
/** Trace main + worker threads with the V8 sampling profiler while `fn` runs. */
export async function tracedSession(h, label, fn) {
  const browser = await getBrowser();
  await browser.startTracing(h.page, {
    categories: ['-*', 'disabled-by-default-v8.cpu_profiler', '__metadata'],
  });
  await fn();
  const buf = await browser.stopTracing();
  const events = JSON.parse(buf.toString()).traceEvents;
  const names = {};
  for (const e of events) if (e.name === 'thread_name') names[`${e.pid}:${e.tid}`] = e.args.name;
  const per = new Map();
  for (const e of events) {
    if (e.name !== 'ProfileChunk') continue;
    const k = `${e.pid}:${e.tid}`;
    const o = per.get(k) ?? { nodes: new Map(), samples: [], deltas: [] };
    per.set(k, o);
    const cp = e.args.data.cpuProfile;
    for (const n of cp.nodes ?? []) o.nodes.set(n.id, n);
    o.samples.push(...(cp.samples ?? []));
    o.deltas.push(...(e.args.data.timeDeltas ?? []));
  }
  const out = { label, threads: {} };
  for (const [k, o] of per) {
    const a = analyseNodes(o.nodes, o.samples, o.deltas);
    if (a.activeMs < 50) continue;
    const nm = names[k] ?? k;
    out.threads[`${nm}#${k.split(':')[1]}`] = a;
  }
  return out;
}
async function scenarioProfile(profileName, base) {
  const prof = PROFILES[profileName];
  const out = {};
  const rect = await (async () => {
    const t = await openApp(profileName, base, hashFor(CITIES.ruhr, 11));
    const r = await mapRect(t.page);
    await t.context.close();
    return r;
  })();
  // 1. load
  {
    const h = await newPage(profileName, { netThrottle: false });
    await installRoutes(h.context, profileName);
    out.load = await tracedSession(h, 'load Hannover z11', async () => {
      await h.page.goto(base + hashFor(CITIES.hannover, 11), { waitUntil: 'commit' });
      await waitReady(h.page, 90000);
      await waitIdle(h.page, { since: 0, timeout: 90000 });
      await sleep(800);
    });
    await h.context.close();
  }
  const h = await openApp(profileName, base, hashFor(CITIES.ruhr, 11));
  out.pan = await tracedSession(h, 'pan z11 Ruhr (6 drags + settle)', async () => {
    for (let i = 0; i < 6; i++) {
      const a = [rect.x + rect.w * (i % 2 ? 0.2 : 0.8), rect.y + rect.h * 0.5],
        b = [rect.x + rect.w * (i % 2 ? 0.8 : 0.2), rect.y + rect.h * 0.5];
      await measureMotion(h, () => (prof.touch ? touchDrag(h, a, b) : mouseDrag(h, a, b)));
    }
  });
  out.zoom = await tracedSession(h, 'zoom chain 5->17->5 Ruhr', async () => {
    await jump(h.page, CITIES.ruhr, 5);
    for (const z of [7, 10, 14, 17, 14, 10, 7, 5])
      await measureMotion(h, () =>
        h.page.evaluate((z) => void window.__map.easeTo({ zoom: z, duration: 900 }), z),
      );
  });
  if (!prof.touch) {
    await jump(h.page, CITIES.hannover, 12);
    await waitIdle(h.page, { since: await idleCount(h.page) });
    out.hover = await tracedSession(h, 'hover sweep z12 Hannover', async () => {
      for (let i = 0; i < 300; i++) {
        await h.page.mouse.move(420 + ((i * 3) % 950), 300 + Math.sin(i / 8) * 150 + 150);
        await sleep(12);
      }
    });
  }
  await h.context.close();
  record('cpuprofile', profileName, [], out);
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
const SCENARIOS = {
  'cold-load': scenarioColdLoad,
  zoom: scenarioZoom,
  pan: scenarioPan,
  hover: scenarioHover,
  interactions: scenarioInteractions,
  idle: scenarioIdle,
  memory: scenarioMemory,
  cpuprofile: scenarioProfile,
};
const DEFAULT_SCENARIOS = ['cold-load', 'zoom', 'pan', 'hover', 'interactions', 'idle', 'memory'];

function printTable(rows) {
  const lines = [];
  let fails = 0,
    passes = 0;
  for (const r of rows) {
    for (const m of r.metrics) {
      const verdict =
        m.informational && m.limit != null
          ? m.infoOk
            ? 'info:ok'
            : 'info:over'
          : m.informational
            ? 'info'
            : m.pass == null
              ? ' '
              : m.pass
                ? 'PASS'
                : 'FAIL';
      if (m.pass === true) passes++;
      if (m.pass === false) fails++;
      const lim =
        m.limit != null
          ? '<= ' +
            m.limit +
            m.unit +
            (m.oldLimit != null && m.oldLimit !== m.limit ? ` (was ${m.oldLimit})` : '')
          : '';
      lines.push(
        [
          r.scenario.padEnd(34),
          r.profile.padEnd(9),
          m.key.padEnd(30),
          (String(m.value) + m.unit).padStart(11),
          lim.padStart(22),
          verdict.padEnd(9),
          m.note ?? '',
        ].join(' '),
      );
    }
  }
  return { text: lines.join('\n'), fails, passes };
}

async function gpuInfo() {
  const browser = await getBrowser();
  const page = await browser.newPage();
  await page.goto('about:blank');
  const r = await page.evaluate(() => {
    const g = document.createElement('canvas').getContext('webgl2');
    if (!g) return 'no webgl2';
    const e = g.getExtension('WEBGL_debug_renderer_info');
    return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'unknown';
  });
  const version = browser.version();
  await page.close();
  return { renderer: r, chromium: version, gpuFlag: GPU };
}

async function main() {
  if (has('list')) return console.log(Object.keys(SCENARIOS).join('\n'));
  let base = positional[0];
  let server;
  const dist = path.resolve(flag('dist', path.join(ROOT, 'dist')));
  if (!base || has('serve-only')) {
    if (!fs.existsSync(path.join(dist, 'index.html')))
      throw new Error(`no build at ${dist}; run npm run build first`);
    ({ server, url: base } = await startServer(dist, Number(flag('port', 0))));
    console.log(`serving ${dist} at ${base}`);
    if (has('serve-only')) return;
  }
  base = base.replace(/\/?$/, '/');
  const profileArg = flag('profile', 'all');
  const profiles = profileArg === 'all' ? ['desktop', 'throttled', 'phone'] : profileArg.split(',');
  let scenarios = flag(
    'scenario',
    has('cpuprofile') ? 'cpuprofile' : DEFAULT_SCENARIOS.join(','),
  ).split(',');
  const runs = Number(flag('runs', 5));
  const gpu = await gpuInfo();
  console.log(
    `# perf harness  chromium ${gpu.chromium}  GL: ${gpu.renderer}  (gpu flag: ${GPU})  cores: ${os.cpus().length}  runs: ${runs}`,
  );
  const t00 = Date.now();
  for (const profileName of profiles) {
    for (const sc of scenarios) {
      const fn = SCENARIOS[sc];
      if (!fn) {
        console.error('unknown scenario', sc);
        continue;
      }
      const t = Date.now();
      process.stdout.write(`[${profileName}] ${sc} ... `);
      try {
        const opts = {
          runs,
          views: (
            flag('views', '') ||
            (profileName === 'desktop'
              ? 'default,regional,hannover,berlin,koeln'
              : 'default,regional,hannover')
          ).split(','),
        };
        await fn(profileName, base, opts);
        console.log(`${Math.round((Date.now() - t) / 1000)}s`);
      } catch (e) {
        console.log(
          'ERROR',
          String(e.stack ?? e)
            .split('\n')
            .slice(0, 6)
            .join(' / '),
        );
        record(`${sc}:ERROR`, profileName, [M('scenario crashed', 1, '', 0)], {
          error: String(e.stack ?? e).slice(0, 1500),
        });
      }
    }
  }
  const { text, fails, passes } = printTable(results);
  console.log(
    '\n' + 'scenario'.padEnd(34),
    'profile'.padEnd(9),
    'metric'.padEnd(30),
    'value'.padStart(11),
    'limit'.padStart(11),
    'res',
  );
  console.log(text);
  console.log(`\n${passes} PASS, ${fails} FAIL  (total ${Math.round((Date.now() - t00) / 1000)}s)`);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(OUT, `perf-${stamp}.json`);
  fs.writeFileSync(
    file,
    JSON.stringify(
      { when: new Date().toISOString(), base, gpu, thresholds: THRESHOLDS, results },
      null,
      1,
    ),
  );
  fs.copyFileSync(file, path.join(OUT, 'latest.json'));
  console.log('json:', file);
  (await browserPromise)?.close();
  server?.close();
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    () => process.exit(0),
    (e) => {
      console.error(e);
      process.exit(1);
    },
  );
}
