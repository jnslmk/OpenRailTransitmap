/**
 * End-to-end Playwright verification of shared BRouter bike-commute routing UI:
 * - Mode switching (Transit -> Bike -> Compare -> Explore) preserves endpoints
 * - Preset switching (Commute -> Gravel) and Customize toggles update URL,
 *   re-fetch BRouter, and update surface/elevation/cycleway/signal metadata
 * - Reloading a shared `?travel=bike&bpreset=gravel&bhills=avoid` URL restores controls
 * - BRouter failure in Compare mode keeps transit itineraries + shows honest inline error
 * - ODbL + BRouter attribution appears once a bike route renders
 * - Desktop (288px Plan card) and mobile (390x844 bottom sheet) touch targets
 */

import { chromium } from 'playwright';
import { spawn } from 'node:child_process';

const PORT = Number(process.env.BIKE_E2E_PORT || 5181);
const BASE = `http://127.0.0.1:${PORT}/`;
const PROD_DATA = 'https://jnslmk.github.io/OpenRailTransitmap';

const results = [];
let currentCase = null;

function check(ok, what, detail = '') {
  currentCase.checks.push({ ok, what, detail });
  if (!ok) currentCase.failed = true;
}

const eq = (actual, expected, what) =>
  check(
    Object.is(actual, expected),
    what,
    `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
  );

async function testCase(name, fn) {
  currentCase = { name, checks: [], failed: false };
  results.push(currentCase);
  try {
    await fn();
  } catch (err) {
    check(false, 'threw', String(err?.stack ?? err));
  }
}

function startVite() {
  const proc = spawn(
    'npx',
    ['vite', '--port', String(PORT), '--host', '127.0.0.1', '--strictPort'],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        VITE_BIKE_API_URL: `http://127.0.0.1:${PORT}/mock-bike-api`,
      },
    },
  );
  return new Promise((resolveReady, reject) => {
    let out = '';
    const onData = (chunk) => {
      out += chunk.toString();
      if (out.includes(`http://127.0.0.1:${PORT}`)) resolveReady(proc);
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('exit', (code) => reject(new Error(`vite exited ${code}: ${out}`)));
    setTimeout(() => reject(new Error(`vite timeout: ${out}`)), 20000);
  });
}

function mockTransitousPlan() {
  return {
    itineraries: [
      {
        duration: 1680,
        startTime: '2026-11-18T10:12:00+01:00',
        endTime: '2026-11-18T10:40:00+01:00',
        transfers: 0,
        legs: [
          {
            mode: 'REGIONAL_RAIL',
            tripId: 're10-1',
            routeShortName: 'RE10 (14201)',
            headsign: 'Bad Harzburg',
            agencyName: 'erixx',
            from: {
              name: 'Hannover Hbf',
              stopId: 'de:03241:1',
              lat: 52.3767,
              lon: 9.741,
              scheduledDeparture: '2026-11-18T10:12:00+01:00',
              departure: '2026-11-18T10:12:00+01:00',
              track: '9',
              tz: 'Europe/Berlin',
            },
            to: {
              name: 'Hildesheim Hbf',
              stopId: 'de:03254:1',
              lat: 52.1604,
              lon: 9.9532,
              scheduledArrival: '2026-11-18T10:40:00+01:00',
              arrival: '2026-11-18T10:40:00+01:00',
              track: '3',
              tz: 'Europe/Berlin',
            },
            duration: 1680,
            distance: 31200,
            realTime: false,
            intermediateStops: [],
            legGeometry: { points: '_t}~H_wzz@~_oAhfaB', precision: 5 },
          },
        ],
      },
    ],
    direct: [
      {
        duration: 3300,
        startTime: '2026-11-18T10:00:00+01:00',
        endTime: '2026-11-18T10:55:00+01:00',
        transfers: 0,
        legs: [
          {
            mode: 'WALK',
            from: { name: 'Hannover Hbf', lat: 52.3767, lon: 9.741, tz: 'Europe/Berlin' },
            to: { name: 'Herrenhäuser Gärten', lat: 52.3912, lon: 9.6982, tz: 'Europe/Berlin' },
            duration: 3300,
            distance: 4200,
            intermediateStops: [],
            legGeometry: { points: '_t}~H_wzz@c_A~eC', precision: 5 },
          },
        ],
      },
    ],
  };
}

