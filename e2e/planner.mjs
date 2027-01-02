/**
 * End-to-end check of the journey planner, driven against a real deployment.
 *
 *   node e2e/planner.mjs                                  # the published site
 *   node e2e/planner.mjs --url http://127.0.0.1:5173/     # a local dev server
 *   node e2e/planner.mjs --headed                         # watch it run
 *   node e2e/planner.mjs --relay-api                      # see below
 *   node e2e/planner.mjs --autocomplete-only              # deterministic keyboard regression
 *   node e2e/planner.mjs --journey-only --url http://127.0.0.1:5173/
 *   node e2e/planner.mjs --journey-only --grep 'mobile|phone'  # only cases so named
 *
 * The planner is the one part of this app that cannot be checked from the
 * tiles: it is a live conversation with Transitous, and the shapes it returns
 * change with the timetable. So these cases pin down the things that must hold
 * whatever comes back - that a place resolves, that an itinerary is drawn with
 * shared journey-leg colours, that the bike slider actually reaches the request,
 * and that a link restores the whole plan - rather than any particular journey.
 *
 * `--relay-api` answers the Transitous calls from Node instead of from the
 * browser. It exists for sandboxes whose browser cannot reach the open internet
 * even through a proxy; the page still issues its own requests and parses the
 * real responses, only the transport underneath is substituted. Do not use it
 * against a deployment you are actually trying to test the network path of.
 */

import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import {
  at as evening,
  plan,
  tripOf,
  onward,
  DAY,
  LIVE,
  BROKEN,
  TRIP,
} from './journey-fixture.mjs';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const BASE = flag('url', 'https://jnslmk.github.io/OpenRailTransitmap/').replace(/\/?$/, '/');
const HEADED = args.includes('--headed');
const RELAY = args.includes('--relay-api');
const AUTOCOMPLETE_ONLY = args.includes('--autocomplete-only');
const JOURNEY_ONLY = args.includes('--journey-only');
const GREP = new RegExp(flag('grep', ''));
const SCREENSHOTS = flag('screenshots', '/tmp/openrail-journey');

/**
 * A village in the Aller valley, and Hannover Hbf.
 *
 * Chosen because it is the journey this feature exists for: the origin is
 * nowhere near a station, so the planner has to cycle out of it to reach one,
 * and every itinerary is bike + bus/rail. A city-to-city pair would pass these
 * cases without ever exercising the part that matters.
 */
const RURAL = '~52.75500~9.38300~Aller+valley';
const HANNOVER = '~52.37590~9.73200~Hannover+Hbf';

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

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
  if (!GREP.test(name)) return;
  currentCase = { name, checks: [], failed: false };
  results.push(currentCase);
  try {
    await fn();
  } catch (err) {
    check(false, 'threw', String(err?.stack ?? err));
  }
}

/** Wait for the map and the first paint, as legend.mjs does. */
const ready = (page) => page.waitForSelector('body.ready', { timeout: 40000 });

// ---------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------

async function savedStartingPoint(browser) {
  await testCase(
    'saved starting point fills a fresh plan and respects an explicit origin',
    async () => {
      const page = await browser.newPage();
      const from = page.getByRole('combobox', { name: 'From', exact: true });
      const remove = page.getByRole('button', { name: /Remove saved starting point/ });
      try {
        await page.goto(BASE + '?from=' + HANNOVER);
        await page.getByRole('button', { name: 'Save starting point', exact: true }).click();
        await remove.waitFor();

        await page.goto(BASE + '?tab=plan');
        eq(await from.inputValue(), 'Hannover Hbf', 'saved start fills From in a fresh plan');
        eq(
          new URL(page.url()).searchParams.get('from'),
          null,
          'unused prefill stays out of the URL',
        );
        await page.reload();
        eq(await from.inputValue(), 'Hannover Hbf', 'prefill survives a reload');

        await page.goto(BASE + '?from=' + RURAL);
        eq(await from.inputValue(), 'Aller valley', 'explicit origin takes precedence');

        await page.goto(BASE + '?tab=plan');
        await remove.click();
        await page.reload();
        eq(await from.inputValue(), '', 'removing the preference clears future prefills');
      } finally {
        await page.close();
      }
    },
  );
}

async function autocomplete(page) {
  await testCase('autocomplete highlights and commits the current keyboard choice', async () => {
    const from = '.plan-field input[name="from"]';
    const to = '.plan-field input[name="to"]';
    const area = [{ name: 'Braunschweig', adminLevel: 8, default: true }];
    const places = [
      { type: 'PLACE', category: 'place_city', name: 'Braunschweig', lat: 52.26, lon: 10.52 },
      {
        type: 'STOP',
        id: 'hbf',
        name: 'Braunschweig Hbf',
        lat: 52.25,
        lon: 10.54,
        modes: ['REGIONAL_RAIL'],
      },
      ...Array.from({ length: 5 }, (_, i) => ({
        type: 'STOP',
        id: `bus-${i}`,
        name: `Braunschweig Bus ${i}`,
        lat: 52.26,
        lon: 10.52,
        modes: ['BUS'],
      })),
      { type: 'ADDRESS', name: 'Braunschweig Schloss 1', lat: 52.26, lon: 10.52 },
    ].map((place) => ({ ...place, areas: area, country: 'DE' }));
    const address = (name) => ({ type: 'ADDRESS', name, lat: 52.26, lon: 10.52 });
    const gates = new Map();
    const hold = (text) => {
      let release;
      const response = new Promise((resolve) => {
        release = resolve;
      });
      gates.set(text, { response, release });
      const request = page.waitForRequest(
        (request) => new URL(request.url()).searchParams.get('text') === text,
        { timeout: 5000 },
      );
      return { request, release };
    };
    const routeHandler = async (route) => {
      const text = new URL(route.request().url()).searchParams.get('text');
      const gate = gates.get(text);
      if (gate) await gate.response;
      const matches = text === 'Braunsch' ? places : [address(`${text} 1`), address(`${text} 2`)];
      const body = text === 'Nirgendwo' ? [] : matches;
      // A superseded query can already have been aborted by the browser.
      await route.fulfill({ json: body }).catch(() => {});
    };
    await page.route('**/api/v1/geocode?**', routeHandler);
    const active = async (field, name) => {
      await page.waitForFunction(
        ({ field, name }) => {
          const input = document.querySelector(field);
          const row = document.getElementById(input?.getAttribute('aria-activedescendant'));
          return row?.querySelector('.plan-suggestion-name')?.textContent === name;
        },
        { field, name },
      );
      const state = await page.$eval(field, (input) => {
        const list = document.getElementById(input.getAttribute('aria-controls'));
        const row = document.getElementById(input.getAttribute('aria-activedescendant'));
        const bounds = row.getBoundingClientRect();
        const viewport = list.getBoundingClientRect();
        return {
          expanded: input.getAttribute('aria-expanded'),
          listRole: list.getAttribute('role'),
          optionRole: row.getAttribute('role'),
          selected: row.getAttribute('aria-selected'),
          count: list.querySelectorAll('[aria-selected="true"]').length,
          highlighted: row.classList.contains('is-active'),
          visible: bounds.top >= viewport.top && bounds.bottom <= viewport.bottom,
          focused: document.activeElement === input,
        };
      });
      eq(state.expanded, 'true', `${name}: combobox is expanded`);
      eq(state.listRole, 'listbox', `${name}: controls its listbox`);
      eq(state.optionRole, 'option', `${name}: active descendant is an option`);
      eq(state.selected, 'true', `${name}: active option is selected`);
      eq(state.count, 1, `${name}: only one option is selected`);
      check(
        state.highlighted && state.visible && state.focused,
        `${name}: highlighted, visible, input focused`,
        JSON.stringify(state),
      );
    };
    const chosen = async (field, name) => {
      await page.waitForFunction(
        ({ field, name }) => document.querySelector(field)?.value === name,
        { field, name },
      );
      eq(await page.getAttribute(field, 'aria-expanded'), 'false', `${name}: list closed`);
      eq(
        await page.getAttribute(field, 'aria-activedescendant'),
        null,
        `${name}: no stale active descendant`,
      );
      check(
        await page.$eval(field, (input) => document.activeElement === input),
        `${name}: focus survives form redraw`,
      );
    };
    try {
      await page.goto(BASE + '?tab=plan', { waitUntil: 'load' });
      await ready(page);
      const controls = await page.$$eval('.plan-field input', (inputs) =>
        inputs.map((input) => ({
          role: input.getAttribute('role'),
          controls: input.getAttribute('aria-controls'),
          expanded: input.getAttribute('aria-expanded'),
        })),
      );
      check(
        controls.every((input) => input.role === 'combobox' && input.expanded === 'false'),
        'both fields start as closed comboboxes',
      );
      check(
        controls[0].controls !== controls[1].controls,
        'the two fields control independent lists',
      );
      await page.fill(to, 'Braunsch');
      await active(to, 'Braunschweig Hbf');
      eq(
        await page.getAttribute(from, 'aria-expanded'),
        'false',
        'destination suggestions do not expand origin',
      );
      const names = await page.$$eval('#plan-to-suggestions .plan-suggestion-name', (rows) =>
        rows.map((row) => row.textContent),
      );
      check(
        names.includes('Braunschweig') && names.includes('Braunschweig Schloss 1'),
        'city and address remain available',
      );
      await page.press(to, 'ArrowDown');
      await active(to, 'Braunschweig');
      await page.press(to, 'ArrowUp');
      await active(to, 'Braunschweig Hbf');
      await page.press(to, 'ArrowUp');
      await active(to, 'Braunschweig Schloss 1');
      await page.press(to, 'ArrowDown');
      await active(to, 'Braunschweig Hbf');
      await page.press(to, 'Enter');
      await chosen(to, 'Braunschweig Hbf');
      await page.keyboard.type('x');
      eq(
        await page.inputValue(to),
        'Braunschweig Hbfx',
        'typing continues in destination after selection',
      );

      // Start with no committed destination so selecting origin does not plan.
      await page.goto(BASE + '?tab=plan', { waitUntil: 'load' });
      await ready(page);
      await page.fill(from, 'Braunsch');
      await active(from, 'Braunschweig Hbf');
      eq(
        await page.getAttribute(to, 'aria-expanded'),
        'false',
        'origin suggestions do not expand destination',
      );
      await page.press(from, 'ArrowDown');
      await active(from, 'Braunschweig');
      await page.press(from, 'Enter');
      await chosen(from, 'Braunschweig');
      await page.fill(from, 'Schloss');
      eq(
        await page.getAttribute(from, 'aria-activedescendant'),
        null,
        'typing immediately clears stale active option',
      );
      await active(from, 'Schloss 1');
      await page.click('#plan-from-option-1');
      await chosen(from, 'Schloss 2');
      await page.fill(from, 'Braunsch');
      await page.press(from, 'Enter');
      await chosen(from, 'Braunschweig Hbf');

      const early = hold('Frueh');
      await page.fill(from, 'Frueh');
      await early.request;
      await page.press(from, 'Enter');
      early.release();
      await chosen(from, 'Frueh 1');

      const old = hold('Alt');
      await page.fill(from, 'Alt');
      await page.press(from, 'Enter');
      await old.request;
      await page.fill(from, 'Schloss');
      old.release();
      await active(from, 'Schloss 1');
      eq(
        await page.inputValue(from),
        'Schloss',
        'new query cancels pending Enter and ignores stale response',
      );
      await page.press(from, 'ArrowDown');
      await active(from, 'Schloss 2');
      await page.press(from, 'Enter');
      await chosen(from, 'Schloss 2');

      const cancelled = hold('Abbruch');
      await page.fill(from, 'Abbruch');
      await page.press(from, 'Enter');
      await cancelled.request;
      await page.press(from, 'Escape');
      cancelled.release();
      await page.waitForTimeout(450);
      eq(await page.inputValue(from), 'Abbruch', 'Escape cancels pending selection');
      eq(
        await page.getAttribute(from, 'aria-expanded'),
        'false',
        'Escape keeps suggestions closed',
      );
      eq(
        await page.getAttribute(from, 'aria-activedescendant'),
        null,
        'Escape clears active descendant',
      );

      // A name that matches nothing must not strand a search already running.
      let releasePlan;
      const planGate = new Promise((resolve) => {
        releasePlan = resolve;
      });
      const planHandler = async (route) => {
        await planGate;
        await route.fulfill({ json: { itineraries: [], direct: [] } }).catch(() => {});
      };
      await page.route('**/api/v*/plan?**', planHandler);
      await page.goto(`${BASE}?from=${HANNOVER}&to=${RURAL}`, { waitUntil: 'load' });
      await ready(page);
      await page.fill(from, 'Nirgendwo');
      await page.click('.plan-submit');
      await page.waitForSelector('.plan-submit-note:has-text("No place of that name")');
      releasePlan();
      await page.waitForSelector('text=No journeys found');
      await page.unroute('**/api/v*/plan?**', planHandler);

      // A name typed and left unpicked must not leave Find routes dead.
      await page.goto(BASE + '?tab=plan', { waitUntil: 'load' });
      await ready(page);
      await page.fill(from, 'Nirgendwo');
      await page.fill(to, 'Schloss');
      await page.click('.plan-submit');
      await page.waitForSelector('.plan-submit-note:has-text("No place of that name")');
      await page.fill(from, 'Altstadt');
      await page.click('.plan-submit');
      await page.waitForFunction(() => new URL(location.href).searchParams.has('from'));
      const ends = new URL(page.url()).searchParams;
      check(
        ends.get('from').endsWith('Altstadt 1') && ends.get('to').endsWith('Schloss 1'),
        'Find routes takes the best match for typed names',
        page.url(),
      );
    } finally {
      for (const gate of gates.values()) gate.release();
      await page.unroute('**/api/v1/geocode?**', routeHandler);
    }
  });

  await testCase(
    'empty From field offers quick actions and recents without covering To',
    async () => {
      await page.goto(BASE + '?tab=plan', { waitUntil: 'load' });
      await ready(page);
      await page.evaluate(() => {
        localStorage.setItem(
          'openrail.recent-places.v1',
          JSON.stringify([
            {
              place: {
                name: 'Hannover Hbf',
                lat: 52.3767,
                lon: 9.741,
                stopId: 'de_DELFI_de:03241:31',
                area: 'Hannover',
                kind: 'STOP',
              },
              at: Date.now() - 3600_000,
            },
          ]),
        );
        localStorage.setItem(
          'openrail.recent-trips.v1',
          JSON.stringify([
            {
              from: {
                name: 'Göttingen',
                lat: 51.5368,
                lon: 9.9261,
                stopId: 'de_DELFI_de:03159:1',
                area: 'Göttingen',
                kind: 'STOP',
              },
              to: {
                name: 'Freiburg (Breisgau) Hbf',
                lat: 47.9977,
                lon: 7.8412,
                stopId: 'de_DELFI_de:08311:6507',
                area: 'Freiburg',
                kind: 'STOP',
              },
              bikeMinutes: 20,
              carriage: false,
              at: Date.now() - 86_400_000,
            },
          ]),
        );
      });
      const from = page.locator('.plan-field input[name="from"]');
      await from.focus();
      await page.waitForSelector('#plan-from-suggestions.open');
      const layout = await page.evaluate(() => {
        const toBox = document
          .querySelector('.plan-field input[name="to"]')
          .getBoundingClientRect();
        const listBox = document.getElementById('plan-from-suggestions').getBoundingClientRect();
        return {
          toBottom: toBox.bottom,
          listTop: listBox.top,
          text: document.getElementById('plan-from-suggestions').textContent ?? '',
        };
      });
      check(
        layout.listTop >= layout.toBottom - 1,
        'From options sit below the To field without obscuring it',
        JSON.stringify(layout),
      );
      check(layout.text.includes('Current location'), 'offers Current location');
      check(layout.text.includes('Pick on the map'), 'offers Pick on the map');
      check(layout.text.includes('Göttingen → Freiburg (Breisgau) Hbf'), 'offers recent trips');
      check(layout.text.includes('Hannover Hbf'), 'offers recent places');

      // Clear removes recents immediately.
      await page.locator('#plan-from-suggestions .plan-quick-clear').click();
      const afterClear = await page
        .locator('#plan-from-suggestions')
        .evaluate((el) => el.textContent ?? '');
      check(!afterClear.includes('Hannover Hbf'), 'Clear removes recent places');
      check(!afterClear.includes('Göttingen'), 'Clear removes recent trips');
    },
  );

  await testCase('right-clicking the map offers From here / To here and fills Plan', async () => {
    const revHandler = async (route) => {
      await route.fulfill({
        json: [
          {
            type: 'ADDRESS',
            name: 'Domhof 1',
            lat: 52.15,
            lon: 9.95,
            areas: [{ name: 'Hildesheim', adminLevel: 8, default: true }],
          },
        ],
      });
    };
    await page.route('**/api/v1/reverse-geocode?**', revHandler);
    try {
      await page.goto(BASE, { waitUntil: 'load' });
      await ready(page);
      const box = await page.locator('#map').boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
      await page.waitForSelector('.map-pin-card');
      await page.waitForFunction(
        () => document.querySelector('.map-pin-title')?.textContent === 'Domhof 1',
      );
      await page.locator('.map-pin-card .map-pin-primary').click();
      check(await page.locator('.map-search').isHidden(), 'From here hides floating search');
      const fromVal = await page.locator('.plan-field input[name="from"]').inputValue();
      eq(fromVal, 'Domhof 1', 'From here populates the planner origin');
    } finally {
      await page.unroute('**/api/v1/reverse-geocode?**', revHandler);
    }
  });

  await testCase('top search includes geocoded places and opens directions', async () => {
    const geoHandler = async (route) => {
      await route.fulfill({
        json: [
          {
            type: 'STOP',
            id: 'de_DELFI_de:08311:6507',
            name: 'Freiburg (Breisgau) Hbf',
            lat: 47.9977,
            lon: 7.8412,
            areas: [{ name: 'Freiburg im Breisgau', adminLevel: 8, default: true }],
            modes: ['HIGHSPEED_RAIL', 'REGIONAL_RAIL'],
          },
          {
            type: 'PLACE',
            name: 'Marienplatz',
            lat: 48.1372,
            lon: 11.5755,
            areas: [{ name: 'München', adminLevel: 8, default: true }],
          },
        ],
      });
    };
    await page.route('**/api/v1/geocode?**', geoHandler);
    try {
      await page.goto(BASE, { waitUntil: 'load' });
      await ready(page);
      const search = page.locator('.map-search input.search');
      await search.fill('Freibrug');
      await page.waitForSelector('#search-results .place-matches .search-go', { timeout: 5000 });
      const text = await page.locator('#search-results').textContent();
      check(text?.includes('Freiburg (Breisgau) Hbf'), 'typo surfaces geocoded station');
      check(text?.includes('Marienplatz'), 'top search shows geocoded places');
      await page.getByRole('button', { name: 'Directions to Marienplatz', exact: true }).click();
      check(await page.locator('.map-search').isHidden(), 'Directions hides floating search');
      const toVal = await page.locator('.plan-field input[name="to"]').inputValue();
      eq(toVal, 'Marienplatz', 'Directions fills the destination in Plan');
      await page.click('.plan-back');
      await search.fill('');
      await search.fill('Freibrug');
      await search.press('Enter');
      await page.waitForSelector('.plan-form');
      eq(
        await page.locator('.plan-field input[name="to"]').inputValue(),
        'Freiburg (Breisgau) Hbf',
        'Enter waits for geocoding and uses the first destination',
      );
    } finally {
      await page.unroute('**/api/v1/geocode?**', geoHandler);
    }
  });
}

async function journeyLegibility(page) {
  // Fixture-only interception: exercise the real parser, planner, map and controls
  // without depending on a particular live timetable or adding app fallbacks.
  const stop = (name, lon, lat = 52.3759, track = null) => ({
    name,
    stopId: name,
    lon,
    lat,
    track,
    tz: 'Europe/Berlin',
  });
  const origin = stop('Origin', 9.724);
  const central = stop('Hannover Hbf', 9.732);
  const arrival = stop('Lehrte', 9.974, 52.376, '2');
  const departure = stop('Lehrte tram', 9.976, 52.377, '4');
  const east = stop('East', 10.12, 52.36, '1');
  const destination = stop('Destination', 10.2, 52.35);
  const time = (clock) => `2026-10-03T${clock}:00+02:00`;
  const geometry = (points) => {
    let lat = 0,
      lon = 0,
      encoded = '';
    for (const point of points) {
      const nextLat = Math.round(point.lat * 1e5);
      const nextLon = Math.round(point.lon * 1e5);
      for (let value of [nextLat - lat, nextLon - lon]) {
        value = value < 0 ? ~(value << 1) : value << 1;
        while (value >= 0x20) {
          encoded += String.fromCharCode((0x20 | (value & 0x1f)) + 63);
          value >>= 5;
        }
        encoded += String.fromCharCode(value + 63);
      }
      lat = nextLat;
      lon = nextLon;
    }
    return { points: encoded, precision: 5 };
  };
  const leg = (mode, from, to, start, end, duration, withGeometry = true) => ({
    mode,
    duration,
    routeShortName: mode === 'WALK' ? '' : 'RE1',
    routeColor: 'ff0000',
    agencyName: 'Fixture rail',
    from: { ...from, departure: time(start) },
    to: { ...to, arrival: time(end) },
    ...(withGeometry ? { legGeometry: geometry([from, to]) } : {}),
  });
  const legs = [
    leg('WALK', origin, central, '08:55', '09:00', 300),
    leg('REGIONAL_RAIL', central, arrival, '09:00', '09:20', 1200),
    leg('WALK', arrival, departure, '09:20', '09:23', 180),
    leg('REGIONAL_RAIL', departure, east, '09:25', '09:40', 900),
    leg('WALK', east, east, '09:40', '09:40', 0, false),
    leg('REGIONAL_RAIL', east, destination, '09:45', '10:00', 900),
    leg('WALK', destination, destination, '10:00', '10:00', 0, false),
  ];
  const body = {
    itineraries: [
      { startTime: time('08:55'), endTime: time('10:00'), duration: 3900, transfers: 2, legs },
      {
        startTime: time('09:00'),
        endTime: time('10:00'),
        duration: 3600,
        transfers: 0,
        legs: [leg('REGIONAL_RAIL', central, destination, '09:00', '10:00', 3600)],
      },
    ],
  };
  let askedModes = '';
  let askedPage = '';
  let askedTime = '';
  let askedArriveBy = '';
  let laterBody = null;
  let planRequests = 0;
  let responseBody = body;
  let responseStatus = 200;
  let heldResponse = null;
  let releaseRefresh;
  const handler = async (route) => {
    planRequests++;
    const params = new URL(route.request().url()).searchParams;
    askedPage = params.get('pageCursor') ?? '';
    askedTime = params.get('time') ?? '';
    askedArriveBy = params.get('arriveBy') ?? '';
    const json = askedPage === 'fixture-later' && laterBody ? laterBody : responseBody;
    const status = responseStatus;
    askedModes = params.get('transitModes') ?? '';
    if (heldResponse) await heldResponse;
    return route.fulfill({ json, status }).catch(() => {});
  };
  await page.route('**/api/v1/plan?**', handler);
  await mkdir(SCREENSHOTS, { recursive: true });
  try {
    for (const [surface, width, height] of [
      ['desktop', 1280, 900],
      ['mobile', 390, 844],
    ]) {
      await testCase(
        `${surface}: numbered journey, keyboard selection and restoration`,
        async () => {
          await page.setViewportSize({ width, height });
          await page.emulateMedia({ reducedMotion: 'reduce' });
          await page.goto(`${BASE}?tab=plan&from=${RURAL}&to=${HANNOVER}&bike=0&modes=regional`, {
            waitUntil: 'load',
          });
          await ready(page);
          await page.waitForSelector('.itin');
          eq(
            await page.locator('.leg-list').count(),
            0,
            'a fresh search lists every journey closed, to be compared',
          );
          eq(await page.locator('.itin-strip').count(), 2, 'each journey has its own leg bar');
          check(
            (await page.locator('.itin-transfers').first().textContent()).includes('to change'),
            'the row says how long the changes are',
          );
          await page.locator('.itin').first().click();
          await page.waitForSelector('.interchange-select');
          check(await page.locator('.plan-edit').isVisible(), 'completed trip has an edit control');
          check(await page.locator('.plan-form').isHidden(), 'results take priority over the form');
          check(
            await page.locator('.itin-strip .is-walk svg').first().isVisible(),
            'walking icon appears in the route strip',
          );
          await page.waitForFunction(
            () =>
              window.__map.queryRenderedFeatures({
                layers: ['itinerary-changes'],
              }).length === 2,
          );
          const source = await page.evaluate(
            async () => (await window.__map.getSource('itinerary').getData()).features,
          );
          eq(
            source.filter((f) => f.properties.kind === 'change').length,
            2,
            'walking boundary pairs are two changes, not four; access and egress excluded',
          );
          eq(
            await page
              .locator('.interchange-number')
              .allTextContents()
              .then((a) => a.join(',')),
            '1,2',
            'sidebar numbers match the map changes',
          );
          const details = await page.locator('.interchange-select').first().textContent();
          check(
            /Lehrte → Lehrte tram/.test(details) &&
              /5 min to change, 3 min walk, 2 min spare/.test(details),
            'a tight change names its station and does the sum',
            details,
          );
          check(
            /Arrive\s+09:20/.test(details) &&
              /Pl\.\s*2/.test(details) &&
              /Depart\s+09:25/.test(details) &&
              /Pl\.\s*4/.test(details),
            'connection times and platforms',
            details,
          );
          check(
            (await page.locator('.interchange-select').nth(1).textContent()).includes('Walk 0 min'),
            'zero-duration transfer remains a numbered change',
          );
          const colours = await page.$$eval(
            '.itin-wrap.open .leg:not(.leg-street):not(.leg-end) .badge',
            (badges) => badges.map((badge) => badge.style.backgroundColor),
          );
          const mapped = await page.evaluate(async () => {
            const features = (await window.__map.getSource('itinerary').getData()).features;
            return features
              .filter((f) => f.properties.kind === 'transit')
              .map((f) => {
                const el = document.createElement('span');
                el.style.backgroundColor = f.properties.colour;
                return el.style.backgroundColor;
              });
          });
          eq(colours.join(','), mapped.join(','), 'map and sidebar share journey colours');
          check(
            colours[0] !== colours[1] && colours[1] !== colours[2],
            'same official route gets distinct adjacent journey colours',
          );
          const marks = await page.evaluate(
            () =>
              window.__map.queryRenderedFeatures({
                layers: window.__map
                  .getStyle()
                  .layers.filter((l) => l.id.startsWith('stop-') || l.id === 'station-positions')
                  .map((l) => l.id),
              }).length,
          );
          eq(marks, 0, 'unrelated network station marks hidden in Plan');
          eq(
            await page.locator('.itin button, .itin a, .itin input').count(),
            0,
            'overview button contains no interactive controls',
          );
          await page.waitForFunction(
            () =>
              new Set(
                window.__map
                  .queryRenderedFeatures({
                    layers: ['itinerary-labels'],
                  })
                  .map((feature) => feature.properties.label),
              ).size === 4,
          );
          const labelSafety = await page.evaluate(() => {
            const map = window.__map;
            const rect = map.getContainer().getBoundingClientRect();
            const labelsIn = (box) =>
              map
                .queryRenderedFeatures(box, {
                  layers: ['itinerary-labels'],
                })
                .map((feature) => feature.properties.label);
            const controls = [
              ...document.querySelectorAll(
                '.maplibregl-ctrl-top-right .maplibregl-ctrl-group, .maplibregl-ctrl-bottom-right .maplibregl-ctrl-group, .plan-back, #sidebar',
              ),
            ].flatMap((control) => {
              const bounds = control.getBoundingClientRect();
              return bounds.width && bounds.top < rect.bottom && bounds.right > rect.left
                ? labelsIn([
                    [bounds.left - rect.left, bounds.top - rect.top],
                    [bounds.right - rect.left, bounds.bottom - rect.top],
                  ])
                : [];
            });
            // Query the actual rendered symbol hit boxes, not estimated text width.
            const edges = [
              [
                [0, 0],
                [2, rect.height],
              ],
              [
                [rect.width - 2, 0],
                [rect.width, rect.height],
              ],
              [
                [0, 0],
                [rect.width, 2],
              ],
              [
                [0, rect.height - 2],
                [rect.width, rect.height],
              ],
            ].flatMap(labelsIn);
            return {
              labels: [
                ...new Set(
                  labelsIn([
                    [0, 0],
                    [rect.width, rect.height],
                  ]),
                ),
              ],
              controls,
              edges,
            };
          });
          eq(
            // A change also carries its time and platforms, on a second line.
            labelSafety.labels
              .map((label) => label.split('\n')[0])
              .sort()
              .join('|'),
            'East|Lehrte → Lehrte tram|Origin|Destination'.split('|').sort().join('|'),
            'origin, destination and change labels remain rendered',
          );
          eq(
            labelSafety.controls.join(','),
            '',
            'journey labels clear the planner and map controls',
          );
          eq(labelSafety.edges.join(','), '', 'journey labels do not intersect map edges');
          await page.screenshot({ path: `${SCREENSHOTS}/${surface}-overview.png` });
          const alternative = page.locator('.map-alt-label');
          eq(await alternative.count(), 1, 'the other journey has a label on the map');
          check(await alternative.isVisible(), 'the alternative label is shown');
          check(
            /leaves \d\d:\d\d/.test(await alternative.textContent()),
            'the label says when the alternative leaves',
          );
          if (surface === 'desktop') {
            const hovered = () =>
              page.evaluate(
                async () =>
                  (await window.__map.getSource('itinerary-hover').getData()).features.length,
              );
            await page.locator('.itin').nth(1).hover();
            check((await hovered()) > 0, 'pointing at a row draws its route');
            await page.mouse.move(0, 0);
            eq(await hovered(), 0, 'leaving the row removes it');
            await alternative.hover();
            eq(await page.locator('.itin-wrap.linked').count(), 1, 'the label lights its row');
            await page.mouse.move(0, 0);
          } else {
            check(
              (await alternative.boundingBox()).height >= 44,
              'the label is a 44 px touch target',
            );
          }
          const before = new URL(page.url()).searchParams;
          const legControl = page.locator('[data-focus-kind="leg"][data-focus-index="3"]');
          await legControl.focus();
          await page.keyboard.press('Enter');
          eq(await legControl.getAttribute('aria-pressed'), 'true', 'keyboard selects a leg');
          check(
            await legControl.evaluate((el) => document.activeElement === el),
            'selection retains native keyboard focus',
          );
          const opacity = await page.evaluate(() =>
            window.__map.getPaintProperty('itinerary-transit', 'line-opacity'),
          );
          eq(
            JSON.stringify(opacity),
            JSON.stringify(['case', ['in', ['get', 'leg'], ['literal', [3]]], 1, 0.25]),
            'selected leg emphasized, other segments quietened',
          );
          const changeControl = page.locator('.interchange-select').first();
          await changeControl.focus();
          await page.keyboard.press('Space');
          eq(
            await changeControl.getAttribute('aria-pressed'),
            'true',
            'keyboard selects interchange',
          );
          eq(await legControl.getAttribute('aria-pressed'), 'false', 'leg selection cleared');
          const zoom = await page.evaluate(() => window.__map.getZoom());
          check(zoom > 13, 'interchange zooms into walking connection', String(zoom));
          check(
            await page.evaluate(() => !window.__map.isMoving()),
            'reduced-motion map move is immediate',
          );
          for (const key of ['from', 'to', 'bike', 'itin']) {
            eq(
              new URL(page.url()).searchParams.get(key),
              before.get(key),
              `${key}: trip state preserved`,
            );
          }
          await page.screenshot({ path: `${SCREENSHOTS}/${surface}-connection.png` });
          await page.locator('.itin').nth(1).click();
          eq(
            await page.locator('[data-focus-kind][aria-pressed="true"]').count(),
            0,
            'changing itinerary resets focused-leg state',
          );
          eq(await page.locator('.interchange').count(), 0, 'single transit journey has no change');
          await page.locator('.itin').nth(1).click();
          eq(
            await page.evaluate(() =>
              window.__map.getPaintProperty('route-regional', 'line-opacity'),
            ),
            1,
            'clearing itinerary restores network',
          );
          await page.locator('.itin').nth(1).click();
          check(
            await page.locator('.map-search').isHidden(),
            'floating search bar stays hidden during Plan',
          );
          await page.locator('.plan-back').click();
          check(
            await page.locator('.map-search').isVisible(),
            'Back restores the floating search bar',
          );
          const restored = await page.evaluate(() => ({
            opacity: window.__map.getPaintProperty('route-regional', 'line-opacity'),
            tram: window.__map.getLayoutProperty('route-tram', 'visibility'),
            filters: window.__map
              .getStyle()
              .layers.filter((l) => l.id.startsWith('stop-'))
              .map((l) => l.filter),
          }));
          eq(restored.opacity, 1, 'Explore restores normal network opacity');
          eq(restored.tram, 'none', 'active mode filter survives restoration');
          check(
            restored.filters.every((filter) => filter.at(-1) === true),
            'Explore restores station filters',
          );
        },
      );
    }

    await testCase(
      'Refresh routes bypasses fresh cache and recovers from empty/error searches',
      async () => {
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto(
          `${BASE}?tab=plan&from=${RURAL}&to=${HANNOVER}&bike=0&at=2026-10-03T07:00:00Z`,
          { waitUntil: 'load' },
        );
        await ready(page);
        await page.waitForSelector('.itin');
        const initialRequests = planRequests;
        await page.click('.plan-edit');
        await page.click('.plan-submit');
        await page.waitForSelector('.itin');
        eq(planRequests, initialRequests, 'ordinary submit reuses a fresh result');
        await page.locator('.itin').first().click();

        const changedLeg = {
          ...leg('REGIONAL_RAIL', east, destination, '09:10', '10:00', 3000),
          routeShortName: 'RE9',
          from: { ...east, departure: time('09:10'), track: '4' },
        };
        responseBody = {
          itineraries: [
            {
              startTime: time('09:10'),
              endTime: time('10:00'),
              duration: 3000,
              transfers: 0,
              legs: [changedLeg],
            },
          ],
        };
        heldResponse = new Promise((resolve) => {
          releaseRefresh = resolve;
        });
        const refresh = page.getByRole('button', { name: 'Refresh routes', exact: true });
        await refresh.focus();
        const requested = page.waitForRequest('**/api/v1/plan?**');
        await page.keyboard.press('Enter');
        await requested;
        eq(
          await refresh.getAttribute('aria-disabled'),
          'true',
          'refresh is unavailable while loading',
        );
        check(
          await refresh.evaluate((button) => document.activeElement === button),
          'keyboard focus survives the loading redraw',
        );
        await page.keyboard.press('Space');
        eq(planRequests, initialRequests + 1, 'repeat activation does not start another refresh');
        releaseRefresh();
        heldResponse = null;
        await page
          .locator('.itin .itin-long')
          .filter({ hasText: /\bRE9$/ })
          .waitFor();
        check(
          await refresh.evaluate((button) => document.activeElement === button),
          'keyboard focus survives the completed refresh',
        );
        await page
          .getByText('Your selected route is no longer available. Choose another route.')
          .waitFor();
        eq(
          await page.locator('.itin[aria-current="true"]').count(),
          0,
          'refresh does not pick another route',
        );
        await page
          .locator('.itin')
          .filter({ has: page.locator('.itin-long').filter({ hasText: /\bRE9$/ }) })
          .click();
        check(
          (await page.locator('.leg-list').textContent()).includes('Pl. 4'),
          'refreshed platform is displayed',
        );
        await page.waitForFunction(async () => {
          const features = (await window.__map.getSource('itinerary').getData()).features;
          const transit = features.filter((feature) => feature.properties.kind === 'transit');
          return (
            transit.length === 1 &&
            transit[0].geometry.coordinates[0][0] === 10.12 &&
            transit[0].geometry.coordinates.at(-1)[0] === 10.2
          );
        });
        eq(
          await page.locator('.itin-wrap.open').count(),
          1,
          'refreshed journey is selected and drawn on the map',
        );

        responseBody = { itineraries: [] };
        await refresh.click();
        await page.getByText('No journeys found', { exact: true }).waitFor();
        responseBody = body;
        await refresh.focus();
        await page.keyboard.press('Space');
        await page.waitForSelector('.itin');
        eq(planRequests, initialRequests + 3, 'an empty cached search can be explicitly refreshed');

        responseStatus = 503;
        await refresh.click();
        await page.getByText(/^The routing service has a problem/).waitFor();
        responseStatus = 200;
        await page.click('.plan-retry');
        await page.waitForSelector('.itin');
        eq(planRequests, initialRequests + 5, 'refresh retries an errored search');

        await page.goto(BASE + '?tab=plan', { waitUntil: 'load' });
        await ready(page);
        check(await refresh.isHidden(), 'refresh is absent without a journey');
        await page.click('.plan-bike-disclosure > summary');
        const slider = page.locator('.plan-range');
        const carry = page.locator('.plan-bike input[type="checkbox"]');
        await slider.press('End');
        eq(
          await slider.getAttribute('aria-valuetext'),
          '1 h 30 min',
          '90 minutes has a single interpretation',
        );
        check(await carry.isEnabled(), 'cycling enables carriage without needing endpoints');
        await carry.check();
        await slider.press('Home');
        check(
          (await carry.isDisabled()) && !(await carry.isChecked()),
          'No bike clears and disables carriage immediately',
        );
        check(!new URL(page.url()).searchParams.has('carry'), 'walking link omits carriage');
      },
    );
    releaseRefresh?.();
    heldResponse = null;
    responseBody = body;
    responseStatus = 200;
    releaseRefresh = undefined;
    askedModes = '';

    await testCase('refresh keeps an open cycling route after result indices change', async () => {
      const cycling = {
        startTime: time('08:55'),
        endTime: time('09:05'),
        duration: 600,
        legs: [leg('BIKE', origin, central, '08:55', '09:05', 600)],
      };
      responseBody = { ...body, direct: [cycling] };
      try {
        await page.goto(
          `${BASE}?tab=plan&from=${RURAL}&to=${HANNOVER}&at=${encodeURIComponent(time('08:55'))}`,
        );
        await ready(page);
        const modePicker = page.getByRole('group', { name: 'Travel mode' });
        const transit = modePicker.getByRole('button', { name: /^Transit/ });
        await page.locator('.itin').first().waitFor();
        eq(await transit.getAttribute('aria-pressed'), 'true', 'the planner starts in Transit');
        eq(await page.locator('.itin-direct').count(), 0, 'Transit only lists scheduled journeys');
        const initialRequests = planRequests;
        const bike = modePicker.getByRole('button', { name: /^Bike/ });
        await bike.click();
        await page.locator('.itin-direct[aria-expanded="true"][aria-current="true"]').waitFor();
        eq(
          await page.locator('.itin:not(.itin-direct)').count(),
          0,
          'Bike only lists cycling routes',
        );
        eq(planRequests, initialRequests, 'mode selection reuses the loaded route results');
        eq(
          new URL(page.url()).searchParams.get('travel'),
          'bike',
          'the preferred mode is shareable',
        );
        await modePicker.getByRole('button', { name: 'Compare' }).click();
        const street = page.getByRole('region', { name: 'Walk and cycle' });
        const route = street.getByRole('button', { name: /^Cycle/ });
        const selected = await route.getAttribute('data-itinerary');
        responseBody = { itineraries: [body.itineraries[1]], direct: [cycling] };
        await page.getByRole('button', { name: 'Refresh routes', exact: true }).click();
        await page.locator('.itin-direct[aria-expanded="true"][aria-current="true"]').waitFor();
        check((await route.getAttribute('data-itinerary')) !== selected, 'cycling index moved');
        check((await route.textContent()).includes('Leave 08:55'), 'timed cycling shows departure');
        check(
          (await route.textContent()).includes('On map'),
          'the selected route stays on the map',
        );
        check(
          await street.getByText('No walking route found.').isVisible(),
          'missing walking route is explained',
        );
        check(new URL(page.url()).searchParams.has('journey'), 'the selected route is shareable');
        responseBody = { itineraries: [] };
        await page.reload();
        await page.getByText('Could not verify shared journey. Try refreshing.').waitFor();
        await modePicker.getByRole('button', { name: 'Walk', exact: true }).click();
        check(
          !new URL(page.url()).searchParams.has('journey'),
          'changing mode clears the stale shared selection',
        );
        responseBody = { ...body, direct: [cycling] };
        await page.reload();
        await page.getByRole('region', { name: 'Walking route' }).waitFor();
        eq(
          await modePicker
            .getByRole('button', { name: 'Walk', exact: true })
            .getAttribute('aria-pressed'),
          'true',
          'the new mode survives a reload',
        );
      } finally {
        responseBody = body;
      }
    });

    for (const [arriveBy, first, second] of [
      [false, '08:01', '08:13'],
      [true, '08:13', '08:01'],
    ]) {
      await testCase(
        `${arriveBy ? 'Arrive by' : 'Depart at'} uses the newly chosen minute`,
        async () => {
          const initialTime = encodeURIComponent(time(first));
          await page.goto(
            `${BASE}?tab=plan&from=${RURAL}&to=${HANNOVER}&at=${initialTime}&arrive=${Number(arriveBy)}`,
          );
          await ready(page);
          await page.waitForSelector('.itin');
          await page.click('.plan-edit');
          eq(
            askedTime,
            new Date(time(first)).toISOString(),
            'initial search uses the requested time',
          );

          await Promise.all([
            page.waitForRequest((req) => new URL(req.url()).pathname.endsWith('/plan'), {
              timeout: 5000,
            }),
            page.locator('.plan-time').fill(second),
          ]);
          await page.waitForSelector('.itin');
          eq(askedTime, new Date(time(second)).toISOString(), 'editing the minute searches again');
          eq(askedArriveBy, String(arriveBy), 'the edited search retains the time direction');
        },
      );
    }

    await testCase(
      'ticket filters recover from empty results and reset the last mode',
      async () => {
        responseBody = { itineraries: [] };
        try {
          await page.goto(
            `${BASE}?tab=plan&from=${RURAL}&to=${HANNOVER}&fare=ticket&bike=0&at=2026-10-04T07:00:00Z`,
          );
          await page.getByRole('button', { name: 'Change ticket' }).click();
          const ticket = page.getByRole('radio', { name: 'Deutschland-Ticket only' });
          check(
            await ticket.evaluate((el) => el.checked && el === document.activeElement),
            'changing the ticket focuses the current choice',
          );
          const help = page.getByText('What’s included?', { exact: true });
          await help.click();
          check(await page.locator('.plan-fare-help p').isVisible(), 'coverage opens on demand');
          await help.click();
          await page.getByRole('radio', { name: 'All services' }).check();
          await page.getByText('No journeys found', { exact: true }).waitFor();
          check(
            await page.getByRole('button', { name: 'Change ticket' }).isHidden(),
            'unrestricted searches only offer refresh',
          );
          const modes = page.getByRole('group', { name: 'Travel by' });
          for (const mode of await modes.getByRole('button').all()) await mode.click();
          eq(
            await modes.getByRole('button', { pressed: true }).count(),
            5,
            'all modes reset together',
          );
        } finally {
          responseBody = body;
        }
      },
    );

    // The fare presets are a request contract: what the router is allowed to
    // offer, not a client-side prune of what came back. So the check is on the
    // parameter, which is also the part that cannot drift with the timetable.
    await testCase('a ticket preset replaces the mode chips', async () => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(`${BASE}?tab=plan&from=${RURAL}&to=${HANNOVER}&bike=0`, {
        waitUntil: 'load',
      });
      await ready(page);
      await page.click('.plan-edit');
      const ticket = page.getByRole('radio', { name: 'Deutschland-Ticket only' });
      check(await ticket.isHidden(), 'trip options start folded');
      const card = page.getByRole('combobox', { name: 'Discount card' });
      check(await card.isVisible(), 'BahnCard is available with trip options folded');
      await card.selectOption('bc25');
      eq(await card.inputValue(), 'bc25', 'the card selection survives the redraw');
      check(await ticket.isHidden(), 'changing BahnCard keeps trip options folded');
      await card.selectOption('none');
      await page.locator('.plan-options > summary').getByText('All services').click();
      check(await ticket.isVisible(), 'Deutschland-Ticket is available in the first disclosure');
      await page.waitForSelector('.itin');
      check(
        await page.locator('.plan-form .chip').first().isVisible(),
        'chips decide while the preset is All services',
      );

      const settle = async (expected) => {
        for (let i = 0; i < 50 && askedModes !== expected; i++) {
          await page.waitForTimeout(100);
        }
      };
      const TICKET = 'REGIONAL_RAIL,SUBURBAN,SUBWAY,TRAM,BUS,FERRY';
      const ANY = 'HIGHSPEED_RAIL,LONG_DISTANCE,REGIONAL_RAIL,SUBURBAN,SUBWAY,TRAM,BUS,COACH,FERRY';

      await ticket.check();
      await settle(TICKET);
      eq(askedModes, TICKET, 'Deutschland-Ticket routes on Nahverkehr only');
      check(
        !askedModes.includes('HIGHSPEED_RAIL') &&
          !askedModes.includes('LONG_DISTANCE') &&
          !askedModes.includes('COACH'),
        'no ICE, IC/EC, FlixTrain or FlixBus is asked for',
      );
      check(await page.locator('.plan-form .chip').first().isHidden(), 'chips stand down');
      check(await ticket.isChecked(), 'the selected preset survives the results redraw');
      eq(new URL(page.url()).searchParams.get('fare'), 'ticket', 'the preset is in the URL');

      await page.getByRole('radio', { name: 'Regional trains only' }).check();
      await settle('REGIONAL_RAIL,SUBURBAN');
      eq(askedModes, 'REGIONAL_RAIL,SUBURBAN', 'regional is trains only');

      await page.getByRole('radio', { name: 'All services' }).check();
      await page.waitForSelector('.itin');
      // Returning to All services can reuse the fresh first result; refresh
      // explicitly when this request-contract check needs to observe the API.
      await page.click('.plan-submit');
      await page.getByRole('button', { name: 'Refresh routes', exact: true }).click();
      await page.waitForSelector('.itin');
      await page.click('.plan-edit');
      await settle(ANY);
      await page.waitForFunction(() => !!document.querySelector('.plan-form .chip'));
      eq(askedModes, ANY, 'All services hands the decision back to the chips');
    });

    await testCase('a shared later-page journey matches its legs after a reload', async () => {
      const selected = {
        startTime: time('11:00'),
        endTime: time('12:00'),
        duration: 3600,
        transfers: 0,
        legs: [
          {
            ...leg('HIGHSPEED_RAIL', central, destination, '11:00', '12:00', 3600),
            routeShortName: 'ICE 686',
            tripId: 'trip-later',
          },
        ],
      };
      responseBody = { ...body, nextPageCursor: 'fixture-later' };
      laterBody = { itineraries: [selected] };
      try {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(`${BASE}?tab=plan&from=${RURAL}&to=${HANNOVER}&bike=0`);
        await ready(page);
        const later = page.getByRole('button', { name: /Later/ });
        await later.click();
        await page.locator('.itin').filter({ hasText: 'ICE 686' }).click();
        const url = page.url();
        const actualTime = askedTime;
        check(new URL(url).searchParams.has('journey'), 'the selected trip has a share identity');

        laterBody = { itineraries: [body.itineraries[0], selected] };
        await page.reload();
        await page.locator('.itin[aria-expanded="true"]').filter({ hasText: 'ICE 686' }).waitFor();
        eq(askedPage, 'fixture-later', 'the original page is requested');
        eq(askedTime, actualTime, 'leave now is replayed with its original absolute time');
        eq(await page.locator('.itin[aria-expanded="true"]').count(), 1, 'one exact journey opens');

        responseStatus = 503;
        await page.reload();
        await page.locator('.plan-retry').waitFor();
        responseStatus = 200;
        await page.click('.plan-retry');
        await page.locator('.itin[aria-expanded="true"]').filter({ hasText: 'ICE 686' }).waitFor();
        eq(askedPage, 'fixture-later', 'retry keeps the shared page');
        eq(askedTime, actualTime, 'retry keeps the original query time');
        const expectedTime = await page.evaluate(
          (time) =>
            new Date(time).toLocaleString(navigator.language, {
              weekday: 'short',
              day: 'numeric',
              month: 'short',
              hour: '2-digit',
              minute: '2-digit',
            }),
          actualTime,
        );
        check(
          (await page.locator('.plan-trip-summary').innerText()).includes(expectedTime),
          'shared trip shows its fixed date and time',
        );

        laterBody = body;
        await page.reload();
        await page.getByText('Could not verify shared journey', { exact: false }).waitFor();
        eq(
          await page.locator('.itin[aria-expanded="true"]').count(),
          0,
          'no substitute is selected',
        );
      } finally {
        responseBody = body;
        responseStatus = 200;
        laterBody = null;
      }
    });
  } finally {
    await page.unroute('**/api/v1/plan?**', handler);
    await page.emulateMedia({ reducedMotion: null });
    await page.setViewportSize({ width: 1280, height: 900 });
  }
}