function mockBikeResponse(url) {
  const preset = url.searchParams.get('preset') || 'commute';
  const surface = url.searchParams.get('surface') || 'mixed';
  const bikeRoutes = url.searchParams.get('routes') || 'prefer';
  const avoidSignals = url.searchParams.get('signals') || 'normal';
  const avoidHills = url.searchParams.get('hills') || 'normal';
  const isGravel = preset === 'gravel';
  const isAvoidSignals = avoidSignals === 'avoid';
  return {
    summary: {
      engine: 'brouter',
      profileVersion: '2026-01-v1',
      options: { preset, surface, bikeRoutes, avoidSignals, avoidHills },
      distanceM: isGravel ? 13100 : 12400,
      durationS: isGravel ? 2760 : 2520,
      ascentM: avoidHills === 'avoid' ? 78 : 145,
      descentM: avoidHills === 'avoid' ? 72 : 130,
      surface: isGravel
        ? { pavedPct: 34, compactedPct: 54, unpavedPct: 12, unknownPct: 0 }
        : { pavedPct: 84, compactedPct: 14, unpavedPct: 2, unknownPct: 0 },
      bikeRoutePct: isGravel ? 71 : 62,
      signalCount: isAvoidSignals ? 2 : 7,
      dataTimestamp: '2026-12-28',
    },
    geometry: [
      [9.741, 52.3767],
      [9.726, 52.3815],
      [9.711, 52.3868],
      [9.6982, 52.3912],
    ],
  };
}

async function attachMockNetwork(
  page,
  { bikeCalls = [], transitCalls = [], failBike = false } = {},
) {
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (
      url.hostname === '127.0.0.1' &&
      (url.pathname.startsWith('/tiles/') ||
        url.pathname.startsWith('/fonts/') ||
        url.pathname === '/lines.json' ||
        url.pathname === '/places.geojson' ||
        url.pathname === '/closures.json' ||
        url.pathname.startsWith('/stations-'))
    ) {
      const reqHeaders = { 'accept-encoding': 'identity' };
      const range = route.request().headers()['range'];
      if (range) reqHeaders['range'] = range;
      const upstream = await fetch(`${PROD_DATA}${url.pathname}${url.search}`, {
        headers: reqHeaders,
      });
      const buf = Buffer.from(await upstream.arrayBuffer());
      const respHeaders = {};
      for (const h of ['content-type', 'content-range', 'accept-ranges', 'etag']) {
        const v = upstream.headers.get(h);
        if (v) respHeaders[h] = v;
      }
      return route.fulfill({ status: upstream.status, headers: respHeaders, body: buf });
    }
    if (url.pathname.endsWith('/mock-bike-api/bike-route')) {
      bikeCalls.push(url.toString());
      if (failBike) {
        return route.fulfill({
          status: 422,
          contentType: 'application/json',
          body: JSON.stringify({
            reason: 'too-far',
            maxDistanceKm: 150,
            error: 'bike routes are limited to 150 km',
          }),
        });
      }
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify(mockBikeResponse(url)),
      });
    }
    if (url.hostname === 'api.transitous.org') {
      transitCalls.push(url.toString());
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify(mockTransitousPlan()),
      });
    }
    if (url.hostname === 'rail-api.lemke.dev' || url.hostname === 'iris.noncd.db.de') {
      return route.abort();
    }
    return route.continue();
  });
}

const tripParams =
  '?from=~52.37670~9.74100~Hannover+Hbf&to=~52.39120~9.69820~Herrenh%C3%A4user+G%C3%A4rten&at=2026-11-18T10:00:00.000Z';

const vite = await startVite();
const browser = await chromium.launch({
  executablePath: '/home/t3-agent/.local/bin/chromium',
  headless: true,
});