/** A real touch phone: narrow and coarse, which a resized desktop page is not. */
async function stationBoard(page) {
  await testCase('a station opens on departures, with punctuality beside them', async () => {
    const stoptimes = (route) =>
      route.fulfill({
        json: {
          stopTimes: ['S5', 'ICE 5'].map((routeShortName, i) => ({
            routeShortName,
            headsign: `Terminus ${i}`,
            mode: i ? 'HIGHSPEED_RAIL' : 'SUBURBAN',
            place: {
              scheduledDeparture: `2027-01-12T08:0${i}:00Z`,
              departure: `2027-01-12T08:0${i}:00Z`,
              tz: 'Europe/Berlin',
            },
          })),
        },
      });
    await page.route('**/api/v1/stoptimes?**', stoptimes);
    try {
      for (const viewport of [
        { width: 1280, height: 900 },
        { width: 390, height: 844 },
      ]) {
        await page.setViewportSize(viewport);
        await page.goto(BASE, { waitUntil: 'load' });
        await ready(page);
        await page.fill('.map-search input', 'Hannover Hbf');
        await page.locator('.station-matches .line-row[data-stop]').first().click();
        await page.waitForSelector('#detail .dep-row');
        const where = `${viewport.width}px`;
        eq(
          await page.getAttribute('#station-departures', 'aria-selected'),
          'true',
          `${where}: departures come first`,
        );
        check(
          await page
            .locator('#detail .dep-row')
            .first()
            .evaluate((row) => {
              const r = row.getBoundingClientRect();
              const body = row.closest('.inspector-body').getBoundingClientRect();
              return r.top >= body.top && r.bottom <= Math.min(body.bottom, window.innerHeight);
            }),
          `${where}: the next train is on screen`,
        );
        await page.waitForSelector('#detail .dep-score:not([hidden])');
        eq(
          await page.locator('#detail .dep-score:not([hidden])').count(),
          1,
          `${where}: only the line the ref identifies carries a score`,
        );
        await page.focus('#station-departures');
        await page.keyboard.press('ArrowRight');
        check(
          await page.locator('#station-panel-lines .pop-lines').isVisible(),
          `${where}: the arrow key opens lines and punctuality`,
        );
        // The next station opened starts on departures again.
        await page
          .locator('#detail .inspector-back:visible, #detail .close:visible')
          .first()
          .click();
        await page.locator('.station-matches .line-row[data-stop]').first().click();
        eq(
          await page.getAttribute('#station-departures', 'aria-selected'),
          'true',
          `${where}: reopening starts on departures`,
        );
      }
    } finally {
      await page.unroute('**/api/v1/stoptimes?**', stoptimes);
      await page.setViewportSize({ width: 1280, height: 900 });
    }
  });
}

async function phone(browser) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  const at = (clock) => `2027-01-12T${clock}:00+01:00`;
  const stop = (name, lat, track) => ({
    name,
    stopId: name,
    lat,
    lon: 9.7,
    track,
    tz: 'Europe/Berlin',
  });
  const rail = (line, from, to, start, end) => ({
    mode: 'REGIONAL_RAIL',
    routeShortName: line,
    tripId: line,
    duration: (Date.parse(at(end)) - Date.parse(at(start))) / 1000,
    from: { ...from, departure: at(start) },
    to: { ...to, arrival: at(end) },
  });
  const itinerary = (legs, start, end) => ({
    startTime: at(start),
    endTime: at(end),
    duration: (Date.parse(at(end)) - Date.parse(at(start))) / 1000,
    legs,
  });
  const a = stop('Aville', 52.4);
  const b = stop('Bstadt', 52.0, '2');
  const c = stop('Cdorf', 51.6);
  let plans = 0;
  await context.route('**/api/v1/geocode?**', (route) => {
    const text = new URL(route.request().url()).searchParams.get('text');
    return route.fulfill({
      json: [{ type: 'ADDRESS', name: text, lat: 52.2, lon: 9.7, country: 'DE' }],
    });
  });
  await context.route('**/api/v1/plan?**', (route) => {
    plans++;
    const missed = new URL(route.request().url()).searchParams.get('fromPlace') === 'Bstadt';
    return route.fulfill({
      json: {
        itineraries: missed
          ? [itinerary([rail('RE9', b, c, '10:30', '11:30')], '10:30', '11:30')]
          : [
              itinerary(
                [rail('RE1', a, b, '09:00', '09:30'), rail('RE2', b, c, '10:10', '11:00')],
                '09:00',
                '11:00',
              ),
            ],
      },
    });
  });
  try {
    await testCase('phone: journeys show as soon as both places are chosen', async () => {
      await page.goto(`${BASE}?tab=plan&at=2027-01-12T08:00:00Z`);
      await ready(page);
      for (const name of ['from', 'to']) {
        const field = page.locator(`.plan-field input[name="${name}"]`);
        await field.tap();
        await field.fill(name === 'from' ? 'Aville' : 'Cdorf');
        await page.locator(`#plan-${name}-suggestions .plan-suggestion`).tap();
      }
      await page.locator('.itin').waitFor();
      check(await page.locator('.plan-form').isHidden(), 'the finished form folds away');
      const box = await page.locator('.itin').boundingBox();
      check(!!box && box.y + box.height <= 844, 'the journey is on screen', JSON.stringify(box));
      eq(
        await page.evaluate(() => document.activeElement?.tagName === 'INPUT'),
        false,
        'no field keeps the keyboard up',
      );
      check(
        (await page.locator('.itin-transfers').textContent()).includes('40 min to change'),
        'the row says the time there is to change',
      );
      check(
        await page.locator('.maplibregl-ctrl-zoom-in').isHidden(),
        'pinch replaces the zoom buttons',
      );
      eq(plans, 1, 'listing journeys issues only the original plan request');
      await page.locator('.itin').tap();
      await page.locator('.missed-text', { hasText: '+30 min' }).waitFor();
      eq(plans, 2, 'opening the journey requests one replacement');
      check(
        /If missed, RE9 at 10:30.*\(\+30 min\)/.test(
          await page.locator('.missed-text').textContent(),
        ),
        'the next workable connection is named',
      );
    });

    await testCase('phone: directions from a station also leave the keyboard down', async () => {
      await page.goto(`${BASE}?tab=explore&from=~52.40000~9.70000~Aville`);
      await ready(page);
      await page.locator('.map-search input.search').first().fill('Hannover Hbf');
      await page.locator('#search-results .line-row[data-stop]').first().tap();
      await page.getByRole('button', { name: 'To here' }).tap();
      await page.locator('.itin').waitFor();
      check(await page.locator('.plan-form').isHidden(), 'the finished form folds away');
      eq(
        await page.evaluate(() => document.activeElement?.tagName === 'INPUT'),
        false,
        'no field keeps the keyboard up',
      );
    });
  } finally {
    await context.close();
  }
}

/**
 * One open journey on a phone, at a fixed moment, with every answer made up here.
 * `body` is what `/plan` says; `trips` what `/trip` says, by trip id.
 */
/** Scores for the fixture's three services, so that its figures can be shown. */
function punctualityFiles() {
  const stations = [
    'Jasperallee, Braunschweig',
    'Hauptbahnhof Süd, Braunschweig',
    'Braunschweig Hbf',
    'Hannover Hbf',
    'Oldenburg(Oldb)Hbf',
  ];
  const score = { onTime: 0.81, median: 1, p90: 9, n: 1000 };
  const bucketEdges = [...Array(21).keys(), 21, 31, 46, 61, 91];
  const line = {
    aggregate: { ...score, cancelRate: 0.01 },
    hist: bucketEdges.map((_, i) => (i < 6 ? 135 : 10)),
    stations: Object.fromEntries(stations.map((name) => [name, score])),
  };
  // Each line's score is a file named for its id: see shared/line-file.ts.
  const files = {
    'f36d1cf361e3a11e.json': 'bus|test|422',
    '10820f63adefffa2.json': 'regional|test|re60',
    '6b299e5463eed3df.json': 'regional|test|re1',
  };
  const index = {
    generated: DAY,
    source: 'test',
    attribution: 'test',
    window: { from: '2026-01', to: '2026-10', months: 10 },
    onTimeThresholdMin: 6,
    bucketEdges,
    counts: Object.fromEntries(Object.values(files).map((id) => [id, score.n])),
  };
  return Object.fromEntries([
    ['index.json', index],
    ...Object.entries(files).map(([file, id]) => [file, { line: id, score: line }]),
  ]);
}

async function openJourney(browser, clock, body, options = {}) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
    timezoneId: options.timezone ?? 'Europe/Berlin',
    ...(options.fares && { serviceWorkers: 'block' }),
  });
  const asked = { plan: [], trip: [], files: [] };
  context.on('request', (request) => asked.files.push(request.url()));
  const seen = {
    trips: body,
    fail: false,
    hold: null,
    disruptions: [],
    holdOnward: null,
    fareRequests: [],
  };
  await context.route('**/api/v*/plan?**', async (route) => {
    const params = new URL(route.request().url()).searchParams;
    asked.plan.push(params);
    const from = params.get('fromPlace');
    if (from === 'hannover' && seen.holdOnward) await seen.holdOnward;
    const json = from === 'hannover' ? onward : from === 'bs' ? { itineraries: [] } : body;
    await route.fulfill({ json }).catch(() => {});
  });
  await context.route('**/api/v*/trip?**', async (route) => {
    const id = new URL(route.request().url()).searchParams.get('tripId');
    asked.trip.push(id);
    const { hold, fail, trips } = seen;
    if (hold) await hold;
    await route.fulfill(fail ? { status: 503 } : { json: tripOf(trips, id) }).catch(() => {});
  });
  if (options.stoptimes) {
    await context.route('**/api/v*/stoptimes?**', async (route) => {
      const stopId = new URL(route.request().url()).searchParams.get('stopId');
      await route.fulfill({ json: { stopTimes: options.stoptimes[stopId] ?? [] } }).catch(() => {});
    });
  }
  if (options.fares) {
    // Keep live basemap availability and upstream prices out of these cases.
    const tileOrigin = 'https://tiles.openfreemap.org';
    const cors = { 'access-control-allow-origin': '*' };
    await context.route(`${tileOrigin}/planet`, (route) =>
      route.fulfill({
        headers: cors,
        json: {
          tilejson: '3.0.0',
          tiles: [`${tileOrigin}/fare-fixture/{z}/{x}/{y}.pbf`],
          minzoom: 0,
          maxzoom: 14,
        },
      }),
    );
    await context.route(`${tileOrigin}/fare-fixture/**`, (route) =>
      route.fulfill({ status: 204, headers: cors }),
    );
    await context.route('**/*', (route) =>
      route.request().method() === 'POST' ? route.abort() : route.fallback(),
    );
    await context.route(
      (url) => url.pathname.endsWith('/fare-quotes'),
      async (route) => {
        const request = route.request();
        if (request.method() === 'OPTIONS') {
          return route.fulfill({
            status: 204,
            headers: {
              ...cors,
              'access-control-allow-methods': 'POST, OPTIONS',
              'access-control-allow-headers': 'content-type',
            },
          });
        }
        const body = request.postDataJSON();
        seen.fareRequests.push(body);
        const json = await options.fares(body);
        return route.fulfill({
          ...(json ? { json } : { status: 503 }),
          headers: cors,
        });
      },
    );
  }
  // Deutsche Bahn only answers in the case that is about it.
  const db = { changes: '<timetable/>' };
  if (options.disruptions)
    await context.route('https://rail-api.lemke.dev/disruptions', (route) =>
      Promise.resolve(options.heldUntil).then(() =>
        route.fulfill({
          json: { fetchedAt: evening(clock), disruptions: seen.disruptions },
          headers: { 'access-control-allow-origin': '*' },
        }),
      ),
    );
  await context.route('https://iris.noncd.db.de/**', (route) => {
    if (!options.db) return route.abort();
    const url = route.request().url();
    if (options.iris)
      return route.fulfill({
        body: options.iris(url),
        headers: { 'access-control-allow-origin': '*' },
      });
    const body = url.includes('/station/')
      ? '<stations><station name="Braunschweig Hbf" eva="8000049"/></stations>'
      : url.includes('/plan/')
        ? '<timetable><s id="x-1"><tl c="RE" n="95784"/><dp pt="2611181817" pp="5" l="RE60" ppth="Peine|Hannover Hbf"/></s></timetable>'
        : db.changes;
    return route.fulfill({ body, headers: { 'access-control-allow-origin': '*' } });
  });
  if (options.punctuality) {
    const files = punctualityFiles();
    await context.route('**/punctuality/*.json', (route) => {
      const name = new URL(route.request().url()).pathname.split('/').pop();
      return route.fulfill(files[name] ? { json: files[name] } : { status: 404 });
    });
  }
  const page = await context.newPage();
  page.on('pageerror', (err) => check(false, 'page error', err.message));
  const expand = async () => {
    await page.locator('.itin').first().click();
    await page.locator('.leg-list').waitFor();
    if (
      options.fares &&
      (await page.locator('.itin-ticket-result').textContent()) === 'Automatic prices unavailable.'
    ) {
      throw new Error(
        'Start Vite with VITE_RAIL_FARE_QUOTES_URL=/fare-quotes or run node e2e/fare.mjs.',
      );
    }
  };
  try {
    await page.clock.install({ time: new Date(options.date ?? evening(clock)) });
    await page.goto(`${BASE}?tab=plan&${TRIP}&at=2026-11-18T16:50:00Z`);
    await ready(page);
    await page.locator('.itin').first().waitFor();
    if (!options.closed) await expand();
  } catch (error) {
    await context.close();
    throw error;
  }
  const text = async (selector) =>
    (await page.locator(selector).first().innerText()).replace(/\s+/g, ' ').trim();
  /** Leave the tab for a while and come back to it. */
  const away = async (minutes) => {
    const hide = (hidden) =>
      page.evaluate((hidden) => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
        document.dispatchEvent(new Event('visibilitychange'));
      }, hidden);
    await hide(true);
    await page.clock.fastForward(minutes * 60_000);
    await hide(false);
  };
  return { context, page, asked, seen, db, text, away, expand };
}

const CHANGE = (n) => `.interchange[data-change="${n}"]`;
const LEG = (n) => `.leg[data-leg="${n}"]`;