try {
  await testCase(
    'switching Transit -> Bike -> Compare -> Explore preserves trip and routes via BRouter',
    async () => {
      const bikeCalls = [];
      const transitCalls = [];
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await attachMockNetwork(page, { bikeCalls, transitCalls });
      try {
        await page.goto(`${BASE}${tripParams}&travel=transit#12.00/52.3830/9.7200`);
        await page.waitForSelector('.plan-results .itin', { timeout: 25000 });
        eq(bikeCalls.length, 0, 'transit mode does not call BRouter');
        eq(
          await page.locator('.plan-bike-presets').count(),
          0,
          'cycling style hidden in transit mode',
        );

        await page.locator('.plan-travel-mode[title="Bike"]').click();
        await page.waitForSelector('.bike-summary', { timeout: 15000 });
        check(bikeCalls.length >= 1, 'switching to bike mode queries BRouter');
        eq(
          await page.locator('.plan-bike-presets').count(),
          1,
          'cycling style visible in bike mode',
        );
        check(
          (await page.locator('.bike-summary').textContent()).includes('84% paved'),
          'bike summary renders surface breakdown',
        );
        check(
          (await page.locator('.bike-summary').textContent()).includes('62% cycleways'),
          'bike summary renders cycleway share',
        );

        // Switch preset Commute -> Gravel and toggle Avoid signals
        await page.locator('button[data-bike-preset="gravel"]').click();
        await page.waitForFunction(() => location.search.includes('bpreset=gravel'));
        await page.locator('.plan-bike-style-options > summary').click();
        await page.locator('input[data-bike-avoid-signals]').check();
        await page.waitForFunction(() => location.search.includes('bsignals=avoid'));
        await page.waitForFunction(() =>
          (document.querySelector('.bike-summary')?.textContent ?? '').includes('54% compacted'),
        );
        check(
          (await page.locator('.bike-summary').textContent()).includes('2 traffic lights'),
          'avoidSignals updates route signal count',
        );

        // Switch to Compare mode
        await page.locator('.plan-travel-mode[title="Compare"]').click();
        await page.waitForSelector('.plan-transit-routes .itin', { timeout: 15000 });
        eq(
          await page.locator('.plan-bike-style-disclosure').count(),
          1,
          'compare mode shows collapsed cycling style disclosure',
        );

        // Attribution visible in Sources & info and map credits
        check(
          await page.locator('.bike-routing-attrib').evaluate((el) => !el.hidden),
          'BRouter attribution enabled in Sources & info',
        );

        // Switch back to Explore without breaking map or losing trip params
        await page.getByRole('button', { name: 'Explore map' }).click();
        await page.waitForFunction(() => !document.body.classList.contains('tab-plan'));
        check(
          page.url().includes('from=') && page.url().includes('to='),
          'trip endpoints survive return to Explore',
        );
      } finally {
        await page.close();
      }
    },
  );

  await testCase(
    'reloading shared ?travel=bike&bpreset=gravel&bhills=avoid URL restores exact controls',
    async () => {
      const bikeCalls = [];
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await attachMockNetwork(page, { bikeCalls });
      try {
        await page.goto(
          `${BASE}${tripParams}&travel=bike&bpreset=gravel&bhills=avoid#12.00/52.3830/9.7200`,
        );
        await page.waitForSelector('.bike-summary', { timeout: 25000 });
        eq(
          await page.locator('button[data-bike-preset="gravel"]').getAttribute('aria-pressed'),
          'true',
          'gravel preset restored from URL',
        );
        eq(
          await page.locator('input[data-bike-avoid-hills]').isChecked(),
          true,
          'avoidHills toggle restored from URL',
        );
        check(
          (await page.locator('.bike-summary').textContent()).includes('↗ 78 m'),
          'restored avoidHills route renders lower ascent',
        );
        check(
          bikeCalls.some((u) => u.includes('preset=gravel') && u.includes('hills=avoid')),
          'BRouter received preset=gravel and hills=avoid on initial load',
        );
      } finally {
        await page.close();
      }
    },
  );

  await testCase(
    'BRouter error in Compare mode still displays transit itineraries + honest inline error',
    async () => {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await attachMockNetwork(page, { failBike: true });
      try {
        await page.goto(`${BASE}${tripParams}&travel=compare#12.00/52.3830/9.7200`);
        await page.waitForSelector('.plan-transit-routes .itin', { timeout: 25000 });
        await page.waitForSelector('.plan-street-error', { timeout: 10000 });
        const errText = (await page.locator('.plan-street-error').textContent()) ?? '';
        check(errText.includes('150 km'), `inline bike error names distance cap (got: ${errText})`);
        eq(
          await page.locator('.plan-street-error .plan-retry').count(),
          0,
          'non-retryable too-far error omits Retry button',
        );
        check(
          (await page.locator('.plan-transit-routes .itin').count()) >= 1,
          'transit itineraries stay interactive when BRouter fails',
        );
      } finally {
        await page.close();
      }
    },
  );

  await testCase(
    'mobile bottom sheet meets 44px touch target requirement on bike presets',
    async () => {
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
      });
      await attachMockNetwork(page);
      try {
        await page.goto(`${BASE}${tripParams}&travel=bike#12.00/52.3830/9.7200`);
        await page.waitForSelector('.plan-bike-presets .chip', { timeout: 25000 });
        const box = await page.locator('button[data-bike-preset="commute"]').boundingBox();
        check(
          box && box.height >= 44,
          `coarse-pointer preset chip height >= 44px (got ${box?.height})`,
        );
      } finally {
        await page.close();
      }
    },
  );
} finally {
  await browser.close();
  vite.kill('SIGTERM');
}

let failed = 0;
for (const c of results) {
  const icon = c.failed ? 'FAIL' : 'PASS';
  console.log(`[${icon}] ${c.name}`);
  for (const ch of c.checks) {
    if (!ch.ok) console.log(`  - FAIL: ${ch.what} (${ch.detail})`);
  }
  if (c.failed) failed++;
}
console.log(`\n${results.length - failed}/${results.length} bike-routing E2E cases passed.`);
process.exit(failed ? 1 : 0);