async function liveJourney(browser) {
  const journeyCase = (name, clock, body, fn, options) =>
    testCase(name, async () => {
      const opened = await openJourney(browser, clock, body, options);
      try {
        await fn(opened);
      } finally {
        await opened.context.close();
      }
    });

  await journeyCase(
    'phone: scrolling journey details leaves the map canvas alone',
    '17:40',
    plan(LIVE),
    async ({ page }) => {
      const observed = await page.locator('.workspace-body').evaluate(async (panel) => {
        const map = window.__map;
        const scrollTop = panel.scrollTop;
        let resizes = 0;
        const onResize = () => resizes++;
        map.on('resize', onResize);
        try {
          panel.scrollTop = scrollTop === 0 ? 100 : 0;
          // Mobile browser chrome can move the visual viewport without
          // changing its dimensions. Desktop emulation has no address bar.
          window.visualViewport.dispatchEvent(new Event('scroll'));
          await new Promise((resolve) => requestAnimationFrame(resolve));
          return {
            scrolled: panel.scrollTop !== scrollTop,
            overscroll: getComputedStyle(panel).overscrollBehaviorY,
            resizes,
          };
        } finally {
          map.off('resize', onResize);
        }
      });
      eq(observed.scrolled, true, 'the journey details can scroll');
      eq(observed.overscroll, 'contain', 'scroll stays inside the panel at its edges');
      eq(observed.resizes, 0, 'scrolling does not resize the map');
    },
  );

  await journeyCase(
    'live A: an unscored tight change warns, and a comfortable one stays small',
    '17:40',
    plan({ busTimes: ['18:01', '18:12'], walkEnd: '18:17', re60Track: null }),
    async ({ page, text }) => {
      const tight = await text(CHANGE(1));
      check(/5 min to change, 5 min walk, no spare time/.test(tight), 'the sum is said', tight);
      check(!/%/.test(tight), 'no probability is invented', tight);
      check(
        await page
          .locator(`${CHANGE(1)}.is-tight svg`)
          .first()
          .isVisible(),
        'with an icon',
      );
      const small = `${await text(`${CHANGE(2)} .interchange-lead`)} ${await text(`${CHANGE(2)} .interchange-meta`)}`;
      check(/18 min to change/.test(small) && /210 m/.test(small), 'time and distance', small);
      check(!/19:20|Hannover/.test(small), 'nothing the stops already say', small);
      check(await page.locator(`${CHANGE(2)}.is-compact`).isVisible(), 'compact');
      const heights = await page
        .locator('.interchange-select, .missed-ask, .leg-stops > summary, .journey-update')
        .evaluateAll((nodes) => nodes.map((n) => Math.round(n.getBoundingClientRect().height)));
      check(
        heights.length >= 6 && heights.every((h) => h >= 44),
        'every control is a 44 px target',
        heights.join(),
      );
      // A manual fallback remains on the other change.
      check(
        await page.locator(`${CHANGE(2)} .missed-ask`).evaluate((node) => {
          node.scrollIntoView({ block: 'center' });
          const box = node.getBoundingClientRect();
          return [box.top + 2, box.bottom - 2].every(
            (y) => document.elementFromPoint(box.left + 10, y) === node,
          );
        }),
        'the way out takes a tap over its whole height',
      );
      check(/Platform not given/i.test(await text(LEG(3))), 'a missing train platform is said');
      eq(
        await page.locator(`${LEG(3)} .leg-status.is-onTime`).count(),
        0,
        'a timetable time is not called on time',
      );
      check(/Planned times/i.test(await text(LEG(3))), 'but is called planned');
      check(
        /Pl\. 8/.test(await text(`${LEG(5)} .leg-arrival`)),
        'the last service names its arrival platform',
      );
    },
  );

  const boardingIris = (raw) => {
    const url = decodeURIComponent(raw);
    const [, kind, key, hour] = /timetable\/(\w+)\/([^/]+)(?:\/\d+\/(\d+))?/.exec(url) ?? [];
    if (kind === 'station') {
      const stations = {
        'Braunschweig Hbf': '8000049',
        'Hannover Hbf': '8000152',
      };
      const [name, eva] =
        Object.entries(stations).find(([entry, number]) => entry === key || number === key) ?? [];
      return `<stations>${name ? `<station name="${name}" eva="${eva}"/>` : ''}</stations>`;
    }
    if (key === '8000049') {
      if (kind === 'fchg')
        return `<timetable><s id="re60-2611181817-1" eva="8000049"><dp pt="2611181817" pp="5" l="RE60" ppth="Peine|Hannover Hbf|Rheine"><m id="q91" t="q" c="91" ts="2611181700"/><m id="q96" t="q" c="96" ts="2611181700"/><m id="q79" t="q" c="79" ts="2611181700"/><m id="q83" t="q" c="83" ts="2611181700"/></dp></s></timetable>`;
      if (hour !== '18') return '<timetable/>';
      return '<timetable><s id="re60-2611181817-1"><tl c="RE" o="WFB" n="95784"/><dp pt="2611181817" pp="5" l="RE60" ppth="Peine|Hannover Hbf|Rheine"/></s></timetable>';
    }
    if (key === '8000152') {
      if (kind === 'fchg') return '<timetable/>';
      if (hour !== '19') return '<timetable/>';
      return '<timetable><s id="re60-2611181817-2"><tl c="RE" o="WFB" n="95784"/><ar pt="2611181902" pp="9" l="RE60" ppth="Braunschweig Hbf|Peine"/></s></timetable>';
    }
    return '<timetable/>';
  };

  await journeyCase(
    'live boarding: availability, conditions and equipment stay separate',
    '17:40',
    plan(),
    async ({ page, text }) => {
      await page.locator(`${LEG(3)} .leg-boarding-status.is-warn`).waitFor({ timeout: 10000 });
      const re60 = await text(`${LEG(3)} .leg-boarding`);
      check(/Bikes\s+Sources disagree/.test(re60), 'conflicting bike data is unknown', re60);
      check(/Wheelchair\s+Accessible/.test(re60), 'explicit access is shown', re60);
      check(
        !/Conditions|Equipment|WestfalenBahn/.test(re60),
        'conditions, equipment and the operator start inside the tooltip',
        re60,
      );
      const leg3Tip = page.locator(`${LEG(3)} .leg-boarding-tip`);
      check(!(await leg3Tip.isVisible()), 'the boarding tooltip starts closed');
      const leg3More = page.locator(`${LEG(3)} .leg-boarding-more`);
      await leg3More.click();
      check(await leg3Tip.isVisible(), 'the details trigger opens the tooltip');
      eq(
        await leg3More.getAttribute('aria-expanded'),
        'true',
        'the trigger reports the tooltip open',
      );
      const re60tip = await text(`${LEG(3)} .leg-boarding-tip`);
      check(
        /Conditions Reservation may be required, One source says no bikes, Boarding not guaranteed/.test(
          re60tip,
        ),
        'reservation and conditions are named separately',
        re60tip,
      );
      check(
        /Equipment No multi-purpose area, No boarding aid on the train/.test(re60tip),
        'equipment is named as equipment',
        re60tip,
      );
      check(
        /Operator WestfalenBahn/.test(re60tip),
        'the operator is named in the details tooltip',
        re60tip,
      );
      check(!/\u00b7/.test(re60tip), 'boarding copy uses no middle-dot separators', re60tip);
      check(!/Booking required/.test(re60tip), 'missing certainty never becomes a booking demand');
      await leg3More.click();
      check(!(await leg3Tip.isVisible()), 'clicking the trigger again closes the tooltip');
      eq(
        await leg3More.getAttribute('aria-expanded'),
        'false',
        'the trigger reports the tooltip closed',
      );

      await page.mouse.move(400, 300);
      await leg3More.hover();
      check(await leg3Tip.isVisible(), 'hover opens the tooltip');
      await leg3Tip.hover();
      check(await leg3Tip.isVisible(), 'hover stays open across the gap onto the tooltip');
      await page.mouse.move(400, 300);
      await page.waitForTimeout(200);
      check(!(await leg3Tip.isVisible()), 'leaving the tooltip closes it');
      await leg3More.hover();
      check(await leg3Tip.isVisible(), 'hover opens it again');
      await page.keyboard.press('Escape');
      check(!(await leg3Tip.isVisible()), 'Escape dismisses a hover-only tooltip');
      await page.mouse.move(400, 300);

      await page.locator(`${LEG(3)} .plan-view-trip`).focus();
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Shift+Tab');
      check(
        await leg3More.evaluate((node) => document.activeElement === node),
        'keyboard focus lands on Details',
      );
      check(await leg3Tip.isVisible(), 'focus opens the tooltip');
      await page.keyboard.press('Enter');
      check(!(await leg3Tip.isVisible()), 'Enter closes an open tooltip');
      await page.keyboard.press('Enter');
      check(await leg3Tip.isVisible(), 'Enter reopens the tooltip');
      await page.keyboard.press('Space');
      check(!(await leg3Tip.isVisible()), 'Space closes an open tooltip');
      await page.keyboard.press('Space');
      check(await leg3Tip.isVisible(), 'Space reopens the tooltip');
      await page.keyboard.press('Escape');
      check(!(await leg3Tip.isVisible()), 'Escape closes a focused tooltip');

      const moreBox = await leg3More.boundingBox();
      await page.mouse.move(moreBox.x + moreBox.width / 2, moreBox.y + moreBox.height / 2);
      check(await leg3Tip.isVisible(), 'hovering the focused trigger keeps it open');
      await page.keyboard.press('Enter');
      check(
        !(await leg3Tip.isVisible()),
        'keyboard activation closes while the pointer rests on Details',
      );

      await leg3More.click();
      check(await leg3Tip.isVisible(), 'click pins the tooltip open');
      await page.mouse.click(400, 300);
      check(!(await leg3Tip.isVisible()), 'outside pointer dismissal closes it');

      await page.locator(`${LEG(3)} .plan-view-trip`).focus();
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Shift+Tab');
      check(await leg3Tip.isVisible(), 'keyboard focus opens it again');
      const cardBox = await page.locator(`${LEG(3)} .leg-boarding`).boundingBox();
      await page.mouse.move(cardBox.x + 8, cardBox.y + 8);
      check(await leg3Tip.isVisible(), 'pointer resting inside the strip keeps it open');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      check(
        await page
          .locator(`${LEG(3)} .plan-view-trip`)
          .evaluate((node) => document.activeElement === node),
        'forward tab reaches View trip stops',
      );
      check(!(await leg3Tip.isVisible()), 'tabbing out of the strip dismisses the tooltip');
      check(
        await page.locator(`${LEG(3)} .plan-view-trip`).evaluate((node) => {
          const box = node.getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          return hit === node || node.contains(hit);
        }),
        'the newly focused button is unobscured',
      );
      eq(
        await page.locator(`${LEG(3)} .leg-note`).count(),
        0,
        'boarding notes are not repeated as a general note',
      );
      const handoff = page.locator(`${LEG(3)} .leg-boarding-link`, { hasText: 'Check on bahn.de' });
      check((await handoff.count()) === 1, 'a handoff is offered');
      check(
        /bahn\.de/.test((await handoff.getAttribute('href')) ?? ''),
        'the handoff goes to bahn.de',
      );
      check(
        !/WestfalenBahn/.test(await text(`${LEG(3)} .leg-boarding-handoff`)),
        'the operator is no longer repeated beside the handoff',
      );
      const flags = await text(`${LEG(3)} .leg-flags`);
      check(
        !/Bikes carried|Reservation/.test(flags),
        'rail flags do not duplicate boarding details',
        flags,
      );

      const re1 = await text(`${LEG(5)} .leg-boarding`);
      check(/Bikes\s+Carried/.test(re1), 'a stated bike policy is shown', re1);
      check(
        /Wheelchair\s+Not published/.test(re1),
        'NOT_ACCESSIBLE is not rendered as a refusal',
        re1,
      );
      check(
        !/Conditions|Equipment/.test(re1),
        'leg 5 keeps conditions and equipment in its tooltip',
        re1,
      );
      const leg5More = page.locator(`${LEG(5)} .leg-boarding-more`);
      await leg5More.click();
      const re1tip = await text(`${LEG(5)} .leg-boarding-tip`);
      check(
        /Conditions Reservation not required/.test(re1tip),
        'NONE is rendered as not required',
        re1tip,
      );
      check(
        /Equipment Not published/.test(re1tip),
        'missing equipment is said as unpublished',
        re1tip,
      );
      await leg5More.click();
      eq(
        await page.locator(`${LEG(1)} .leg-boarding`).count(),
        0,
        'the bus leg has no rail boarding section',
      );

      await page.locator(`${LEG(3)} .plan-view-trip`).click();
      await page.locator('.plan-trip-stops').waitFor();
      await page
        .locator('.plan-trip-stops .leg-boarding-status.is-warn')
        .waitFor({ timeout: 10000 });
      eq(
        await page.locator('.plan-trip-stops .leg-boarding').count(),
        1,
        'the trip view keeps the section',
      );
      const tripTip = page.locator('.plan-trip-stops .leg-boarding-tip');
      check(!(await tripTip.isVisible()), 'the trip view tooltip starts closed');
      await page.locator('.plan-trip-stops .leg-boarding-more').click();
      check(await tripTip.isVisible(), 'the trip view opens conditions and equipment');
      const trip = await text('.plan-trip-stops .leg-boarding-tip');
      check(
        /Conditions Reservation may be required/.test(trip) &&
          /No boarding aid on the train/.test(trip),
        'the trip view carries the same facts',
        trip,
      );
    },
    { db: true, iris: boardingIris },
  );

  await journeyCase(
    'live boarding: unpublished fields stay unknown rather than becoming refusals',
    '17:40',
    plan({
      re60: { bikesAllowed: undefined, wheelchairAccessible: undefined, reservation: undefined },
      re1: { bikesAllowed: undefined, wheelchairAccessible: undefined, reservation: undefined },
    }),
    async ({ page, text }) => {
      const boarding = await text(`${LEG(3)} .leg-boarding`);
      check(/Bikes\s+Not published/.test(boarding), 'missing bikes are unknown', boarding);
      check(
        /Wheelchair\s+Not published/.test(boarding),
        'missing wheelchair data is unknown',
        boarding,
      );
      check(
        !/Conditions|Equipment/.test(boarding),
        'missing fields stay in the details tooltip',
        boarding,
      );
      await page.locator(`${LEG(3)} .leg-boarding-more`).click();
      const boardingTip = await text(`${LEG(3)} .leg-boarding-tip`);
      check(
        /Conditions Reservation status not published/.test(boardingTip),
        'missing reservation data is unknown',
        boardingTip,
      );
      check(
        /Equipment Not published/.test(boardingTip),
        'missing equipment is explained',
        boardingTip,
      );
      check(
        !/Bikes Not carried|Booking required|Reservation may be required|Wheelchair not accessible/.test(
          boardingTip,
        ),
        'absence never becomes a negative or a demand',
        boardingTip,
      );
    },
  );

  await journeyCase(
    'live boarding: supplied route link and DB handoff both stay available',
    '17:40',
    plan({ re60: { routeUrl: 'https://www.westfalenbahn.de/' } }),
    async ({ page, text }) => {
      const leg = LEG(3);
      const handoff = page.locator(`${leg} .leg-boarding-handoff`);
      await handoff.waitFor({ timeout: 10000 });
      eq(
        await handoff.locator('.leg-boarding-link').count(),
        2,
        'the supplied route link and DB handoff both show',
      );
      const route = handoff.locator('.leg-boarding-link', { hasText: 'WestfalenBahn' });
      eq(await route.count(), 1, 'the supplied link keeps the operator label');
      eq(
        await route.getAttribute('href'),
        'https://www.westfalenbahn.de/',
        'the supplied route URL is kept',
      );
      const db = handoff.locator('.leg-boarding-link', { hasText: 'Check on bahn.de' });
      eq(await db.count(), 1, 'the DB handoff is still offered for a German leg');

      await page.setViewportSize({ width: 320, height: 844 });
      await page.locator(`${leg} .leg-boarding`).scrollIntoViewIfNeeded();
      await page.waitForTimeout(100);
      const more = page.locator(`${leg} .leg-boarding-more`);
      const moreBox = await more.boundingBox();
      const routeBox = await route.boundingBox();
      const dbBox = await db.boundingBox();
      check(
        routeBox.y >= moreBox.y + moreBox.height - 1,
        'wrapped coarse-pointer controls sit on separate rows',
        JSON.stringify({ moreBox, routeBox, dbBox }),
      );
      for (const [name, box, selector, label] of [
        ['Details', moreBox, '.leg-boarding-more', 'Details'],
        ['route link', routeBox, '.leg-boarding-link', 'WestfalenBahn'],
        ['DB handoff', dbBox, '.leg-boarding-link', 'Check on bahn.de'],
      ]) {
        check(box.height >= 44, `${name} reserves a 44 px tap target`, String(box.height));
        const hits = await page.evaluate(
          ({ box, selector, label }) => {
            const x = box.x + box.width / 2;
            return [box.y + 2, box.y + box.height / 2, box.y + box.height - 2].map((y) => {
              const hit = document.elementFromPoint(x, y);
              const target = hit?.closest(selector);
              return !!target && target.textContent.includes(label);
            });
          },
          { box, selector, label },
        );
        check(
          hits.every(Boolean),
          `${name} takes the tap over its whole height`,
          JSON.stringify(box),
        );
      }

      await more.hover();
      const tip = page.locator(`${leg} .leg-boarding-tip`);
      check(await tip.isVisible(), 'hover opens the tooltip on the wrapped strip');
      await page.mouse.move(routeBox.x + routeBox.width / 2, routeBox.y + routeBox.height / 2);
      await page.waitForTimeout(250);
      check(await tip.isVisible(), 'hover stays open across a wrapped handoff row');
      await tip.hover();
      check(await tip.isVisible(), 'hover then reaches the tooltip itself');
      await page.keyboard.press('Escape');
      check(!(await tip.isVisible()), 'Escape closes the hovered tooltip');

      await page.locator(`${leg} .leg-boarding-more`).click();
      const tipText = await text(`${leg} .leg-boarding-tip`);
      check(
        /Operator WestfalenBahn/.test(tipText),
        'the operator stays in the tooltip with a route link',
        tipText,
      );
    },
  );

  await journeyCase(
    'live B: late, on time, and stops on the way by keyboard',
    '17:50',
    plan({
      ...LIVE,
      re60Times: [
        ['18:17', '18:28'],
        ['19:02', '19:11'],
      ],
    }),
    async ({ page, asked, text }) => {
      const late = await text(LEG(3));
      check(/18:17.*18:28/.test(late) && /11 min late/.test(late), 'late departure', late);
      check(/19:02.*19:11/.test(late) && /9 min late/.test(late), 'late arrival', late);
      check(/On time/.test(await text(LEG(1))), 'a live-confirmed time says so');
      check(/On time/.test(await text(`${LEG(5)} .leg-arrival`)), 'so does an arrival');
      const end = await text('.leg-end');
      check(!/On time/.test(end), 'but not the end of a walk', end);
      check(
        /45 min|43 min/.test(await text(`${LEG(3)} .leg-stops > summary`)),
        'duration and stops share a line',
      );
      const summary = page.locator(`${LEG(5)} .leg-stops > summary`);
      check(await page.locator(`${LEG(5)} .leg-stop-list`).isHidden(), 'stops start folded');
      await summary.focus();
      await page.keyboard.press('Enter');
      const stops = await text(`${LEG(5)} .leg-stop-list`);
      check(/19:52 Nienburg.*20:40 Bremen Hbf.*20:55 Delmenhorst/.test(stops), 'stops', stops);
      await page.clock.runFor(30_000);
      check(await page.locator(`${LEG(5)} .leg-stop-list`).isVisible(), 'and stay open');
      eq(asked.trip.length, 0, 'opening and waiting asks nothing');
    },
  );

  await journeyCase(
    'live C: a broken change is named on top, with the way out',
    '18:40',
    plan(BROKEN),
    async ({ page, asked, text }) => {
      const banner = await text('.journey-alert');
      check(
        /Change 2 no longer works: you arrive 19:22, RE1 leaves 19:20/.test(banner),
        'the banner names what broke',
        banner,
      );
      eq(await page.locator(`${CHANGE(2)} .missed-ask`).count(), 0, 'one button, not two');
      check(await page.locator(`${CHANGE(2)}.is-bad`).isVisible(), 'its card is marked');
      await page.locator('.journey-alert .missed-text', { hasText: 'IC 2032' }).waitFor();
      eq(asked.plan.length, 2, 'one replacement lookup alongside the alert');
      eq(
        asked.plan.at(-1).get('time'),
        new Date(evening('19:26')).toISOString(),
        'from the live arrival plus the walk',
      );
    },
  );

  await journeyCase(
    'phone: the open journey alone previews the tightest change and drops a superseded lookup',
    '17:40',
    plan({ re60Times: ['18:35', '19:02'] }),
    async ({ page, asked, seen }) => {
      eq(asked.plan.length, 1, 'the list asks for no replacements');
      let release;
      seen.holdOnward = new Promise((resolve) => (release = resolve));
      const requested = page.waitForRequest((request) => {
        const url = new URL(request.url());
        return url.pathname.endsWith('/plan') && url.searchParams.get('fromPlace') === 'hannover';
      });
      await page.locator('.itin').first().tap();
      await requested;
      await page.locator(`${CHANGE(2)} .missed-text`, { hasText: 'Finding routes' }).waitFor();
      eq(
        asked.plan.at(-1).get('fromPlace'),
        'hannover',
        'the walk-adjusted tightest change is used',
      );
      check(
        await page.locator(`${CHANGE(1)} .missed-ask`).isVisible(),
        'other change can be checked manually',
      );
      await page.locator('.itin').nth(1).tap();
      release();
      await page.locator('.itin-wrap.open .leg-list').waitFor();
      eq(await page.locator('.missed').count(), 0, 'a direct journey cannot inherit the preview');
      seen.holdOnward = null;
      await page.locator('.itin').first().tap();
      await page.locator(`${CHANGE(2)} .missed-text`, { hasText: '+23 min' }).waitFor();
      check(
        (await page.locator(`${CHANGE(2)} .missed-text`).innerText()).includes('IC 2032'),
        'the service and arrival penalty appear together',
      );
      const count = asked.plan.length;
      await page.locator('.itin').first().tap();
      await page.locator('.itin').first().tap();
      await page.locator(`${CHANGE(2)} .missed-text`, { hasText: '+23 min' }).waitFor();
      eq(asked.plan.length, count, 'an unchanged answer is reused');
      seen.fail = true;
      await page.clock.fastForward(131 * 60_000);
      const change = page.locator(CHANGE(2));
      await change.locator('.missed-ask', { hasText: 'If missed' }).waitFor({ state: 'attached' });
      eq(await change.locator('.missed-text').textContent(), '', 'departed replacement is removed');
      eq(asked.plan.length, count, 'expiry restores the button without another search');
    },
    { closed: true },
  );

  await journeyCase(
    'live: a retimed tightest change restores the superseded manual lookup',
    '17:40',
    plan({ re60Times: ['18:35', '19:02'] }),
    async ({ page, seen }) => {
      let release;
      seen.holdOnward = new Promise((resolve) => (release = resolve));
      try {
        await page.locator('.itin').first().tap();
        await page.locator(`${CHANGE(2)} .missed-text`, { hasText: 'Finding routes' }).waitFor();
        seen.trips = plan({
          busTimes: ['18:01', ['18:10', '18:31']],
          bus: { realTime: true },
          re60Times: ['18:35', '19:02'],
        });
        await page.locator('.journey-update').tap();
        await page.locator('.journey-alert').waitFor();
        await page.locator(`${CHANGE(2)} .missed-ask`, { hasText: 'If missed' }).waitFor();
      } finally {
        release();
      }
    },
    { closed: true },
  );

  await journeyCase(
    'live catch timing uses both endpoint reports and expires when the refresh fails',
    '18:40',
    plan({
      ...LIVE,
      re60Times: ['18:17', ['19:02', '19:10']],
      re1Times: [['19:20', '19:25'], '21:23'],
    }),
    async ({ page, seen, away, text }) => {
      const badge = page.locator(`${CHANGE(2)} .interchange-forecast`);
      await badge.waitFor();
      eq(
        await text(`${CHANGE(2)} .interchange-forecast`),
        'Live estimates leave 11 min spare after the walk',
        'both forecast times contribute',
      );
      eq(
        await page.locator(`${CHANGE(1)} .interchange-forecast`).count(),
        0,
        'echoed schedules supply no forecast margin',
      );
      seen.fail = true;
      await away(3);
      await badge.waitFor({ state: 'hidden' });
    },
    { punctuality: true },
  );

  await journeyCase(
    'live D: a cancelled service is named, a planned-only squeeze is not',
    '17:50',
    plan({ ...LIVE, re60: { realTime: true, cancelled: true } }),
    async ({ page, text }) => {
      const banner = await text('.journey-alert');
      check(/RE60/.test(banner) && /18:17/.test(banner), 'names the service', banner);
      check(/cancelled/i.test(banner), 'and that it is cancelled', banner);
      check(await page.locator('.journey-alert button').isVisible(), 'with a way out');
    },
  );
  await journeyCase(
    'live E: no banner without live evidence',
    '17:50',
    plan({ ...BROKEN, bus: {}, re60: {}, re1: {} }),
    async ({ page }) => eq(await page.locator('.journey-alert').count(), 0, 'no banner'),
  );

  await journeyCase(
    'live F: the present step moves with the clock and searches nothing',
    '17:50',
    plan(LIVE),
    async ({ page, asked, text }) => {
      await page.locator(`${CHANGE(1)} .missed-text`, { hasText: 'No' }).waitFor();
      const searches = asked.plan.length;
      const steps = [
        [0, /Leave at 17:56/, null],
        [8, /Jasperallee/, '0'],
        [5, /Get off at Hauptbahnhof Süd.*18:10/, '1'],
        [9, /RE60.*18:17.*Pl\. 5/, 'change 1'],
        [20, /Get off at Hannover Hbf, 19:02, Pl\. 9/, '3'],
        [33, /RE1.*19:20.*Pl\. 8/, 'change 2'],
        [30, /Get off at Oldenburg.*21:23, Pl\. 8/, '5'],
        [117, /21:29/, null],
      ];
      for (const [minutes, words, current] of steps) {
        if (minutes) {
          await page.clock.fastForward(minutes * 60_000);
          await page.clock.runFor(10_000);
        }
        const said = await text('.journey-now');
        check(words.test(said), `after ${minutes} more minutes`, said);
        if (current) {
          const row = page.locator('.leg-list [aria-current="step"]');
          eq(await row.count(), 1, 'one step is current');
          eq(
            await row.evaluate((r) => r.dataset.leg ?? `change ${r.dataset.change}`),
            current,
            'and it is the right one',
          );
        }
      }
      eq(asked.plan.length, searches, 'time passing costs no search');
    },
  );

  await journeyCase(
    'live G: coming back refreshes once, only when stale, and stays put',
    '18:20',
    plan(LIVE),
    async ({ page, asked, seen, text, away }) => {
      await away(1);
      eq(asked.trip.length, 0, 'fresh times are left alone');
      seen.trips = plan(BROKEN);
      let release;
      seen.hold = new Promise((resolve) => (release = resolve));
      const focus = page.locator(`${LEG(5)} .leg-select`);
      await page.locator(`${LEG(5)} .leg-stops > summary`).click();
      await focus.focus();
      await focus.evaluate((n) => n.scrollIntoView({ block: 'center' }));
      const top = (await focus.boundingBox()).y;
      const plans = asked.plan.filter(
        (request) => request.get('fromPlace') === '52.268,10.546',
      ).length;
      await away(4);
      await page.waitForFunction(() =>
        /Updating/.test(document.querySelector('.journey-age').textContent),
      );
      await away(0.2);
      eq(asked.trip.join(), 'trip-bus,trip-re60,trip-re1', 'each service once, no overlap');
      release();
      seen.hold = null;
      await page.locator('.journey-alert').waitFor();
      check(/Updated just now/.test(await text('.journey-age')), 'the age starts over');
      check(/19:22/.test(await text(LEG(3))), 'new times are shown');
      eq(
        asked.plan.filter((request) => request.get('fromPlace') === '52.268,10.546').length,
        plans,
        'retiming does not search for a new journey',
      );
      check(await focus.evaluate((n) => n === document.activeElement), 'focus stays');
      check(await page.locator(`${LEG(5)} .leg-stop-list`).isVisible(), 'open stops stay open');
      const moved = Math.abs((await focus.boundingBox()).y - top);
      check(moved < 3, 'what was being read has not moved', `${moved} px`);
      const labels = await page.evaluate(async () =>
        (await window.__map.getSource('itinerary').getData()).features
          .map((f) => f.properties.label ?? '')
          .join('|'),
      );
      check(
        /Hannover Hbf/.test(labels) && !/18 min/.test(labels),
        'the map keeps the change, without the time it no longer has',
        labels,
      );
    },
  );

  await journeyCase(
    'live H: a failed refresh keeps the times and says how old they are',
    '18:20',
    plan(LIVE),
    async ({ page, asked, seen, text, away }) => {
      seen.fail = true;
      await away(5);
      await page.waitForFunction(() =>
        /5 min ago/.test(document.querySelector('.journey-age').textContent),
      );
      const age = await text('.journey-age');
      check(/Could not update/i.test(age), 'the failure is said', age);
      check(/19:02/.test(await text(LEG(3))), 'the old times stand');
      const tried = asked.trip.length;
      await away(0.5);
      eq(asked.trip.length, tried, 'not tried again at once');
      seen.fail = false;
      seen.trips = plan({ ...LIVE, re1Times: ['19:20', ['21:23', '21:33']] });
      const duration = page.locator('[data-travel-duration="transit"]');
      const oldDuration = await duration.textContent();
      await page.locator('.journey-update').tap();
      await page.waitForFunction(() =>
        /Updated just now/.test(document.querySelector('.journey-age').textContent),
      );
      check(asked.trip.length > tried, 'but on request');
      const newDuration = await duration.textContent();
      check(newDuration !== oldDuration, 'the selector reflects the changed journey duration');
      // The narrow selector writes "3h 33m" where the result row has "3 h 33 min".
      const compact = (await text('.itin .itin-dur'))
        .replace(/(\d+) h/, '$1h')
        .replace(/h (\d+) min/, 'h $1m');
      eq(newDuration, compact, 'the selector and transit result agree');
    },
  );

  for (const [name, date] of [
    ['live I: a journey days away is not refreshed', '2026-11-15T12:00:00+01:00'],
    ['live J: a finished journey is not refreshed', '2026-11-18T22:30:00+01:00'],
  ])
    await journeyCase(
      name,
      '',
      plan(LIVE),
      async ({ page, asked, away }) => {
        await away(10);
        await page.waitForTimeout(300);
        eq(asked.trip.length, 0, 'nothing is asked');
        check(await page.locator('.journey-now').isHidden(), 'and there is no present step');
        check(await page.locator('.journey-update').isHidden(), 'nor an update to ask for');
      },
      { date },
    );

  await journeyCase(
    'live K: times are the station clock, whatever the phone is set to',
    '18:52',
    plan(LIVE),
    async ({ text }) => {
      const said = await text('.journey-now');
      check(/Get off at Hannover Hbf, 19:02/.test(said), 'the present step', said);
    },
    { timezone: 'America/New_York' },
  );

  await journeyCase(
    'live M: a platform looked up at Deutsche Bahn arrives in place and is asked for again',
    '18:05',
    plan({ ...LIVE, re60Track: null }),
    async ({ page, text, away, db }) => {
      const pill = page.locator(`${LEG(3)} .platform`).first();
      await page.waitForFunction(
        (row) => /Pl\. 5/.test(document.querySelector(`${row} .platform`)?.textContent ?? ''),
        LEG(3),
      );
      db.changes = '<timetable><s id="x-1"><dp cp="7" ct="2611181821"/></s></timetable>';
      await page.locator(`${LEG(3)} .leg-stops > summary`).click();
      await away(5);
      await pill.filter({ hasText: 'Pl. 7' }).waitFor();
      check(/Was Pl\. 5/.test(await text(LEG(3))), 'the move is said');
      check(/18:21/.test(await text(LEG(3))), "with Deutsche Bahn's time for it");
      check(await page.locator(`${LEG(3)} .leg-stop-list`).isVisible(), 'stops stay open');
    },
    { db: true },
  );

  await journeyCase(
    'live L: a saved journey under way says so and opens on its present step',
    '18:52',
    plan(LIVE),
    async ({ page, asked, text }) => {
      await page.getByRole('button', { name: 'Save journey' }).tap();
      await page.goto(`${BASE}?tab=plan`);
      await ready(page);
      check(/Under way/.test(await text('.plan-saved-item, .plan-saved')), 'tagged in the list');
      const plans = asked.plan.filter(
        (request) => request.get('fromPlace') === '52.268,10.546',
      ).length;
      await page.locator('.plan-saved-route').first().tap();
      await page.locator('.journey-now:not([hidden])').waitFor();
      check(/Get off at Hannover Hbf/.test(await text('.journey-now')), 'the present step shows');
      eq(
        asked.plan.filter((request) => request.get('fromPlace') === '52.268,10.546').length,
        plans + 1,
        'one request for the original journey',
      );
    },
  );

  /** A quarter of an hour and more behind, all evening. */
  const behind = {
    ...LIVE,
    busTimes: [
      ['18:01', '18:31'],
      ['18:10', '18:40'],
    ],
    walkEnd: '18:45',
    re60Times: [
      ['18:17', '18:47'],
      ['19:02', '19:32'],
    ],
    re1Times: [
      ['19:20', '19:50'],
      ['21:23', '21:39'],
    ],
  };
  /**
   * As the router sends it: the walk to the late bus, and the walk home, move
   * with their services, and the journey's two ends with them.
   */
  const running = (options) => {
    const body = plan(options);
    const [journey] = body.itineraries;
    const [walk] = journey.legs;
    const home = journey.legs[journey.legs.length - 1];
    walk.from.departure = journey.startTime = evening('18:26');
    walk.to.arrival = evening('18:31');
    home.to.arrival = journey.endTime = evening('21:45');
    return body;
  };
  await journeyCase(
    'live P: a delay shows on the journey before it is opened',
    '17:40',
    running(behind),
    async ({ text }) => {
      const row = await text('.itin');
      check(/17:56.*18:26 → .*21:29.*21:45/.test(row), 'planned and expected at both ends', row);
      check(/Leaves 30 min late.*Arrives 16 min late/.test(row), 'said in words', row);
    },
    { closed: true },
  );

  const lateTrain = plan(behind);
  const [train] = lateTrain.itineraries[1].legs;
  Object.assign(train, { realTime: true });
  train.from.departure = lateTrain.itineraries[1].startTime = evening('19:47');
  await journeyCase(
    'live Q: a journey that starts on its train shows both departure times',
    '17:40',
    lateTrain,
    async ({ page }) => {
      const row = (await page.locator('.itin').nth(1).innerText()).replace(/\s+/g, ' ');
      check(/19:17.*19:47.*22:40/.test(row), 'planned and expected departure', row);
      check(/Leaves 30 min late/.test(row), 'said in words', row);
    },
    { closed: true },
  );

  await journeyCase(
    'live S: an open journey on screen is updated every two minutes',
    '17:40',
    plan(LIVE),
    async ({ page, asked, seen, text }) => {
      const pass = async () => {
        await page.clock.fastForward(130_000);
        await page.clock.runFor(10_000);
      };
      seen.trips = running(behind);
      await page.locator('.itin-ticket-link').focus();
      await pass();
      await page.locator('.itin-running').waitFor();
      check(
        await page.evaluate(() => document.activeElement?.matches('.itin-ticket-link')),
        'the keyboard stays on the ticket link',
      );
      check(/17:56.*18:26 →/.test(await text('.itin')), 'the start moved, and says so');
      check(/Leaves 30 min late/.test(await text('.itin')), 'the new delay shows');
      check(/21:29.*21:45.*Arrives 16 min late/.test(await text('.itin')), 'and the new arrival');
      eq(
        asked.plan.filter((request) => request.get('fromPlace') === '52.268,10.546').length,
        1,
        'without a new search for the original journey',
      );
      const updated = asked.trip.length;
      eq(updated, 3, 'once for each service');
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      });
      await pass();
      eq(asked.trip.length, updated, 'nothing while the tab is hidden');
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
        document.querySelector('#journey-results').parentElement.hidden = true;
      });
      await pass();
      eq(asked.trip.length, updated, 'nothing while the planner is off screen');
      // A refresh that fails is asked again after a minute, not on every tick.
      seen.fail = true;
      await page.evaluate(() => {
        document.querySelector('#journey-results').parentElement.hidden = false;
      });
      await pass();
      const failed = asked.trip.length;
      check(failed > updated, 'it tries again on return');
      for (let i = 0; i < 4; i++) await page.clock.runFor(10_000);
      eq(asked.trip.length, failed, 'no retry within the minute');
      check(/Leaves 30 min late/.test(await text('.itin')), 'the old times stand');
    },
  );

  const works = {
    id: 'works',
    cause: 'Bauarbeiten',
    subcause: '',
    text: '',
    effects: [{ effect: 'delayed', modes: ['regional'] }],
    severe: false,
    begin: '',
    end: '',
    section: 'Braunschweig Hbf',
    lines: [],
    geometry: [{ type: 'Point', coordinates: [10.5385, 52.2525] }],
  };
  await journeyCase(
    'live U: updates arrive under a field in use without rebuilding the form',
    '17:40',
    plan(LIVE),
    async ({ page, asked, seen }) => {
      // The form stands beside the journey only on a wide screen.
      await page.setViewportSize({ width: 1280, height: 900 });
      if (await page.locator('.plan-edit').count()) await page.locator('.plan-edit').click();
      await page.setViewportSize({ width: 1280, height: 520 });
      const time = page.locator('[data-when="time"]');
      await time.focus();
      await time.evaluate((node) => node.scrollIntoView({ block: 'start' }));
      const top = (await time.boundingBox()).y;
      const field = await time.elementHandle();
      const untouched = () =>
        field.evaluate((node) => node.isConnected && node === document.activeElement);
      seen.trips = running(behind);
      await page.clock.fastForward(130_000);
      await page.clock.runFor(10_000);
      await page.waitForTimeout(500);
      check(asked.trip.length > 0, 'asked although a field has the keyboard');
      eq(await page.locator('.itin-running').count(), 1, 'and the answer is shown');
      check(await untouched(), 'the form is not rebuilt under it');
      const moved = Math.abs((await time.boundingBox()).y - top);
      check(moved < 3, 'nor scrolled out from under the keyboard', `${moved} px`);

      // Asked for by hand, the field taken up before the answer arrives.
      let answer;
      seen.hold = new Promise((resolve) => (answer = resolve));
      seen.trips = plan(LIVE);
      await page.locator('.journey-update').click();
      await time.focus();
      seen.hold = null;
      answer();
      await page.locator('.itin-running').waitFor({ state: 'detached' });
      check(await untouched(), 'nor by an update asked for by hand');
    },
  );

  let turnUp;
  await journeyCase(
    'live W: a disruption that turns up leaves the station suggestions open',
    '17:40',
    plan(LIVE),
    async ({ page, seen }) => {
      await page.route('**/api/v1/geocode?**', (route) =>
        route.fulfill({
          json: [{ type: 'ADDRESS', name: 'Bremen 1', lat: 53.08, lon: 8.81, country: 'DE' }],
        }),
      );
      await page.setViewportSize({ width: 1280, height: 900 });
      if (await page.locator('.plan-edit').count()) await page.locator('.plan-edit').click();
      await page.locator('.plan-field input[name="to"]').fill('Bremen');
      await page.locator('.plan-suggestion').first().waitFor();
      seen.disruptions = [works];
      turnUp();
      await page.locator('.leg-disruption').first().waitFor();
      eq(await page.locator('.plan-suggestion').count(), 1, 'the suggestions are still there');
    },
    { disruptions: true, heldUntil: new Promise((resolve) => (turnUp = resolve)) },
  );

  await journeyCase(
    'live X: a broken journey gives no duration to contradict its times',
    '18:40',
    running({ ...BROKEN, busTimes: behind.busTimes }),
    async ({ page }) => {
      eq(await page.locator('.itin').first().locator('.itin-dur').textContent(), '', 'no duration');
    },
    { closed: true },
  );

  const overnight = plan(LIVE);
  const night = overnight.itineraries[1];
  const [sleeper] = night.legs;
  sleeper.realTime = true;
  sleeper.from.scheduledDeparture = evening('23:50');
  sleeper.from.departure = night.startTime = '2026-11-19T00:10:00+01:00';
  sleeper.to.scheduledArrival = sleeper.to.arrival = night.endTime = '2026-11-19T01:40:00+01:00';
  night.duration = sleeper.duration = 90 * 60;
  await journeyCase(
    'live Y: a start delayed past midnight keeps the planned day',
    '17:40',
    overnight,
    async ({ page }) => {
      const row = (await page.locator('.itin').nth(1).innerText()).replace(/\s+/g, ' ');
      eq(await page.locator('.itin').nth(1).locator('.itin-day').count(), 0, 'no day of its own');
      check(/23:50.*00:10 → 01:40 \+1/.test(row), 'the arrival is the day after', row);
    },
    { closed: true },
  );

  await journeyCase(
    'live Z: a journey more than an hour off is updated less often',
    '15:30',
    plan(LIVE),
    async ({ asked, away }) => {
      await away(5);
      await new Promise((resolve) => setTimeout(resolve, 500));
      eq(asked.trip.length, 0, 'five minutes old is fresh enough');
      await away(6);
      await new Promise((resolve) => setTimeout(resolve, 500));
      eq(asked.trip.length, 3, 'asked after ten');
    },
  );

  // Each of these sits below where the new section appears.
  for (const [what, control] of [
    ['ticket link', '.itin-ticket-link'],
    ['route instructions', '.journey-instructions > summary'],
    ['later button', '.plan-later'],
  ]) {
    await journeyCase(
      `live V: a disruption that turns up leaves the ${what} and open sections alone`,
      '17:40',
      { ...plan(LIVE), nextPageCursor: 'later' },
      async ({ page, seen }) => {
        const route = page.locator('.journey-instructions');
        await route.locator('summary').click();
        await page.locator(control).focus();
        seen.disruptions = [works];
        seen.trips = running(behind);
        await page.clock.fastForward(130_000);
        await page.clock.runFor(10_000);
        await page.locator('.leg-disruption').first().waitFor();
        await page.locator('.itin-running').waitFor();
        check(await route.evaluate((node) => node.open), 'what was open stays open');
        eq(await page.locator('.leg-list details[open]').count(), 0, 'and nothing else opens');
        check(
          await page.evaluate((c) => document.activeElement?.matches(c), control),
          'the keyboard stays where it was',
        );
      },
      { disruptions: true },
    );
  }

  const pastFigures = running(behind);
  pastFigures.itineraries[1] = lateTrain.itineraries[1];
  await journeyCase(
    'live T: past figures are said to be past while a service is late',
    '17:40',
    pastFigures,
    async ({ page, text }) => {
      // The change keeps its length, so the estimate for it is still shown.
      await page.locator(`${CHANGE(2)} .interchange-catch.is-past`).waitFor();
      const change = await text(CHANGE(2));
      check(/\d+% historical catch estimate/.test(change), 'at the change', change);
      const panel = await text('.itin-reliability');
      check(/Today’s delay is not counted/.test(panel), 'over the panel', panel);
      const row = (await page.locator('.itin').nth(1).innerText()).replace(/\s+/g, ' ');
      check(/usually \d+% on time/.test(row), 'in the list', row);
    },
    { punctuality: true },
  );
}

async function fareComparison(browser) {
  const clock = '19:00';
  const capturedAt = evening(clock);
  const BS = {
    name: 'Braunschweig Hbf',
    stopId: 'bs',
    lat: 52.2525,
    lon: 10.5385,
    tz: 'Europe/Berlin',
  };
  const OL = {
    name: 'Oldenburg(Oldb)Hbf',
    stopId: 'ol',
    lat: 53.1435,
    lon: 8.2225,
    tz: 'Europe/Berlin',
  };
  const WOLFSBURG = {
    name: 'Wolfsburg Hbf',
    stopId: 'wolfsburg',
    lat: 52.4294,
    lon: 10.7865,
    tz: 'Europe/Berlin',
  };
  const EMDEN = {
    name: 'Emden Hbf',
    stopId: 'emden',
    lat: 53.3607,
    lon: 7.1907,
    tz: 'Europe/Berlin',
  };
  const hannover = {
    name: 'Hannover Hbf',
    stopId: 'hannover',
    lat: 52.376,
    lon: 9.732,
    tz: 'Europe/Berlin',
    scheduledArrival: evening('20:05'),
    scheduledDeparture: evening('20:10'),
  };
  const direct = plan().itineraries[1];
  direct.legs[0].intermediateStops = [hannover];
  const stoptimes = {
    bs: [
      {
        tripId: 'trip-earlier',
        tripShortName: 'RE50',
        routeShortName: 'RE50',
        mode: 'REGIONAL_RAIL',
        place: {
          ...BS,
          scheduledArrival: evening('18:47'),
          arrival: evening('18:47'),
          scheduledDeparture: evening('18:48'),
          departure: evening('18:48'),
        },
        tripFrom: {
          ...WOLFSBURG,
          scheduledDeparture: evening('18:21'),
          departure: evening('18:21'),
        },
      },
    ],
    ol: [
      {
        tripId: 'trip-onward',
        tripShortName: 'RE35',
        routeShortName: 'RE35',
        mode: 'REGIONAL_RAIL',
        place: {
          ...OL,
          scheduledArrival: evening('22:39'),
          arrival: evening('22:39'),
          scheduledDeparture: evening('23:00'),
          departure: evening('23:00'),
        },
        tripTo: {
          ...EMDEN,
          scheduledArrival: evening('23:40'),
          arrival: evening('23:40'),
        },
      },
    ],
  };
  const fares = (body) => {
    const ride = body.ride;
    const [from] = ride[0].calls[0];
    const [to] = ride.at(-1).calls.at(-1);
    const firstHalf = to === 'hannover';
    const secondHalf = from === 'hannover';
    const quotes = [
      {
        candidate: -1,
        trains: ride,
        cents: firstHalf ? 500 : secondHalf ? 700 : 1799,
        capturedAt,
        available: true,
        coverage: secondHalf ? 'full' : 'list',
        ...(secondHalf ? { product: 'Sparpreis' } : {}),
        omission: 'unknown',
      },
    ];
    for (const [index, option] of body.candidates.entries()) {
      const startsEarlier = option.fromId !== ride[0].calls[0][0];
      const rideTrain = { tripId: ride[0].tripId, calls: ride[0].calls };
      let trains;
      if (option.extra) {
        const extraCalls = option.extra.before
          ? [
              [option.fromId, option.departure],
              [option.extra.viaId, option.extra.at],
            ]
          : [
              [option.extra.viaId, option.extra.at],
              [option.toId, evening('23:40')],
            ];
        const extraTrain = { tripId: option.extra.tripId, calls: extraCalls };
        trains = option.extra.before ? [extraTrain, rideTrain] : [rideTrain, extraTrain];
      } else {
        const calls = startsEarlier
          ? [[option.fromId, option.departure], ...ride[0].calls]
          : [...ride[0].calls, [option.toId, evening('23:40')]];
        trains = [{ tripId: ride[0].tripId, calls }];
      }
      quotes.push({
        candidate: index,
        trains,
        cents: startsEarlier ? 2999 : 2499,
        capturedAt,
        available: true,
        coverage: startsEarlier ? 'list' : 'partial',
        omission: 'unknown',
      });
    }
    return { profile: body.profile, quotes };
  };

  await testCase(
    'automatic fare comparison matches longer and split tickets with honest quoted prices',
    async () => {
      let releaseSplit;
      const heldSplit = new Promise((resolve) => {
        releaseSplit = resolve;
      });
      const opened = await openJourney(
        browser,
        clock,
        { itineraries: [direct] },
        {
          stoptimes,
          closed: true,
          fares: async (body) => {
            if (body.ride[0].calls.at(-1)[0] === hannover.stopId) await heldSplit;
            return fares(body);
          },
        },
      );
      try {
        const { page, seen, text, expand } = opened;
        eq(seen.fareRequests.length, 0, 'collapsed itineraries send no fare requests');
        check(
          await page.locator('.itin .itin-fare.is-estimated').isVisible(),
          'unpriced journey shows an estimate',
        );
        await expand();
        await page
          .locator('.itin-ticket-cost')
          .filter({ hasText: /Listed from\s+17,99\s*€/ })
          .waitFor();
        check(
          /From\s+17,99\s*€/.test(await text('.itin .itin-fare')),
          'the result row replaces its estimate with the original fare',
        );
        eq(
          await page.locator('.itin .itin-fare.is-estimated').count(),
          0,
          'the looked-up price is not marked estimated',
        );
        const status = page.locator('.itin-ticket-result');
        check(
          (await text('.itin-ticket-result')).includes('Checking DB fares…'),
          'the original fare updates while split tickets are still loading',
        );
        releaseSplit();
        await status.getByText('Split at Hannover Hbf', { exact: false }).waitFor();
        const collapsed = await text('.itin-ticket-result');
        check(
          /Listed from\s+12,00\s*€/.test(collapsed),
          'the split is shown as a listed price',
          collapsed,
        );
        check(
          /One ticket from\s+17,99\s*€\./.test(collapsed),
          'the matching baseline is visible before opening the disclosure',
          collapsed,
        );
        await page.locator('.itin-ticket-details > summary').click();
        const featured = page.locator('.itin-ticket-options-list').first();
        eq(
          await featured.getByRole('link').count(),
          2,
          'the winning split booking links are first',
        );
        const longer = page.locator('.itin-ticket-group').filter({ hasText: 'Longer bookings' });
        eq(await longer.evaluate((node) => node.open), false, 'other bookings start folded');
        await longer.locator('summary').click();
        eq(await longer.locator('li').count(), 2, 'both one-sided extensions are listed');
        const panel = await text('.itin-ticket-options');
        check(
          /Listed from\s+29,99\s*€/.test(panel),
          'the extension is shown as a listed price',
          panel,
        );
        check(
          /Partial fare\s+24,99\s*€/.test(panel),
          'a partial DB price is labelled partial',
          panel,
        );
        check(!/Quoted saving/.test(panel), 'unconfirmed coverage never claims a saving', panel);
        const listNote = page.getByText(
          'Listed prices are starting prices. Check what the ticket covers on DB.',
        );
        check(!(await listNote.isVisible()), 'the list-price explanation stays folded by default');
        await page
          .locator('.itin-ticket-group > summary')
          .filter({ hasText: 'Fare notes' })
          .click();
        check(await listNote.isVisible(), 'Fare notes explains what the listed price means');

        eq(seen.fareRequests.length, 3, 'one longer comparison and two split quotes are sent');
        const request = seen.fareRequests.find(({ candidates }) => candidates.length);
        const halves = seen.fareRequests.filter(({ candidates }) => !candidates.length);
        eq(
          halves[0].ride[0].calls.at(-1)[1],
          new Date(hannover.scheduledArrival).toISOString(),
          'first ticket ends at arrival',
        );
        eq(
          halves[1].ride[0].calls[0][1],
          new Date(hannover.scheduledDeparture).toISOString(),
          'second ticket starts at departure',
        );
        const splitLinks = await featured
          .getByRole('link')
          .evaluateAll((links) => links.map((a) => a.href));
        const secondLink = new URLSearchParams(new URL(splitLinks[1]).hash.slice(1));
        eq(secondLink.get('so'), hannover.name, 'second search starts at the split station');
        eq(
          secondLink.get('hd'),
          '2026-11-18T20:10:00',
          'second search uses the scheduled departure',
        );
        eq(
          request.profile,
          'db/one-way/adult-27-64/second/no-discounts/no-extras/EUR',
          'the request carries the agreed profile',
        );
        eq(request.ride.length, 1, 'the request carries the selected train');
        eq(request.ride[0].tripId, 'trip-later', 'with the selected DB trip id');
        eq(request.candidates.length, 2, 'with both one-sided extension candidates');
        const stations = request.stations ?? {};
        for (const station of [BS, OL, WOLFSBURG, EMDEN, hannover]) {
          check(
            stations[station.stopId]?.name === station.name &&
              stations[station.stopId]?.lat === station.lat &&
              stations[station.stopId]?.lon === station.lon,
            `station metadata includes ${station.name}`,
            JSON.stringify(stations[station.stopId]),
          );
        }
        check(
          request.candidates[0].fromId === 'wolfsburg' &&
            request.candidates[0].fromLat === WOLFSBURG.lat &&
            request.candidates[0].fromLon === WOLFSBURG.lon &&
            request.candidates[1].toLat === EMDEN.lat &&
            request.candidates[1].toLon === EMDEN.lon,
          'extension endpoints carry names and coordinates',
          JSON.stringify(request.candidates),
        );
        await page.locator('.itin').first().click();
        check(
          /From\s+17,99\s*€/.test(await text('.itin .itin-fare')),
          'closing the journey keeps its looked-up price',
        );
        await page.clock.fastForward(10 * 60_000 + 1_000);
        check(
          await page.locator('.itin .itin-fare.is-estimated').isVisible(),
          'an expired quote restores the estimate',
        );
      } finally {
        releaseSplit();
        await opened.context.close();
      }
    },
  );

  await testCase(
    'automatic fare comparison recovers the baseline after a longer batch fails',
    async () => {
      const opened = await openJourney(
        browser,
        clock,
        { itineraries: [direct] },
        { stoptimes, fares: (body) => (body.candidates.length ? null : fares(body)) },
      );
      try {
        const { page, seen } = opened;
        const status = page.locator('.itin-ticket-result');
        await status.getByText('Split at Hannover Hbf', { exact: false }).waitFor();
        eq(seen.fareRequests.length, 4, 'only the exact fare is retried after the failed batch');
        const retry = seen.fareRequests.at(-1);
        eq(retry.candidates.length, 0, 'the retry excludes extension candidates');
        eq(retry.ride[0].calls[0][0], BS.stopId, 'the retry starts at the original origin');
        eq(retry.ride[0].calls.at(-1)[0], OL.stopId, 'the retry ends at the original destination');
        await page.locator('.itin-ticket-details > summary').click();
        check(
          await page.getByText('Some fares couldn’t be checked.', { exact: true }).isVisible(),
          'the failed batch is marked incomplete',
        );
        check(
          await page.getByRole('button', { name: 'Retry fare check' }).isVisible(),
          'an incomplete search can be retried',
        );
        await page
          .locator('.itin-ticket-group > summary')
          .filter({ hasText: 'Longer bookings' })
          .click();
        check(
          await page.getByRole('link', { name: /Wolfsburg Hbf.*Oldenburg/ }).isVisible(),
          'the unpriced extension still has a booking link',
        );
      } finally {
        await opened.context.close();
      }
    },
  );

  await testCase(
    'automatic fare comparison features a lower longer ticket with its warning',
    async () => {
      let retrying = false;
      let releaseRetry;
      const heldRetry = new Promise((resolve) => {
        releaseRetry = resolve;
      });
      const opened = await openJourney(
        browser,
        clock,
        { itineraries: [direct] },
        {
          stoptimes,
          fares: async (body) => {
            if (retrying) await heldRetry;
            if (body.ride[0].calls.at(-1)[0] === hannover.stopId) return null;
            const result = fares(body);
            for (const quote of result.quotes) {
              if (body.candidates[quote.candidate]?.toId === EMDEN.stopId) {
                quote.cents = 999;
                quote.coverage = 'list';
              }
            }
            return result;
          },
        },
      );
      try {
        const { page, text } = opened;
        const status = page.locator('.itin-ticket-result');
        await status.getByText('Longer ticket to Emden Hbf', { exact: false }).waitFor();
        const summary = await text('.itin-ticket-result');
        check(
          /Listed from\s+9,99\s*€/.test(summary),
          'the longer booking retains list coverage',
          summary,
        );
        const toggle = page.locator('.itin-ticket-details > summary');
        const warning = toggle.getByText('Check whether you can skip the extra section.');
        check(
          await warning.isVisible(),
          'the extension terms are visible before following the link',
        );
        await toggle.click();
        const longerLink = page
          .locator('.itin-ticket-options-list')
          .first()
          .getByRole('link', { name: /Emden Hbf/ });
        check(await longerLink.isVisible(), 'the winning longer booking link is first');
        retrying = true;
        await page.getByRole('button', { name: 'Retry fare check' }).click();
        await status.getByText('Checking DB fares…').waitFor();
        check(await longerLink.isVisible(), 'retry retains the previous search links');
        check(await warning.isVisible(), 'the warning stays visible while retry is pending');
      } finally {
        releaseRetry();
        await opened.context.close();
      }
    },
  );

  await testCase(
    'automatic fare comparison keeps the estimate when DB only prices part of the ride',
    async () => {
      const opened = await openJourney(
        browser,
        clock,
        { itineraries: [direct] },
        {
          stoptimes,
          fares: (body) => {
            const response = fares(body);
            if (body.candidates.length) response.quotes[0].coverage = 'partial';
            return response;
          },
        },
      );
      try {
        const { page } = opened;
        await page
          .locator('.itin-ticket-result')
          .getByText('Some fares couldn’t be checked.')
          .waitFor();
        check(
          await page.locator('.itin .itin-fare.is-estimated').isVisible(),
          'a partial quote cannot replace the row estimate',
        );
        check(
          /Est\./.test(await page.locator('.itin-ticket-cost').innerText()),
          'the ticket card also keeps its estimate',
        );
      } finally {
        await opened.context.close();
      }
    },
  );
}

/**
 * Deutsche Bahn's feed for the later RE60, which set off from Magdeburg at 18:20. At `late`
 * minutes it left Helmstedt, and `shown` is what is forecast for Braunschweig.
 */
const EVAS = { 'Magdeburg Hbf': 8010224, Helmstedt: 8000158, 'Braunschweig Hbf': 8000049 };
const lateRe60 =
  (late, shown = '') =>
  (raw) => {
    const url = decodeURIComponent(raw);
    const [, kind, key, hour] = /timetable\/(\w+)\/([^/]+)(?:\/\d+\/(\d+))?/.exec(url);
    if (kind === 'station') {
      const [name, eva] = Object.entries(EVAS).find(([n, e]) => n === key || `${e}` === key) ?? [];
      return `<stations>${name ? `<station name="${name}" eva="${eva}"/>` : ''}</stations>`;
    }
    const label = '<tl f="N" c="RE" o="WFB" n="95786"/>';
    const stops = {
      8000158: {
        hour: '18',
        plan: `<s id="-7-2611181820-2">${label}<ar pt="2611181844" pp="1" l="RE60" ppth="Magdeburg Hbf"/><dp pt="2611181845" pp="1" l="RE60" ppth="Braunschweig Hbf|Hannover Hbf"/></s>`,
        changes: `<s id="-7-2611181820-2"><dp ct="26111818${45 + late}"/></s>`,
      },
      8000049: {
        hour: '19',
        plan: `<s id="-7-2611181820-3">${label}<ar pt="2611181916" pp="5" l="RE60" ppth="Magdeburg Hbf|Helmstedt"/><dp pt="2611181917" pp="5" l="RE60" ppth="Hannover Hbf|Rheine"/></s>`,
        changes: shown && `<s id="-7-2611181820-3"><dp ct="26111819${shown}"/></s>`,
      },
    };
    const stop = stops[key];
    if (!stop) return '<timetable/>';
    return `<timetable>${kind === 'fchg' ? stop.changes : hour === stop.hour ? stop.plan : ''}</timetable>`;
  };

async function delayEstimates(browser) {
  const estimateCase = (name, clock, iris, fn) =>
    testCase(name, async () => {
      const options = { db: true, iris, closed: true };
      const opened = await openJourney(browser, clock, plan(), options);
      try {
        await fn(opened);
      } finally {
        await opened.context.close();
      }
    });
  const model = (asked) => asked.files.filter((url) => url.includes('late-model')).length;
  const row = '.itin >> nth=1';

  await estimateCase(
    'delay estimate: a train shown on time says how late we expect it, beside the time',
    '18:58',
    lateRe60(9, '17'),
    async ({ page, text, asked }) => {
      const said = page.locator(row).locator('.leg-estimate');
      await said.waitFor();
      const list = await said.innerText();
      check(/^Our estimate: leaves about \d+ min late$/.test(list), 'in the list', list);
      eq(
        await page.locator('.leg-estimate').count(),
        1,
        'the bus and the train far ahead have none',
      );
      check(/19:17/.test(await text('.itin >> nth=1')), "the row keeps DB's time");
      eq(model(asked), 1, 'the model is fetched once');

      await page.locator(row).click();
      const stop = await text(`${LEG(0)} .leg-stop`);
      check(/On time/.test(stop), 'the stop says what DB says', stop);
      check(/Our estimate: about \d+ min late/.test(stop), 'and what we expect', stop);
      check(/^19:17/.test(await text(`${LEG(0)} .leg-time`)), "the time is DB's");
      const about = page.locator('.journey-instructions', { hasText: 'About our delay estimate' });
      await about.locator('summary').click();
      const notes = await about.innerText();
      check(/go by those/.test(notes), 'DB has the last word', notes);
      eq(
        await about.locator('a').getAttribute('href'),
        'https://huggingface.co/datasets/piebro/deutsche-bahn-data',
        'the source is linked',
      );
      check(/CC BY 4\.0/.test(notes), 'with its licence', notes);
      const wide = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      eq(wide, 0, 'nothing is wider than the phone');

      // Four minutes before, Deutsche Bahn knows better.
      await page.clock.fastForward(16 * 60_000);
      await page.clock.runFor(10_000);
      await page.locator('.leg-estimate').first().waitFor({ state: 'detached' });
    },
  );

  await estimateCase(
    'delay estimate: a train we are nearly sure of is likely late',
    '19:00',
    lateRe60(14),
    async ({ page, text }) => {
      await page.locator(row).locator('.leg-estimate.is-likely').waitFor();
      const said = await text('.leg-estimate');
      check(
        /^Likely late\. Our estimate: leaves about \d+ min late$/.test(said),
        'so it says',
        said,
      );
    },
  );

  await estimateCase(
    'delay estimate: more than an hour ahead there is none, and nothing is fetched for it',
    '17:40',
    lateRe60(9, '17'),
    async ({ page, asked }) => {
      await page.locator(row).click();
      const note = page.locator('.itin-evidence', { hasText: 'from an hour ahead' });
      await note.waitFor();
      eq(await page.locator('.leg-estimate').count(), 0, 'no estimate');
      eq(model(asked), 0, 'the model is not fetched');
    },
  );
}

async function run(page) {
  let navigatorLanguage = '';

  await testCase('map search opens the planner and offers coach as a mode', async () => {
    await page.goto(BASE, { waitUntil: 'load' });
    await ready(page);
    check(await page.locator('#sidebar').isHidden(), 'Explore opens full-screen without sidebar');
    const modes = await page.$$eval('.toggle .label', (n) => n.map((x) => x.textContent));
    check(modes.includes('Long-distance coach'), 'coach has a legend row', JSON.stringify(modes));

    const search = page.locator('.map-search input.search');
    await search.fill('Hannover Hbf');
    await search.press('Enter');
    await page.waitForSelector('.plan-form', { timeout: 10000 });
    check(
      await page.locator('.map-search').isHidden(),
      'Plan hides the floating search bar while From/To are visible',
    );
    const chips = await page.$$eval('.plan-form .chip', (n) => n.map((x) => x.textContent));
    check(chips.includes('Coach'), 'coach can be routed on', JSON.stringify(chips));

    await page.click('.plan-back');
    check(await page.locator('.map-search').isVisible(), 'Back restores search and Explore');
  });

  await testCase('typing a place name offers places to start from', async () => {
    await page.goto(`${BASE}?tab=plan`, { waitUntil: 'load' });
    await ready(page);
    navigatorLanguage = await page.evaluate(() => navigator.language);
    await page.fill('.plan-places > .plan-field:nth-of-type(1) input', 'Hannover Hauptbahnhof');
    await page.waitForSelector('.plan-suggestions.open .plan-suggestion', { timeout: 25000 });
    const names = await page.$$eval('.plan-suggestion-name', (n) => n.map((x) => x.textContent));
    check(names.length > 0, 'the geocoder returned something', JSON.stringify(names.slice(0, 3)));
    // A stop is what the router can plan from exactly, and at a Hauptbahnhof
    // the geocoder must be offering one rather than only the surrounding POIs.
    const stops = await page.$$('.plan-suggestion.is-stop');
    check(stops.length > 0, 'at least one suggestion is a stop');
  });

  await testCase('Enter takes the first suggestion', async () => {
    // A rider who types a station name and hits return means the top hit, so
    // the key must commit it rather than do nothing.
    const from = '.plan-places > .plan-field:nth-of-type(1) input';
    const first = await page.$eval('.plan-suggestion-name', (x) => x.textContent);
    await page.press(from, 'Enter');
    await page
      .waitForSelector('.plan-suggestions.open', { state: 'detached', timeout: 5000 })
      .catch(() => {});
    eq(await page.inputValue(from), first, 'the field holds the first suggestion');
    check(
      await page.$eval(from, (input) => document.activeElement === input),
      'Enter keeps the origin field focused',
    );
    await page.keyboard.type('x');
    eq(await page.inputValue(from), `${first}x`, 'typing continues without clicking the field');
    await page.keyboard.press('Backspace');
  });

  await testCase("a departure has a day and a clock, in the browser's locale", async () => {
    await page.click('.plan-preset[data-when="preset-time"]');
    await page.waitForSelector('.plan-at', { timeout: 5000 });

    // Regression: a single `datetime-local` fitted the date and pushed the time
    // out of the sidebar, so the hour could be read but never set.
    const fields = await page.$$eval('.plan-at input', (n) =>
      n.map((x) => ({
        type: x.type,
        lang: x.lang,
        width: Math.round(x.getBoundingClientRect().width),
      })),
    );
    eq(
      fields.map((f) => f.type).join('+'),
      'date+time',
      'the day and the clock are separate fields',
    );
    check(
      fields.every((f) => f.width > 60),
      'both are wide enough to use',
      JSON.stringify(fields),
    );
    check(
      fields.every((f) => f.lang === navigatorLanguage),
      'both format for the rider, not the page',
      JSON.stringify(fields),
    );

    await page.fill('.plan-date', '2026-08-25');
    await page.fill('.plan-time', '07:12');
    const at = await page.evaluate(() => new URL(location.href).searchParams.get('at'));
    const clock = await page.evaluate((iso) => {
      const d = new Date(iso);
      return `${d.getHours()}:${d.getMinutes()}`;
    }, at);
    eq(clock, '7:12', 'the chosen clock time is what gets planned with');
  });

  await testCase('a link with both ends plans and draws the journey', async () => {
    await page.goto(`${BASE}?tab=plan&from=${RURAL}&to=${HANNOVER}&bike=45`, { waitUntil: 'load' });
    await ready(page);
    await page.waitForSelector('.itin', { timeout: 40000 });

    const n = await page.$$eval('.itin', (x) => x.length);
    check(n > 0, 'itineraries came back', `${n}`);

    await page.click('.plan-edit');
    await page.click('.plan-bike-disclosure > summary');
    const readout = await page.$eval('.plan-readout', (x) => x.textContent);
    eq(readout, '45 min', 'the bike slider restored from the link');

    // The point of the whole feature: an origin off the network is reached by
    // bike, and the itinerary says how long that is.
    const bike = await page.$('.itin-street.is-bike');
    check(!!bike, 'a bike leg is in the mode strip');
    const notes = await page.$$eval('.itin-transfers', (x) => x.map((y) => y.textContent));
    check(
      notes.some((t) => /riding/.test(t)),
      'riding time is stated',
      JSON.stringify(notes),
    );

    const drawn = await page.evaluate(() => {
      const m = window.__map;
      return {
        transit: m.queryRenderedFeatures({ layers: ['itinerary-transit'] }).length,
        ends: m.queryRenderedFeatures({ layers: ['itinerary-origin-ring', 'itinerary-dest'] })
          .length,
        dimmed: m.getPaintProperty('route-regional', 'line-opacity'),
      };
    });
    check(drawn.transit > 0, 'transit legs are drawn on the map', JSON.stringify(drawn));
    eq(drawn.ends, 2, 'both ends of the journey are marked');
    check(
      typeof drawn.dimmed === 'number' && drawn.dimmed < 1,
      'the network dims behind the journey',
      String(drawn.dimmed),
    );
  });

  await testCase('a leg says what it cannot promise about bikes', async () => {
    if (!(await page.locator('.leg-list').count())) await page.locator('.itin').first().click();
    await page.waitForSelector('.leg-list .leg', { timeout: 10000 });
    const boarding = await page.$$eval('.leg-boarding', (n) =>
      n.map((x) => x.textContent).join(' | '),
    );
    // `bikesAllowed: false` and "the feed did not say" are indistinguishable in
    // the API, so the UI must never render the first as a refusal, and a
    // conflicting IRIS restriction is shown as unknown. See src/boarding.ts.
    check(
      /not published|Bikes Carried|Sources disagree|Bikes Not carried/i.test(boarding),
      'bike carriage is stated honestly',
      boarding.slice(0, 300),
    );
    check(
      !/Booking required/.test(await page.locator('.leg-list').innerText()),
      'reservation is not overstated as a booking demand',
    );
  });

  await testCase('the plan survives being shared', async () => {
    const url = page.url();
    const q = new URL(url).searchParams;
    eq(q.get('tab'), null, 'tab is omitted when trip endpoints are in the URL');
    check(!!q.get('from') && !!q.get('to'), 'both ends are in the URL', url);
    check(q.get('journey') !== null, 'the drawn itinerary is in the URL', url);
  });

  await testCase('a fresh visit defaults to no bike behind a collapsed disclosure', async () => {
    await page.goto(BASE + '?tab=plan', { waitUntil: 'load' });
    await ready(page);
    const open = await page.$eval('.plan-bike-disclosure', (d) => d.open);
    eq(open, false, 'the bike controls start collapsed');
    const summary = await page.$eval('.plan-bike-disclosure > summary', (s) => s.textContent);
    check(
      /walk only/i.test(summary ?? ''),
      'the summary says transit access is on foot',
      summary ?? '',
    );
    await page.click('.plan-bike-disclosure > summary');
    const readout = await page.$eval('.plan-readout', (x) => x.textContent);
    eq(readout, 'Walk to or from transit', 'the bike slider defaults to walking to transit');
  });
}

// ---------------------------------------------------------------------------

// PLAYWRIGHT_CHROMIUM lets a preinstalled browser stand in for the one the
// installed Playwright build would otherwise download. Chromium does not read
// HTTPS_PROXY, so a network that only goes out through a proxy has to be told
// about it here - and told to leave a local dev server alone.
const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy;
const browser = await chromium.launch({
  headless: !HEADED,
  ...(process.env.PLAYWRIGHT_CHROMIUM ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM } : {}),
  ...(proxy ? { proxy: { server: proxy, bypass: '127.0.0.1,localhost' } } : {}),
});
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });

if (RELAY) {
  await context.route('**://api.transitous.org/**', async (route) => {
    const res = await fetch(route.request().url(), {
      headers: {
        // Transitous asks for a descriptive User-Agent and refuses the default
        // Node one outright, which a browser never sends anyway.
        'user-agent': 'EverylineMaps-e2e/0.1 (+https://github.com/jnslmk/OpenRailTransitmap)',
      },
    });
    await route.fulfill({
      status: res.status,
      headers: { 'content-type': res.headers.get('content-type') ?? 'application/json' },
      body: Buffer.from(await res.arrayBuffer()),
    });
  });
}

const page = await context.newPage();
page.on('pageerror', (err) => console.error('[page error]', err.message));

console.log(`planner e2e against ${BASE}${RELAY ? ' (API relayed through Node)' : ''}\n`);
if (!JOURNEY_ONLY) await autocomplete(page);
if (!JOURNEY_ONLY) await savedStartingPoint(browser);
if (!AUTOCOMPLETE_ONLY) await journeyLegibility(page);
if (!AUTOCOMPLETE_ONLY) await phone(browser);
if (!AUTOCOMPLETE_ONLY) await liveJourney(browser);
if (!AUTOCOMPLETE_ONLY) await fareComparison(browser);
if (!AUTOCOMPLETE_ONLY) await delayEstimates(browser);
if (!AUTOCOMPLETE_ONLY && !JOURNEY_ONLY) await run(page);
if (!AUTOCOMPLETE_ONLY && !JOURNEY_ONLY) await stationBoard(page);
await browser.close();

let failed = 0;
for (const c of results) {
  console.log(`${c.failed ? 'FAIL' : 'ok  '}  ${c.name}`);
  for (const chk of c.checks) {
    if (!chk.ok) console.log(`        ✗ ${chk.what}${chk.detail ? ` — ${chk.detail}` : ''}`);
  }
  if (c.failed) failed++;
}
console.log(`\n${results.length - failed}/${results.length} cases passed`);
process.exit(failed ? 1 : 0);
