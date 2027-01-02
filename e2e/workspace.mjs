/**
 * End-to-end check of the browse + inspector workspace, driven against a real
 * deployment.
 *
 *   node e2e/workspace.mjs                                 # the published site
 *   node e2e/workspace.mjs --url http://127.0.0.1:5191/    # a local preview
 *   node e2e/workspace.mjs --headed                        # watch it run
 *
 * The cases pin down the things this layout exists to get right and that are
 * easy to lose without noticing: phones and compact desktops show one content
 * slot; Back restores the query, filters, disclosure, scroll and visible focus;
 * compact cards leave an interactive map and survive collapse and resizing;
 * the rail's edge and the sheet's handle drag to resize and collapse;
 * the phone fold survives shared links; and filter summaries name restrictions.
 */

import { chromium } from 'playwright';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const BASE = flag('url', 'https://jnslmk.github.io/OpenRailTransitmap/').replace(/\/?$/, '/');
const HEADED = args.includes('--headed');

/** Berlin at city zoom: every mode, every operator, closures in view. */
const BERLIN = '#11.50/52.5170/13.4050';
/** A phone and the desktop the same state has to read sensibly on. */
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 900 };
const COMPACT = { width: 951, height: 900 };

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const results = [];
let currentCase = null;

function check(ok, what, detail = '') {
  currentCase.checks.push({ ok, what, detail });
  if (!ok) currentCase.failed = true;
}

function skip(reason) {
  currentCase.skipped = reason;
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

// ---------------------------------------------------------------------------
// Page helpers
// ---------------------------------------------------------------------------

const idleCount = (page) => page.evaluate(() => window.__idle ?? 0);

/** Wait until the map has finished loading tiles and has settled once more. */
async function settle(page, since = -1) {
  await page.waitForFunction(
    (n) => {
      const m = window.__map;
      return !!m && m.loaded() && !m.isMoving() && window.__idle > n;
    },
    since,
    { timeout: 30000 },
  );
  await page.waitForTimeout(150);
}

async function goto(page, hash, query = '', viewport = DESKTOP) {
  if (page.viewportSize()?.width !== viewport.width) await page.setViewportSize(viewport);
  // Cleared first, because a URL differing only in its hash is a same-document
  // navigation: nothing reloads and the case runs against the last one's state.
  await page.goto('about:blank');
  await page.goto(`${BASE}${query}${hash}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('body.ready', { timeout: 30000 });
  await settle(page, 0);
}

/** Drag the rail's edge to `x`, the only way to resize or collapse it. */
async function dragRail(page, x) {
  const grip = await page.locator('.rail-resizer').boundingBox();
  // The handle keeps its grab offset. Its value is the rail width, even
  // when the map extends underneath the floating card.
  const edge = Number(await page.locator('.rail-resizer').getAttribute('aria-valuenow'));
  const from = grip.x + grip.width / 2;
  await page.mouse.move(from, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(x + from - edge, grip.y + grip.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(250);
}

const railWidth = (page) =>
  page.evaluate(() => Math.round(document.querySelector('#sidebar').getBoundingClientRect().width));

/** An element the app is actually painting, not merely holding. */
const shown = (page, sel) =>
  page.evaluate((s) => {
    const n = document.querySelector(s);
    return !!n && n.getClientRects().length > 0 && getComputedStyle(n).visibility !== 'hidden';
  }, sel);

/** What the chrome is doing this instant: body classes, controls and slots. */
const chrome = (page) =>
  page.evaluate(() => {
    const paint = (sel) => {
      const n = document.querySelector(sel);
      return !!n && n.getClientRects().length > 0;
    };
    return {
      peek: document.body.classList.contains('sheet-collapsed'),
      expanded: document.body.classList.contains('sheet-expanded'),
      hidden: document.body.classList.contains('chrome-hidden'),
      controls: paint('.sheet-controls'),
      sidebar: paint('#sidebar'),
      detail: paint('#detail'),
      urlFold: new URLSearchParams(location.search).get('ui'),
    };
  });

const uiParam = (page) => page.evaluate(() => new URLSearchParams(location.search).get('ui'));

async function planToBerlin(page) {
  const search = page.locator('.map-search input.search');
  await search.fill('Berlin Hbf');
  await search.press('Enter');
  await page.locator('#panel-plan').waitFor({ timeout: 15000 });
}

/**
 * The text of the collapsed filter summary - the one line a reader has without
 * opening anything, and where the active restrictions have to be stated.
 */
const filterSummary = (page) =>
  page.evaluate(() => {
    const n = document.querySelector('details.filter-disclosure .filter-summary');
    return n ? n.textContent.replace(/\s+/g, ' ').trim() : null;
  });

const filterOpen = (page) =>
  page.evaluate(() => !!document.querySelector('details.filter-disclosure')?.open);

/** Open the native filter disclosure the way a reader does. */
async function openFilters(page) {
  if (!(await filterOpen(page))) await page.click('details.filter-disclosure > summary');
  await page.waitForTimeout(50);
}

/** Mode rows as label/checked, or null when the panel is missing. */
const modeRows = (page) =>
  page.evaluate(() => {
    const panel = [...document.querySelectorAll('.filter-content .panel')].find(
      (p) => p.querySelector('h2')?.textContent === 'Modes',
    );
    if (!panel) return null;
    return [...panel.querySelectorAll('label.toggle')].map((r) => ({
      label: r.querySelector('.label')?.textContent ?? '',
      checked: r.querySelector('input').checked,
    }));
  });

/** The mode checkboxes alone, in panel order. */
const modeState = (page) =>
  page.evaluate(() => {
    const panel = [...document.querySelectorAll('.filter-content .panel')].find(
      (p) => p.querySelector('h2')?.textContent === 'Modes',
    );
    return panel ? [...panel.querySelectorAll('label.toggle input')].map((b) => b.checked) : [];
  });

/**
 * Click a feature the app is drawing, by projecting one of its coordinates
 * back to the screen. Picks points comfortably inside the map so the click
 * lands on the map and not on the chrome around it, and prefers point layers
 * whose geometry is where the mark is.
 *
 * A station mark is a symbol, so its anchor can sit a little off the painted
 * mark; several candidates are tried until one actually opens a station. The
 * other kinds take the first point, as they always have.
 */
async function clickMapFeature(page, kind) {
  const points = await page.evaluate((which) => {
    const m = window.__map;
    const rect = m.getContainer().getBoundingClientRect();
    const mode = Object.keys({
      longdistance: 1,
      regional: 1,
      suburban: 1,
      subway: 1,
      tram: 1,
      coach: 1,
    });
    const layers =
      which === 'route'
        ? mode.flatMap((x) => [`route-${x}`, `route-${x}-x`])
        : which === 'closure'
          ? (m.getStyle().layers ?? [])
              .map((l) => l.id)
              .filter((id) => /^closures-.*-(hazard|point)$/.test(id))
          : (m.getStyle().layers ?? [])
              .map((l) => l.id)
              .filter((id) => id.startsWith('stop-') || id === 'station-positions');
    const live = layers.filter(
      (id) => m.getLayer(id) && m.getLayoutProperty(id, 'visibility') !== 'none',
    );

    const coord = (g) => {
      if (!g) return null;
      if (g.type === 'Point') return g.coordinates;
      if (g.type === 'LineString') return g.coordinates[0];
      if (g.type === 'MultiLineString') return g.coordinates[0][0];
      return null;
    };
    const margin = 44;
    const inside = (p) =>
      p.x > margin && p.y > margin && p.x < rect.width - margin && p.y < rect.height - margin;

    const feats = m.queryRenderedFeatures({ layers: live });
    // Circles paint where the geometry is; symbols and lines are hit near it.
    const ranked = [
      ...feats.filter((f) => m.getLayer(f.layer.id)?.type === 'circle'),
      ...feats.filter((f) => m.getLayer(f.layer.id)?.type !== 'circle'),
    ];
    const out = [];
    const want = which === 'station' ? 8 : 1;
    for (const f of ranked) {
      const c = coord(f.geometry);
      if (!c) continue;
      const p = m.project(c);
      if (!inside(p)) continue;
      out.push({ x: rect.left + p.x, y: rect.top + p.y });
      if (out.length >= want) break;
    }
    return out;
  }, kind);

  for (const point of points) {
    await page.mouse.click(point.x, point.y);
    await page.waitForTimeout(220);
    if (kind !== 'station') return true;
    const opened = await page.evaluate(
      () => document.querySelectorAll('#detail .pop-actions .pop-action').length > 0,
    );
    if (opened) return true;
  }
  return false;
}

/** A station name that is actually in the loaded tiles, for a real search. */
const aStationName = (page) =>
  page.evaluate(() => {
    const f = window.__map
      .querySourceFeatures('rail', { sourceLayer: 'stations' })
      .find((x) => (x.properties?.name ?? '').length >= 4 && x.properties?.lineCount);
    return f ? String(f.properties.name) : null;
  });

/**
 * Search for a station the tiles actually carry and open it from the result
 * list. Returns the name the app showed on the row, or null when the view
 * holds no station to search for.
 */
async function openStationFromSearch(page) {
  const name = await aStationName(page);
  if (!name) return null;
  await page.locator('.map-search .search').first().fill(name);
  // Search is debounced and keeps the preceding result list until it renders.
  // Bind both the wait and click to this query's station, never a live first row.
  const result = page
    .locator('#search-results .line-row[data-stop]')
    .filter({ has: page.getByText(name, { exact: true }) });
  await result.waitFor({ timeout: 15000 });
  await result.click();
  await page.waitForFunction(
    (expected) => document.querySelector('#detail .detail-title')?.textContent?.trim() === expected,
    name,
  );
  return name;
}

/** The active inspector floats over an unchanged canvas, clear of search. */
async function inspectorGeometry(page) {
  const panel = await page.locator('#detail').boundingBox();
  const map = await page.locator('#map').boundingBox();
  const search = await page.locator('.map-search').boundingBox();
  const { width, height } = page.viewportSize();
  eq(map.width, width, 'the map still fills the viewport');
  const layers = await page.locator('details.filter-disclosure').boundingBox();
  const locate = await page.locator('.maplibregl-ctrl-geolocate').boundingBox();
  const credits = await page.locator('.map-credits').boundingBox();
  eq(layers.x, panel.y, 'Map layers stays at the left map inset');
  eq(height - layers.y - layers.height, panel.y, 'Map layers uses the same bottom inset');
  eq(width - locate.x - locate.width, panel.y, 'location stays at the right map inset');
  eq(height - locate.y - locate.height, panel.y, 'location uses the same bottom inset');
  check(credits.x + credits.width <= locate.x, 'credits stay left of location');
  check(
    panel.y > 0 &&
      panel.y + panel.height < height &&
      (width < 1200
        ? panel.x > 0 && panel.x + panel.width < search.x
        : panel.x > search.x + search.width && panel.x + panel.width < width),
    'the inspector is inset on the expected side, clear of search',
    JSON.stringify({ panel, search }),
  );
}

// ---------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------

async function run(page) {
  await testCase(
    'map credits stay accessible with the sidebar closed on desktop and phone',
    async () => {
      for (const viewport of [DESKTOP, PHONE]) {
        await goto(page, BERLIN, '', viewport);
        const osm = '.map-credits > span a[href="https://www.openstreetmap.org/copyright"]';
        const source = '.map-credits-sources a[href="https://maplibre.org/"]';
        check(await shown(page, osm), 'OSM attribution is visible without opening credits');
        check(!(await shown(page, source)), 'secondary credits are initially folded away');
        await page.focus('.map-credits summary');
        await page.keyboard.press('Enter');
        check(await shown(page, source), 'keyboard activation reveals linked source credits');
        await goto(page, BERLIN, '?ui=map', viewport);
        await page.focus('.map-credits summary');
        await page.keyboard.press('Enter');
        check(await shown(page, source), 'open credits survive map-only viewing');
        check(!(await shown(page, '#sidebar')), 'the sidebar is closed');
        const withinMap = await page.evaluate(() => {
          const map = document.querySelector('#map').getBoundingClientRect();
          const strip = document.querySelector('.map-credits').getBoundingClientRect();
          const credits = document.querySelector('.map-credits-sources').getBoundingClientRect();
          return (
            strip.left >= map.left &&
            strip.right <= map.right &&
            Math.abs(strip.bottom - map.bottom) < 1 &&
            credits.top >= map.top &&
            credits.bottom <= map.bottom
          );
        });
        check(withinMap, 'the strip stays at the map edge and expanded credits fit on the map');
        await page.focus('.map-credits summary');
        await page.keyboard.press('Space');
        check(!(await shown(page, source)), 'keyboard activation folds credits away again');
        check(await shown(page, osm), 'OSM attribution remains visible after closing credits');
      }
    },
  );

  await testCase('a selected connection hides other stops and Back restores them', async () => {
    await goto(page, '#12.70/52.2760/10.5320', '?tab=explore', PHONE);
    const stops = () =>
      page.evaluate(() => {
        const m = window.__map;
        const layers = m
          .getStyle()
          .layers.filter((l) => l.id.startsWith('stop-') || l.id === 'station-positions')
          .map((l) => l.id);
        return m.queryRenderedFeatures({ layers }).map((f) => ({
          key: JSON.stringify([f.geometry.coordinates, f.properties.lines, f.properties.bearing]),
          lines: f.properties.lines.split(','),
        }));
      });
    const keys = (features) => [...new Set(features.map((f) => f.key))].sort();
    const line = 'regional|vrb|rb47';
    const before = await stops();
    const connected = before.filter((f) => f.lines.includes(line));
    check(connected.length > 0, 'RB47 has stops in this view');
    check(
      before.some((f) => !f.lines.includes(line)),
      'other connections have stops here too',
    );

    await page.fill('.map-search input[type="search"]', 'RB47');
    await page.locator('#search-results .line-row').filter({ hasText: 'Braunschweig' }).click();
    await settle(page);
    const selected = await stops();
    eq(
      selected.filter((f) => !f.lines.includes(line)).length,
      0,
      'no stop belonging only to another connection is rendered',
    );
    eq(JSON.stringify(keys(selected)), JSON.stringify(keys(connected)), 'connected stops remain');

    await page.click('#detail .inspector-back');
    await settle(page);
    eq(
      JSON.stringify(keys(await stops())),
      JSON.stringify(keys(before)),
      'Back restores all stops',
    );

    await goto(page, '#12.70/52.2760/10.5320', `?ui=peek&line=${encodeURIComponent(line)}`, PHONE);
    const linked = await stops();
    check(
      linked.some((f) => f.lines.includes(line)),
      'a shared selection keeps connected stops',
    );
    eq(
      linked.filter((f) => !f.lines.includes(line)).length,
      0,
      'a shared selection also hides unrelated stops',
    );
  });

  await testCase(
    'restored and changed filters discard selections they no longer draw',
    async () => {
      const hash = '#12.70/52.2760/10.5320';
      await goto(page, hash);
      const line = await page.evaluate(async () => {
        const registry = await fetch(new URL('lines.json', location.href)).then((response) =>
          response.json(),
        );
        return registry.lines.find((candidate) => candidate.id === 'regional|vrb|rb47');
      });
      check(!!line, 'the regression line exists in the loaded registry');
      if (!line) return;

      const selectedQuery = new URLSearchParams({ line: line.id });
      await goto(page, hash, `?${selectedQuery}`);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('body.ready', { timeout: 30000 });
      await settle(page, 0);
      eq(
        await page.evaluate(() => new URLSearchParams(location.search).get('line')),
        line.id,
        'a valid shared selection survives an actual reload',
      );

      const assertNormalized = async (reason) => {
        const view = await page.evaluate(() => {
          const map = window.__map;
          const routeLayers = map
            .getStyle()
            .layers.filter(({ id }) =>
              /^route-(longdistance|regional|suburban|subway|tram|coach)$/.test(id),
            );
          const stationLayers = map
            .getStyle()
            .layers.filter(({ id }) => id.startsWith('stop-') || id === 'station-positions');
          const stationLayerIds = stationLayers.map(({ id }) => id);
          return {
            line: new URLSearchParams(location.search).get('line'),
            undimmed: routeLayers.every(({ id }) => map.getPaintProperty(id, 'line-opacity') === 1),
            stationFilters: stationLayerIds.map((id) => map.getFilter(id)),
            visibleStations: map.queryRenderedFeatures({ layers: stationLayerIds }).length,
          };
        });
        eq(view.line, null, `${reason} leaves no stale selection in the URL`);
        check(view.undimmed, `${reason} leaves the network undimmed`);
        check(
          !JSON.stringify(view.stationFilters).includes(line.id),
          `${reason} leaves stations unconstrained by the stale selection`,
        );
        check(view.visibleStations > 0, `${reason} does not hide every station`);
      };

      const modes = ['longdistance', 'regional', 'suburban', 'subway', 'tram', 'coach'].filter(
        (mode) => mode !== line.mode,
      );
      await goto(
        page,
        hash,
        `?${new URLSearchParams({ tab: 'explore', modes: modes.join(','), line: line.id })}`,
      );
      await assertNormalized('a disabled selected mode');

      await page.fill('.map-search input[type="search"]', 'RB 47');
      const match = page.locator(`.results [data-line="${line.id}"]`);
      await match.locator('.enable-line').waitFor();
      await match.press('Enter');
      await page.waitForSelector('#detail.open .close:focus');
      eq(await match.getAttribute('aria-current'), 'true', 'keyboard selection marks its result');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('body.ready');
      await settle(page, 0);
      eq(
        new URL(page.url()).searchParams.get('line'),
        line.id,
        'enabling from search survives reload',
      );

      await goto(page, hash, `?${new URLSearchParams({ opoff: line.operator, line: line.id })}`);
      await assertNormalized('an excluded selected operator');

      await goto(page, hash, `?${new URLSearchParams({ line: 'unknown|line' })}`);
      await assertNormalized('an unknown selected line');

      await goto(page, hash, `?${new URLSearchParams({ tab: 'explore', line: line.id })}`);
      await openFilters(page);
      const modeIndex = ['longdistance', 'regional', 'suburban', 'subway', 'tram', 'coach'].indexOf(
        line.mode,
      );
      await page
        .locator('.filter-content .panel')
        .filter({ has: page.locator('h2', { hasText: 'Modes' }) })
        .locator('label.toggle input')
        .nth(modeIndex)
        .click();
      await settle(page);
      await assertNormalized('switching the selected mode off');
    },
  );

  for (const viewport of [PHONE, DESKTOP]) {
    await testCase(`Map legend works during planning at ${viewport.width}px`, async () => {
      await goto(page, BERLIN, '?tab=plan', viewport);
      check(!(await shown(page, '.map-search')), 'Plan hides the floating search bar');
      const from = page.locator('.plan-places .plan-field input').first();
      await from.fill('Hannover Hbf');
      await openFilters(page);
      await page.click('.legend-operators > summary');
      check(await shown(page, '.legend-operators .master'), 'operator controls are available');
      await page.keyboard.press('Escape');
      check(!(await filterOpen(page)), 'Escape closes the legend');
      eq(await from.inputValue(), 'Hannover Hbf', 'the planner draft survives');
      await page.click('.plan-back');
      check(!(await shown(page, '#sidebar')), 'Back closes the planner sidebar');
      check(await shown(page, '.map-search'), 'Back restores the floating search bar');
      await planToBerlin(page);
      check(!(await shown(page, '.map-search')), 'Plan hides the floating search bar again');
      eq(await from.inputValue(), 'Hannover Hbf', 'Plan restores the draft');
    });
  }

  // --- the active-filter summary -------------------------------------------

  await testCase('the filter summary names the modes held back and resets', async () => {
    await goto(page, BERLIN, '?tab=explore');
    const clean = await filterSummary(page);
    check(!!clean, 'the collapsed disclosure carries a summary', String(clean));

    await goto(page, BERLIN, '?tab=explore&modes=tram');
    const restricted = await filterSummary(page);
    check(
      restricted !== clean,
      'restricting the modes changes the summary',
      `${clean} -> ${restricted}`,
    );
    const rows = (await modeRows(page)) ?? [];
    const off = rows.filter((r) => !r.checked).map((r) => r.label);
    check(off.length > 0, 'the link holds modes back', off.join(','));
    check(
      off.every((l) => restricted.includes(l)),
      'and the summary names every one of them',
      `${off.join(', ')} vs ${restricted}`,
    );

    // The way out is the same checkboxes, so reset through them.
    await openFilters(page);
    const n = await idleCount(page);
    await page.evaluate(() => {
      const panel = [...document.querySelectorAll('.filter-content .panel')].find(
        (p) => p.querySelector('h2')?.textContent === 'Modes',
      );
      for (const box of panel.querySelectorAll('label.toggle input')) if (!box.checked) box.click();
    });
    await settle(page, n);
    eq(await filterSummary(page), clean, 'and switching them back restores the default summary');
  });

  await testCase('the filter summary counts the operators held back and resets', async () => {
    await goto(page, BERLIN, '?tab=explore');
    const clean = await filterSummary(page);
    await openFilters(page);
    const rows = await page.evaluate(
      () => document.querySelectorAll('.filter-content .operator-list label.toggle').length,
    );
    if (!rows) {
      check(true, 'no operators in view to restrict', '');
      return;
    }

    const n = await idleCount(page);
    await page.evaluate(() =>
      document.querySelector('.filter-content .operator-list label.toggle input').click(),
    );
    await settle(page, n);
    const one = await filterSummary(page);
    check(one !== clean, 'switching one operator off changes the summary', `${clean} -> ${one}`);
    check(/\b1\b/.test(one), 'and it counts the one that is off', one);

    // The master switch is the declared way out of any mixture.
    const n2 = await idleCount(page);
    await page.evaluate(() => document.querySelector('.toggle.master input').click());
    await settle(page, n2);
    eq(await filterSummary(page), clean, 'and the master switch clears it again');
  });

  await testCase('the filter summary reflects the construction overlay', async () => {
    await goto(page, BERLIN, '?tab=explore');
    const clean = await filterSummary(page);
    await openFilters(page);

    const n = await idleCount(page);
    const clicked = await page.evaluate(() => {
      // The third panel of the filter toolbar: neither the modes nor the
      // operators, which are the other two.
      const panel = [...document.querySelectorAll('.filter-content .panel')].find((p) => {
        const h = p.querySelector('h2')?.textContent;
        return !!h && h !== 'Modes' && h !== 'Operators';
      });
      const box = panel?.querySelector('label.toggle input');
      if (!box) return false;
      box.click();
      return true;
    });
    if (!clicked) {
      check(true, 'no construction switch in the filters', '');
      return;
    }
    await settle(page, n);

    const off = await filterSummary(page);
    check(off !== clean, 'switching the overlay off changes the summary', `${clean} -> ${off}`);

    const n2 = await idleCount(page);
    await page.evaluate(() => {
      const panel = [...document.querySelectorAll('.filter-content .panel')].find((p) => {
        const h = p.querySelector('h2')?.textContent;
        return !!h && h !== 'Modes' && h !== 'Operators';
      });
      panel.querySelector('label.toggle input').click();
    });
    await settle(page, n2);
    eq(await filterSummary(page), clean, 'and switching it back restores the default summary');
  });

  // --- the single content slot ---------------------------------------------

  await testCase('a line opens its timetable, and the day is in the link', async () => {
    const line = encodeURIComponent('regional|gvh;vrb|re50');
    await page.setViewportSize(DESKTOP);
    await page.goto(`${BASE}?line=${line}#9.00/52.2600/10.3500`);
    await page.waitForSelector('body.ready', { timeout: 60000 });
    eq(await page.locator('.tt-days').count(), 0, 'nothing is asked of the timetable unopened');
    await page.click('#evidence-timetable');
    // The answer is a live one: hold to its shape, never to its times.
    await page.waitForSelector('.tt-stops tbody tr, .tt-body .text-action', { timeout: 30000 });
    if (!(await page.locator('.tt-stops').count())) return skip('Transitous did not answer');

    const run = () =>
      page.$$eval('.tt-stops tbody tr', (rows) =>
        rows.map((r) => [...r.cells].map((c) => c.firstChild?.textContent ?? '')),
      );
    const stops = await run();
    check(stops.length > 2, 'the run lists its stops', `${stops.length} rows`);
    const other = stops.map((r) => r[2]);
    await page.click('.tt-directions .tab:not(.on)');
    const back = (await run()).map((r) => r[2]);
    const shared = other.filter((name) => back.includes(name));
    eq(
      back.filter((name) => shared.includes(name)).join(),
      [...shared].reverse().join(),
      'the other direction calls in the opposite order',
    );

    // The times alone: a live status beside them may change while the test runs.
    const times = () => page.$eval('.tt-run h3', (h) => h.firstChild?.textContent ?? '');
    const first = await times();
    if (!(await page.locator('#tt-next').isDisabled())) {
      await page.click('#tt-next');
      check((await times()) !== first, 'a later departure shows another run', first);
      await page.click('#tt-previous');
      eq(await times(), first, 'and the earlier one comes back');
    }

    const origin = await times();
    const second = (await run())[1][2];
    await page.selectOption('#tt-origin', { label: second });
    eq(await times(), origin, 'a later stop of the same run keeps that run');

    await page.click('[aria-label="Next week"]');
    await page.waitForFunction(() => !document.querySelector('.tt-body[aria-busy]'));
    const day = await page.locator('.tt-date').inputValue();
    eq(new URL(page.url()).searchParams.get('day'), day, 'the day is in the URL');
    await page.reload();
    await page.waitForSelector('.tt-date', { timeout: 60000 });
    eq(await page.locator('.tt-date').inputValue(), day, 'and a shared link restores it');
  });

  await testCase('a phone opens full-screen and Back closes selection cleanly', async () => {
    await goto(page, BERLIN, '?tab=explore', PHONE);
    check(!(await shown(page, '#sidebar')), 'Explore opens without a default sidebar');
    check(!(await shown(page, '#detail')), 'with no inspector on screen');
    check(!(await chrome(page)).controls, 'and no idle bottom grabber bar');

    await openFilters(page);
    await page.click('.legend-lines > summary');
    const rows = page.locator('.legend-lines .line-list .line-row');
    check((await rows.count()) > 0, 'the legend holds lines in view on demand');
    await rows.first().click();
    await page.waitForTimeout(250);
    check(await shown(page, '#detail'), 'a line opens the bottom sheet inspector');
    check(!(await shown(page, '#sidebar')), 'and the rail is not left behind it');
    eq(
      await page.evaluate(() => document.querySelectorAll('.maplibregl-popup').length),
      0,
      'and nothing is stacked over the map either',
    );

    await page.click('#detail .inspector-back');
    await page.waitForTimeout(250);
    check(!(await shown(page, '#sidebar')), 'Back returns to full-screen Explore');
    check(!(await shown(page, '#detail')), 'and closes the inspector');
    check(!(await chrome(page)).controls, 'and hides the bottom sheet handle');
  });

  await testCase('station search opens the station in that same slot, not a popup', async () => {
    await goto(page, BERLIN, '?tab=explore', PHONE);
    const name = await aStationName(page);
    if (!name) {
      check(true, 'no station in view to search for', '');
      return;
    }

    await page.locator('.map-search .search').first().fill(name);
    const result = page.locator('#search-results .line-row[data-stop]').first();
    await result.waitFor({ timeout: 15000 });
    await result.click();
    await page.waitForTimeout(250);

    check(await shown(page, '#detail'), 'the station opens the inspector');
    check(!(await shown(page, '#sidebar')), 'in the same slot as the rail');
    eq(
      await page.evaluate(() => document.querySelectorAll('.maplibregl-popup').length),
      0,
      'and not as a popup stacked on the map',
    );
    const title = await page.evaluate(
      () => document.querySelector('#detail .detail-title')?.textContent?.trim() ?? '',
    );
    check(title.includes(name), 'the inspector names the station that was opened', title);
  });

  await testCase(
    'Explore plans to Berlin Hbf from search and opens the focused station from the keyboard',
    async () => {
      const stationIndex = '**/stations-search.json';
      let release;
      const held = new Promise((resolve) => {
        release = resolve;
      });
      const holdStationIndex = async (route) => {
        await held;
        await route.continue().catch(() => {});
      };
      await page.route(stationIndex, holdStationIndex);
      try {
        await goto(page, BERLIN, '?tab=explore');
        const search = page.locator('.map-search input[type="search"]');
        await search.fill('Berlin Hbf');
        await page.locator('.station-matches[data-loading]').waitFor();
        await search.press('ArrowDown');
        await page.keyboard.press('Enter');
        check(
          await search.evaluate((input) => input === document.activeElement),
          'focus stays in search while stations load',
        );
        check(!(await shown(page, '#detail')), 'Enter cannot open a line while stations load');
        release();
        await page.locator('#panel-plan').waitFor({ timeout: 15000 });
        check(
          (await page.locator('.plan-field input[name="to"]').inputValue()).includes(
            'Berlin Hauptbahnhof',
          ),
          'Enter opens the planner with the first station as the destination',
        );
        await page.click('.plan-back');
        await search.click();
        const station = page.locator('.station-matches button[data-stop]').first();
        await station.waitFor({ timeout: 15000 });
        check(
          (await station.innerText()).includes('Berlin Hauptbahnhof'),
          'Hbf finds the full station name',
        );
        await search.press('ArrowDown');
        check(
          await station.evaluate((row) => row === document.activeElement),
          'Down Arrow focuses the first station',
        );
        await page.keyboard.press('Enter');
        await page.locator('#detail.open').waitFor();
        check(await shown(page, '#detail'), 'Enter opens the station inspector');
      } finally {
        release();
        await page.unroute(stationIndex, holdStationIndex);
      }
    },
  );

  await testCase('Enter in Explore search plans to the first station match', async () => {
    await goto(page, BERLIN, '?tab=explore');
    const search = page.locator('.map-search .search');
    await search.fill('Berlin Hbf');
    const firstStation = page.locator('.station-matches [data-stop] .line-name').first();
    await firstStation.waitFor({ timeout: 15000 });
    const destination = await firstStation.textContent();
    await search.press('Enter');
    const fields = page.locator('.plan-places .plan-field input');
    await fields.nth(1).waitFor();
    eq(await fields.nth(1).inputValue(), destination, 'the first station fills To');
    check(
      await fields.nth(0).evaluate((input) => input === document.activeElement),
      'the empty From field receives focus',
    );
  });

  await testCase(
    'Directions hands the phone slot to a usable planner without losing its context',
    async () => {
      const destination = '~52.52508~13.36940~Berlin Hbf';
      const query = new URLSearchParams({
        tab: 'plan',
        to: destination,
        at: '2030-08-25T07:12:00.000Z',
        arrive: '1',
        pmodes: 'rail,bus',
        bike: '45',
        carry: '1',
      });
      await goto(page, BERLIN, `?${query}`, PHONE);
      const field = (i) =>
        page.locator('#sidebar .plan-places .plan-field').nth(i).locator('input');
      const planning = async () =>
        (await shown(page, '#panel-plan')) && !(await shown(page, '.map-search'));
      const settings = () =>
        page.evaluate(() => ({
          when: document.querySelector('.plan-toggle [aria-pressed="true"]').dataset.when,
          day: document.querySelector('.plan-date').value,
          time: document.querySelector('.plan-time').value,
          modes: [...document.querySelectorAll('.plan-form .chip')].map((n) => [
            n.textContent,
            n.getAttribute('aria-pressed'),
          ]),
          bike: document.querySelector('.plan-range').value,
          carriage: document.querySelector('.plan-bike input[type="checkbox"]').checked,
        }));
      const before = await settings();
      // Editing a confirmed destination must preserve both its raw text and the
      // confirmed place until the rider deliberately chooses a replacement.
      await field(1).fill('Hannover Hbf raw');

      await page.locator('.plan-back').click();
      eq(await planning(), false, 'Explore is selected before the handoff');
      const origin = await openStationFromSearch(page);
      check(!!origin, 'the loaded station can be opened from search');
      if (!origin) return;
      check(await shown(page, '#detail'), 'the station opens the inspector');
      check(!(await shown(page, '#sidebar')), 'the inspector owns the phone slot');

      await page.click('#detail .pop-actions .pop-action:nth-child(1)');
      await page.waitForTimeout(300);

      check(!(await shown(page, '#detail')), 'Directions-from relinquishes the inspector slot');
      check(await shown(page, '#sidebar .plan-form'), 'Directions-from reveals the planner');
      eq(await planning(), true, 'Plan is the active view');
      eq(await field(0).inputValue(), origin, 'the origin is the station selected from search');
      eq(
        await field(1).inputValue(),
        'Hannover Hbf raw',
        'the other uncommitted field text survives',
      );
      eq(
        await page.evaluate(() => new URLSearchParams(location.search).get('to')),
        destination,
        'the other confirmed destination survives in the shareable journey',
      );
      eq(
        JSON.stringify(await settings()),
        JSON.stringify(before),
        'Directions-from preserves the journey settings',
      );
      check(
        await page.locator('.plan-submit').isEnabled(),
        'the confirmed ends leave the planner ready to search',
      );
      await field(0).click();
      check(
        await field(0).evaluate((n) => n === document.activeElement),
        'the origin field can actually be reached and edited',
      );

      // Desktop Directions retains evidence beside Plan. Returning to phone
      // then exercises the already-active tab without station-bar hit guesses.
      await page.setViewportSize(DESKTOP);
      await settle(page, -1);
      await page.locator('.plan-back').click();
      const nextStation = await openStationFromSearch(page);
      check(!!nextStation, 'a loaded station can be opened for the destination');
      if (!nextStation) return;
      for (const [i, direction] of ['from', 'to'].entries()) {
        await page.click(`#detail .pop-actions .pop-action:nth-child(${i + 1})`);
        await page.waitForTimeout(300);
        check(
          await shown(page, '#detail.open .inspector-body'),
          `desktop Directions-${direction} keeps the station evidence visible`,
        );
        check(
          await shown(page, '#sidebar'),
          `desktop Directions-${direction} keeps the workspace visible beside evidence`,
        );
        check(
          await shown(page, '#sidebar .plan-form'),
          `desktop Directions-${direction} reveals the planner beside evidence`,
        );
        eq(await planning(), true, `desktop Directions-${direction} selects Plan`);
        eq(
          await page.locator('#detail .detail-title').textContent(),
          nextStation,
          `desktop Directions-${direction} retains the selected station identity`,
        );
        eq(
          await field(i).inputValue(),
          nextStation,
          `desktop Directions-${direction} fills the selected station endpoint`,
        );
        eq(
          JSON.stringify(await settings()),
          JSON.stringify(before),
          `desktop Directions-${direction} preserves the journey settings`,
        );
      }
      const confirmedOrigin = await page.evaluate(() =>
        new URLSearchParams(location.search).get('from'),
      );
      eq(await planning(), true, 'Plan is already selected before Directions-to');
      await page.setViewportSize(PHONE);
      await page.waitForTimeout(300);
      check(await shown(page, '#detail'), 'the station inspector takes the phone slot again');
      check(
        !(await shown(page, '#sidebar')),
        'the already-active planner is hidden behind the inspector',
      );

      await page.click('#detail .pop-actions .pop-action:nth-child(2)');
      await page.waitForTimeout(300);

      check(!(await shown(page, '#detail')), 'Directions-to relinquishes the inspector slot');
      check(
        await shown(page, '#sidebar .plan-form'),
        'the already-active planner becomes visible again',
      );
      eq(await planning(), true, 'Plan remains the active view after handoff');
      eq(
        await field(0).inputValue(),
        nextStation,
        'Directions-to retains the other confirmed origin',
      );
      eq(
        await field(1).inputValue(),
        nextStation,
        'the destination is the station selected from search',
      );
      eq(
        await page.evaluate(() => new URLSearchParams(location.search).get('from')),
        confirmedOrigin,
        'Directions-to retains the origin in the shareable journey',
      );
      eq(
        JSON.stringify(await settings()),
        JSON.stringify(before),
        'Directions-to preserves the journey settings',
      );
      check(
        await page.locator('.plan-submit').isEnabled(),
        'the planner remains ready to search after both handoffs',
      );
      await field(1).click();
      check(
        await field(1).evaluate((n) => n === document.activeElement),
        'the destination field can actually be reached and edited',
      );
    },
  );

  for (const viewport of [PHONE, COMPACT]) {
    await testCase(
      `a closure takes the shared slot at ${viewport.width}px when in view`,
      async () => {
        await goto(page, BERLIN, '', viewport);
        const clicked = await clickMapFeature(page, 'closure');
        if (!clicked) {
          skip('No closure is drawn in the loaded Berlin view; slot behavior was not exercised.');
          return;
        }
        check(await shown(page, '#detail'), 'a closure takes the slot');
        check(!(await shown(page, '#sidebar')), 'without stacking the rail behind it');
      },
    );
  }

  await testCase('a disruption card fits its summary and scrolls a long report', async () => {
    const url = '**/disruptions';
    const disruption = {
      id: 'test',
      section: 'Berlin Hbf',
      cause: 'Störung an Oberleitungsanlagen',
      subcause: '',
      effects: [{ effect: 'diverted', modes: ['regional'] }],
      begin: '2027-01-01T10:00',
      end: '2027-01-01T12:00',
      text: 'Umleitung über Berlin Gesundbrunnen. '.repeat(100),
      lines: [6100],
      geometry: [{ type: 'Point', coordinates: [13.3694, 52.5251] }],
      severe: true,
    };
    await page.route(url, (route) =>
      route.fulfill({ json: { fetchedAt: new Date().toISOString(), disruptions: [disruption] } }),
    );
    try {
      await goto(page, BERLIN, '', COMPACT);
      await openFilters(page);
      await page.getByText('1 disruption in view', { exact: true }).click();
      await page.locator('button[data-disruption="test"]').click();
      await inspectorGeometry(page);
      const panel = page.locator('#detail');
      const body = panel.locator('.inspector-body');
      const report = body.locator('details');
      const back = panel.getByRole('button', { name: 'Back', exact: true });
      check(await back.locator('svg').isVisible(), 'the Back icon retains its accessible name');
      const short = await panel.boundingBox();
      check(short.height < COMPACT.height * 0.6, 'the folded report leaves map visible below');
      check(
        await page.evaluate(
          ({ x, y, height }) =>
            Boolean(document.elementFromPoint(x + 50, y + height + 40)?.closest('#map')),
          short,
        ),
        'the exposed map accepts clicks',
      );
      await report.locator('summary').click();
      await inspectorGeometry(page);
      check(
        await body.evaluate((el) => el.scrollHeight > el.clientHeight),
        'long text scrolls inside the card',
      );
      const head = panel.locator('.inspector-head');
      const top = (await head.boundingBox()).y;
      await body.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      eq((await head.boundingBox()).y, top, 'the title stays pinned');
      await page.keyboard.press('Escape');
      check(!(await shown(page, '#detail')), 'Escape closes the card');
    } finally {
      await page.unroute(url);
    }
  });

  // --- compact desktop: one card, with the map still usable -----------------

  await testCase(
    'compact evidence survives map interaction, collapse and layout boundaries',
    async () => {
      await goto(page, BERLIN, '?tab=explore', COMPACT);
      check(!(await shown(page, '#sidebar')), 'compact Explore opens full-screen without sidebar');
      check(!(await chrome(page)).controls, 'compact desktop has no phone sheet controls');
      await openFilters(page);
      await page.click('.legend-lines > summary');
      await page.locator('.legend-lines .line-list .line-row').first().click();
      await page.waitForTimeout(300);
      check(await shown(page, '#detail'), 'the selected line opens evidence');
      check(
        !(await shown(page, '#sidebar')),
        'evidence replaces browse rather than adding a column',
      );
      await inspectorGeometry(page);
      const selection = await page.evaluate(() => new URLSearchParams(location.search).get('line'));
      check(!!selection, 'the selected line is shareable');
      const waitForEvidence = () =>
        page.waitForFunction(
          (line) => {
            const section = document.querySelector('#detail .detail-punctuality');
            return section?.dataset.line === line && section.dataset.filled === line;
          },
          selection,
          { timeout: 30000 },
        );
      // Map readiness does not wait for the separate punctuality request.
      // Filled covers both loaded scores and the explicit unavailable response.
      await waitForEvidence();
      const evidence = await page.locator('#detail .inspector-body').textContent();
      const highlights = () =>
        page.evaluate(() => {
          const m = window.__map;
          return m
            .getStyle()
            .layers.filter((l) => /^route-.*-highlight$/.test(l.id))
            .map((l) => m.getPaintProperty(l.id, 'line-opacity'));
        });
      const selectedHighlights = await highlights();
      check(
        selectedHighlights.some(
          (opacity) => Array.isArray(opacity) && opacity[1]?.[2] === selection && opacity[2] === 1,
        ),
        'the map highlights the selected route',
        JSON.stringify(selectedHighlights),
      );

      const map = await page.locator('#map').boundingBox();
      const center = await page.evaluate(() => window.__map.getCenter().toArray());
      await page.mouse.move(map.x + map.width * 0.55, map.y + map.height * 0.6);
      await page.mouse.down();
      await page.mouse.move(map.x + map.width * 0.55 + 75, map.y + map.height * 0.6, { steps: 12 });
      await page.mouse.up();
      await settle(page, -1);
      const moved = await page.evaluate(() => window.__map.getCenter().toArray());
      check(
        Math.abs(moved[0] - center[0]) > 0.0001,
        'the undimmed map can be dragged beside evidence',
      );

      await dragRail(page, 20);
      check(
        !(await shown(page, '#detail')) && !(await shown(page, '#sidebar')),
        'collapse hides the card rather than clearing the selection',
      );
      eq(
        await page.evaluate(() => new URLSearchParams(location.search).get('line')),
        selection,
        'collapse preserves the selected line URL',
      );
      eq(
        JSON.stringify(await highlights()),
        JSON.stringify(selectedHighlights),
        'collapse preserves the highlighted route',
      );
      await dragRail(page, 320);
      // Later cases expect the default width.
      await page.evaluate(() => localStorage.clear());
      check(await shown(page, '#detail'), 'reopen returns evidence, not browse');
      eq(
        await page.locator('#detail .inspector-body').textContent(),
        evidence,
        'reopen retains the selected evidence',
      );

      const sharedURL = page.url();
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('body.ready', { timeout: 30000 });
      await settle(page, 0);
      eq(page.url(), sharedURL, 'the actual shared selection URL survives reload');
      check(
        (await shown(page, '#detail')) && !(await shown(page, '#sidebar')),
        'the shared URL restores evidence in the compact card',
      );
      await waitForEvidence();
      eq(
        await page.locator('#detail .inspector-body').textContent(),
        evidence,
        'reloading the shared URL restores the selected evidence',
      );
      eq(
        JSON.stringify(await highlights()),
        JSON.stringify(selectedHighlights),
        'reloading the shared URL restores the highlighted route',
      );

      for (const viewport of [
        DESKTOP,
        PHONE,
        { width: 820, height: 900 },
        { width: 821, height: 900 },
        COMPACT,
        { width: 1199, height: 900 },
        { width: 1200, height: 900 },
        COMPACT,
      ]) {
        await page.setViewportSize(viewport);
        await page.waitForTimeout(300);
        check(await shown(page, '#detail'), `evidence remains visible at ${viewport.width}px`);
        eq(
          await page.evaluate(() => new URLSearchParams(location.search).get('line')),
          selection,
          `resizing to ${viewport.width}px preserves selection`,
        );
        eq(
          await shown(page, '#sidebar'),
          false,
          `${viewport.width}px keeps Explore free of a left sidebar`,
        );
        eq(
          (await chrome(page)).controls,
          viewport.width <= 820,
          `${viewport.width}px ${viewport.width <= 820 ? 'shows phone sheet controls' : 'has no phone sheet controls'}`,
        );
        if (viewport.width <= 820) {
          const sheet = await page.locator('#detail').boundingBox();
          const phoneMap = await page.locator('#map').boundingBox();
          check(
            Math.abs(sheet.width - viewport.width) <= 1 &&
              sheet.y >= phoneMap.y + phoneMap.height &&
              Math.abs(sheet.y + sheet.height - viewport.height) <= 1,
            'phone evidence sits in a full-width bottom sheet below the map',
          );
        }
        if (viewport.width > 820) await inspectorGeometry(page);
      }
      await page.click('#detail .inspector-back');
      check(
        !(await shown(page, '#detail')) && !(await shown(page, '#sidebar')),
        'Back returns to full-screen Explore after all resizes',
      );
    },
  );

  await testCase('compact station Directions-from and -to reveal usable Plan', async () => {
    await goto(page, BERLIN, '?tab=plan&to=~52.52508~13.36940~Berlin%20Hbf', COMPACT);
    const field = (i) => page.locator('#sidebar .plan-places .plan-field').nth(i).locator('input');
    await field(1).fill('Hannover Hbf raw');
    for (const [i, direction] of ['from', 'to'].entries()) {
      await page.locator('.plan-back').click();
      const station = await openStationFromSearch(page);
      check(!!station, `a real station is available for Directions-${direction}`);
      if (!station) return;
      check(!(await shown(page, '#sidebar')), 'station evidence owns the compact card');
      await page.click(`#detail .pop-actions .pop-action:nth-child(${i + 1})`);
      await page.waitForTimeout(300);
      check(
        !(await shown(page, '#detail')) && (await shown(page, '#sidebar .plan-form')),
        `Directions-${direction} hands the card to the visible planner`,
      );
      check(
        !(await shown(page, '.map-search')),
        `Directions-${direction} hides the floating search bar`,
      );
      eq(await field(i).inputValue(), station, `Directions-${direction} fills its endpoint`);
      if (i === 0)
        eq(
          await field(1).inputValue(),
          'Hannover Hbf raw',
          'Directions-from retains the uncommitted destination text',
        );
      check(
        await page.locator('.plan-submit').isEnabled(),
        'confirmed endpoints leave Plan usable',
      );
      await field(i).click();
      check(
        await field(i).evaluate((n) => n === document.activeElement),
        `the Directions-${direction} endpoint can be edited`,
      );
    }
  });

  // --- Back restores the browse context ------------------------------------

  for (const viewport of [PHONE, COMPACT]) {
    await testCase(`Back restores browse context at ${viewport.width}px`, async () => {
      await goto(page, BERLIN, '?tab=explore&modes=regional,tram', viewport);
      await openFilters(page);
      const n0 = await idleCount(page);
      await page.evaluate(() => {
        const panel = [...document.querySelectorAll('.filter-content .panel')].find(
          (p) => p.querySelector('h2')?.textContent === 'Modes',
        );
        const box = [...panel.querySelectorAll('label.toggle')].find(
          (r) => r.querySelector('.label')?.textContent === 'S-Bahn',
        );
        box.querySelector('input').click();
      });
      await settle(page, n0);

      // A query with floating results, then select a line and press Back.
      await page.locator('.map-search .search').first().fill('RE 1');
      const lineResult = page.locator('#search-results .line-matches .line-row').first();

      const modesBefore = await modeState(page);
      const before = await page.evaluate(() => ({
        query: document.querySelector('.map-search .search').value,
      }));

      await lineResult.click({ timeout: 10000 });
      await page.waitForTimeout(250);
      check(await shown(page, '#detail'), 'the line opens the inspector');
      check(!(await shown(page, '#search-results')), 'picking a result closes the search dropdown');

      const anchor = await page.evaluate(() => {
        const map = window.__map;
        const { left, top } = map.getContainer().getBoundingClientRect();
        const center = map.getCenter();
        const { x, y } = map.project(center);
        return { coordinates: center.toArray(), x: left + x, y: top + y, zoom: map.getZoom() };
      });

      await page.click('#detail .inspector-back');
      await page.waitForTimeout(300);
      await settle(page, -1);

      const camera = await page.evaluate(({ coordinates }) => {
        const map = window.__map;
        const { left, top } = map.getContainer().getBoundingClientRect();
        const { x, y } = map.project(coordinates);
        return { x: left + x, y: top + y, zoom: map.getZoom() };
      }, anchor);
      check(Math.hypot(camera.x - anchor.x, camera.y - anchor.y) <= 1, 'the map stays in place');
      eq(camera.zoom, anchor.zoom, 'the map zoom is still the same');

      const modesAfter = await modeState(page);
      const after = await page.evaluate(() => ({
        query: document.querySelector('.map-search .search').value,
        line: new URLSearchParams(location.search).get('line'),
        focusVisible: (() => {
          const a = document.activeElement;
          if (!a || a === document.body) return false;
          const r = a.getBoundingClientRect();
          return (
            a.getClientRects().length > 0 &&
            r.top >= 0 &&
            r.bottom <= innerHeight &&
            r.left >= 0 &&
            r.right <= innerWidth
          );
        })(),
      }));

      eq(after.query, before.query, 'the search query is still there');
      eq(modesAfter.join(','), modesBefore.join(','), 'the filters are still where they were');
      eq(after.line, null, 'and the selection left the URL');
      check(after.focusVisible, 'Back returns focus to a visible workspace control');
    });
  }

  // --- the planner keeps its state behind a detail -------------------------

  for (const viewport of [PHONE, COMPACT]) {
    await testCase(
      `Back returns the planner with its raw text at ${viewport.width}px`,
      async () => {
        await goto(page, BERLIN, '?tab=plan', viewport);
        const map = page.locator('#map');
        const mapBefore = await map.boundingBox();
        const from = page.locator('#sidebar .plan-places .plan-field').first().locator('input');
        await from.fill('Hannover Hbf raw');
        const raw = await from.inputValue();

        const clicked = await clickMapFeature(page, 'route');
        if (!clicked) {
          check(true, 'nothing drawn on the map to select', '');
          return;
        }
        check(await shown(page, '#detail'), 'the selection opens a detail');
        eq((await map.boundingBox())?.width, mapBefore?.width, 'Plan keeps the same map width');

        eq(
          await page.evaluate(
            () => document.querySelector('#sidebar .plan-places .plan-field input')?.value,
          ),
          raw,
          'and it still holds the raw text',
        );

        await page.click('#detail .inspector-back');
        await page.waitForTimeout(250);
        check(await shown(page, '#sidebar'), 'Back returns the planner');
        eq(
          await page.evaluate(
            () => document.querySelector('#sidebar .plan-places .plan-field input')?.value,
          ),
          raw,
          'with the raw text untouched',
        );
      },
    );
  }

  // --- the sheet's folds ----------------------------------------------------

  await testCase(
    'the phone sheet drags smoothly to arbitrary heights without Minimize or Expand chrome',
    async () => {
      await goto(page, BERLIN, '', PHONE);
      let c = await chrome(page);
      check(!c.controls && !c.sidebar && !c.detail, 'idle Explore opens full-screen on phone');

      const topBar = await page.evaluate(() => {
        const s = document.querySelector('.map-search').getBoundingClientRect();
        const l = document.querySelector('details.filter-disclosure').getBoundingClientRect();
        return {
          sTop: Math.round(s.top),
          sBottom: Math.round(s.bottom),
          lTop: Math.round(l.top),
          lBottom: Math.round(l.bottom),
        };
      });
      eq(topBar.sTop, topBar.lTop, 'legend icon aligns at the top with the search bar');
      eq(topBar.sBottom, topBar.lBottom, 'legend icon aligns at the bottom with the search bar');

      await planToBerlin(page);
      await page.waitForTimeout(250);
      c = await chrome(page);
      check(c.controls && c.sidebar, 'Plan opens the phone sheet with its drag handle');
      check(!c.peek && !c.expanded && !c.hidden, 'in no special fold', JSON.stringify(c));
      eq(c.urlFold, null, 'and adds nothing to the URL');
      check(!(await shown(page, '.sheet-expand')), 'there is no Expand button');
      eq(
        (await page.locator('.sheet-label').textContent()) ?? '',
        '',
        'and no Minimize label next to the grabber',
      );

      const sheetHeight = () =>
        page.evaluate(() =>
          Math.round(document.getElementById('sidebar').getBoundingClientRect().height),
        );
      const startH = await sheetHeight();
      const dragBy = async (dy) => {
        const box = await page.locator('.sheet-controls .sheet-handle').boundingBox();
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x, y + dy, { steps: 10 });
        await page.mouse.up();
        await page.waitForTimeout(200);
      };

      await dragBy(-113);
      const tallerH = await sheetHeight();
      check(
        Math.abs(tallerH - (startH + 113)) <= 4,
        'dragging up lands smoothly at an arbitrary height without snapping',
        `start=${startH}, got=${tallerH}`,
      );

      await dragBy(67);
      const midH = await sheetHeight();
      check(
        Math.abs(midH - (tallerH - 67)) <= 4,
        'dragging down lands smoothly at another arbitrary height',
        `before=${tallerH}, got=${midH}`,
      );

      await page.click('.sheet-controls .sheet-handle');
      c = await chrome(page);
      check(c.peek, 'a tap on the handle peeks the sheet');
      check(!c.sidebar && !c.detail, 'hiding both content bodies');
      check(c.controls, 'while the handle stays');
      check((await page.locator('.sheet-label').textContent()).trim(), 'and says what it holds');

      await page.click('.sheet-controls .sheet-handle');
      await page.waitForTimeout(250);
      check(!(await chrome(page)).peek, 'and a second tap opens it again');
      check(Math.abs((await sheetHeight()) - midH) <= 4, 'restoring the last dragged height');

      // Short upward drag below the collapse floor from peek stays cleanly collapsed.
      await page.click('.sheet-controls .sheet-handle');
      await page.waitForTimeout(250);
      await dragBy(-20);
      c = await chrome(page);
      check(c.peek && !c.sidebar, 'a short upward drag from peek stays collapsed');

      // Compact footer disclosure opens and closes cleanly.
      await page.click('.sheet-controls .sheet-handle');
      await page.waitForTimeout(250);
      check(await shown(page, '.attrib-more > summary'), 'Sources & info toggle is visible');
      check(!(await shown(page, '.attrib-repo')), 'footer details start folded');
      await page.click('.attrib-more > summary');
      check(await shown(page, '.attrib-repo'), 'clicking Sources & info reveals footer links');
    },
  );

  await testCase('a shared URL brings the expanded sheet back and drags smoothly', async () => {
    await goto(page, BERLIN, '?tab=plan&ui=expanded', PHONE);
    const c = await chrome(page);
    check(c.expanded, 'expanded restored from the link');
    check(c.sidebar && c.controls, 'with the rail and its controls showing');
    check(!c.peek, 'and not peeked');

    const beforeH = await page.evaluate(() =>
      Math.round(document.getElementById('sidebar').getBoundingClientRect().height),
    );
    const box = await page.locator('.sheet-controls .sheet-handle').boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 120, { steps: 10 });
    const midDragH = await page.evaluate(() =>
      Math.round(document.getElementById('sidebar').getBoundingClientRect().height),
    );
    await page.mouse.up();
    await page.waitForTimeout(200);
    check(
      Math.abs(midDragH - (beforeH - 120)) <= 6,
      'dragging an expanded sheet moves live during pointermove',
      `before=${beforeH}, midDrag=${midDragH}`,
    );
  });

  await testCase('map-only leaves only the grabber, and a tap brings the sheet back', async () => {
    await goto(page, BERLIN, '?tab=plan&ui=map', PHONE);
    const c = await chrome(page);
    check(c.hidden, 'the map is alone');
    check(!c.sidebar && !c.detail, 'with no rail or inspector', JSON.stringify(c));
    check(!(await shown(page, '.sheet-controls .sheet-expand')), 'and no Expand button');
    check(!(await shown(page, '.rail-resizer')), 'phones have no side edge to drag');

    await page.click('.sheet-controls .sheet-handle');
    await page.waitForTimeout(250);
    const back = await chrome(page);
    check(!back.hidden && back.controls && back.sidebar, 'the grabber restores the sheet');
    eq(await uiParam(page), null, 'and the URL drops the flag');
  });

  await testCase('the phone sheet drags down to map-only and back up', async () => {
    await goto(page, BERLIN, '?tab=plan', PHONE);
    const dragHandle = async (dy) => {
      const box = await page.locator('.sheet-controls .sheet-handle').boundingBox();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y + dy, { steps: 10 });
      await page.mouse.up();
      await page.waitForTimeout(250);
    };
    await dragHandle(420);
    check((await chrome(page)).peek, 'dragging to the bottom collapses the sheet');
    await dragHandle(60);
    check((await chrome(page)).hidden, 'a second drag down hides the chrome to map-only');
    await dragHandle(-160);
    check(!(await chrome(page)).hidden, 'and dragging up smoothly brings the sheet back');

    await page.focus('.sheet-controls .sheet-handle');
    await page.keyboard.press('Home');
    check((await chrome(page)).peek, 'Home collapses the sheet');
    await page.keyboard.press('ArrowDown');
    check((await chrome(page)).hidden, 'ArrowDown from peek hides to map-only');
    await page.keyboard.press('Enter');
    check(!(await chrome(page)).hidden, 'and Enter brings it back');
  });

  await testCase('station lines scroll and Back restores the selected row', async () => {
    await goto(page, BERLIN, '', COMPACT);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    try {
      await page.locator('.map-search .search').fill('Berlin Hbf');
      await page.locator('.station-matches button[data-stop]').first().click();
      await page.locator('#station-lines').waitFor();
      const stationX = await page.evaluate(() => window.__map.project([13.3694, 52.5251]).x);
      const panel = await page.locator('#detail').boundingBox();
      const middle = (panel.x + panel.width + COMPACT.width) / 2;
      check(Math.abs(stationX - middle) < 30, 'reduced motion centers Berlin Hbf beside the card');
    } finally {
      await page.emulateMedia({ reducedMotion: null });
    }
    await page.locator('#station-lines').click();
    const list = page.locator('#detail .pop-lines');
    const last = list.locator('[data-line]').last();
    check(await list.evaluate((el) => el.scrollHeight > el.clientHeight), 'the list scrolls');
    eq(await list.locator('details').count(), 0, 'all lines are available without expanding');
    const record = list
      .locator('.coverage')
      .filter({ hasText: /% on time|No station record/ })
      .first();
    await record.waitFor();
    check(
      !(await shown(page, '#detail .station-note')),
      'the score definition stays out of the list header',
    );
    const tip = () =>
      record.evaluate((el) => getComputedStyle(el.closest('.line-row'), '::after').content);
    await record.hover();
    check(
      /under \d+ min late/i.test(await tip()),
      'hovering the station record explains the score',
    );
    await page.mouse.move(5, 5);
    eq(await tip(), 'none', 'the explanation hides on mouseout');
    const name = page.locator('#detail .detail-title');
    check(!!(await name.getAttribute('aria-description')), 'station identifiers describe the name');
    const id = await last.getAttribute('data-line');
    await last.scrollIntoViewIfNeeded();
    await last.press('Enter');
    await page.locator('#detail .detail-punctuality').waitFor({ state: 'attached' });
    await page.locator('.inspector-back').click();
    await list.waitFor();
    eq(
      await page.evaluate(() => document.activeElement.dataset.line),
      id,
      'Back focuses the same line',
    );
    check(await list.evaluate((el) => el.scrollTop > 0), 'the list keeps its scroll position');
  });

  await testCase('Plan clears a line opened from a station', async () => {
    await goto(page, BERLIN, '?tab=explore', DESKTOP);
    await openStationFromSearch(page);
    const lines = page.locator('#station-lines');
    if (await lines.isVisible()) await lines.click();
    await page.locator('#detail .pop-lines [data-line]').first().click();
    await page.waitForSelector('#detail .pop-actions', { state: 'hidden' });
    await planToBerlin(page);
    check(await shown(page, '#sidebar .plan-form'), 'Plan shows the form');
    check(!(await shown(page, '#detail')), 'the previous station stays closed');
  });

  await testCase('the rail edge resizes, collapses and remembers its width', async () => {
    await goto(page, BERLIN, '?tab=plan', DESKTOP);
    eq(await railWidth(page), 288, 'the Plan card starts at its compact default width');
    eq(
      (await page.locator('#map').boundingBox()).width,
      DESKTOP.width,
      'Plan uses the full map width',
    );
    check(!(await shown(page, '.map-search')), 'Explore search is hidden in Plan');
    check(await shown(page, '.plan-back'), 'Explore map remains available');
    const card = await page.locator('#sidebar').boundingBox();
    const grip = await page.locator('.rail-resizer').boundingBox();
    check(card.height < DESKTOP.height - card.y - 12, 'the empty form uses its content height');
    check(Math.abs(grip.height - card.height) < 1, 'the resize grip tracks the card height');
    await dragRail(page, 440);
    eq(await railWidth(page), 440, 'a drag sets the width');
    await dragRail(page, 1000);
    eq(await railWidth(page), 560, 'and stops at the ceiling');
    await dragRail(page, 150);
    eq(await railWidth(page), 260, 'or at the floor');

    await dragRail(page, 440);
    await dragRail(page, 10);
    check((await chrome(page)).hidden, 'a drag shut collapses');
    eq(await uiParam(page), 'map', 'and the URL says so');
    await page.dblclick('.rail-resizer');
    await page.waitForTimeout(250);
    eq(await railWidth(page), 440, 'reopening returns the width from before the drag');

    await page.focus('.rail-resizer');
    await page.keyboard.press('ArrowLeft');
    eq(await railWidth(page), 424, 'the arrow keys resize');
    await page.keyboard.press('Enter');
    check((await chrome(page)).hidden, 'Enter collapses');
    await page.keyboard.press('Enter');
    check(!(await chrome(page)).hidden, 'and Enter reopens');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('body.ready', { timeout: 30000 });
    eq(await railWidth(page), 424, 'the width survives a reload');

    await page.setViewportSize({ width: 821, height: 900 });
    await page.waitForTimeout(300);
    eq(await railWidth(page), 424, 'it fits a compact desktop');
    await dragRail(page, 700);
    eq(await railWidth(page), 461, 'where the map keeps 360px');
    const layers = page.locator('details.filter-disclosure');
    const closed = await layers.boundingBox();
    const back = await page.locator('.plan-back').boundingBox();
    eq(closed.y, back.y, 'Map layers aligns with Explore map');
    await openFilters(page);
    const opened = await layers.boundingBox();
    const resized = await page.locator('#sidebar').boundingBox();
    eq(opened.x + opened.width, closed.x + closed.width, 'the right edge stays anchored');
    check(opened.x > resized.x + resized.width, 'Map layers clears the resized planner');
    await page.evaluate(() => localStorage.clear());
  });

  await testCase('a selection from map-only brings the sheet back within reach', async () => {
    await goto(page, BERLIN, '?ui=map', PHONE);
    const clicked = await clickMapFeature(page, 'route');
    if (!clicked) {
      check(true, 'nothing drawn on the map to select', '');
      return;
    }
    const c = await chrome(page);
    check(!c.hidden && c.controls, 'the sheet comes back to where a selection can be reached');
    check(c.peek, 'peeked rather than thrown over the whole phone');

    // Peek folds the body, so the selection is one real tap away.
    await page.click('.sheet-controls .sheet-handle');
    await page.waitForTimeout(250);
    check(await shown(page, '#detail'), 'and one tap on the handle reveals it');
  });

  await testCase(
    'a desktop selection out of map-only is shown, and Back returns to it',
    async () => {
      await goto(page, BERLIN, '?ui=map', DESKTOP);
      const clicked = await clickMapFeature(page, 'route');
      if (!clicked) {
        check(true, 'nothing drawn on the map to select', '');
        return;
      }
      check(!(await chrome(page)).hidden, 'selecting leaves map-only so the evidence is visible');
      check(await shown(page, '#detail'), 'and the inspector is on screen');

      await page.click('#detail .close');
      await page.waitForTimeout(300);
      check((await chrome(page)).hidden, 'closing restores map-only');
      eq(await uiParam(page), 'map', 'and the link still says so');
    },
  );

  await testCase('the fold is a phone affordance; the desktop keeps the rail', async () => {
    await goto(page, BERLIN, '?tab=plan&ui=peek', PHONE);
    check((await chrome(page)).peek, 'peeked on the phone');

    await page.setViewportSize(DESKTOP);
    await page.waitForTimeout(300);
    const desktop = await chrome(page);
    check(!desktop.controls, 'the sheet controls are not on the desktop');
    check(desktop.sidebar, 'but the rail is, whatever fold the phone left');
    check(desktop.peek, 'with the fold itself still recorded');

    await page.setViewportSize(PHONE);
    await page.waitForTimeout(300);
    check((await chrome(page)).controls, 'and the controls come back at phone width');
  });
}

// ---------------------------------------------------------------------------

// PLAYWRIGHT_CHROMIUM lets a preinstalled browser stand in for the one the
// installed Playwright build would otherwise download. Chromium does not read
// HTTPS_PROXY, so a network that only goes out through a proxy has to be told
// about it here - and told to leave a local dev server alone, or the documented
// `--url http://127.0.0.1:5191/` run is sent to the proxy and hangs.
const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy;
const browser = await chromium.launch({
  headless: !HEADED,
  ...(process.env.PLAYWRIGHT_CHROMIUM ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM } : {}),
  ...(proxy ? { proxy: { server: proxy, bypass: '127.0.0.1,localhost' } } : {}),
});
const context = await browser.newContext({ viewport: DESKTOP });
await context.addInitScript(() => {
  window.__idle = 0;
  const wait = setInterval(() => {
    if (!window.__map) return;
    clearInterval(wait);
    window.__map.on('idle', () => {
      window.__idle++;
    });
  }, 10);
});
// The vector basemap comes from OpenFreeMap. Returning an empty TileJSON and
// 204 tiles keeps the run off third-party tile servers and keeps the map's
// `load` event from waiting on a network that a CI box may not have.
const MOCK_BASEMAP_TILEJSON = JSON.stringify({
  tilejson: '3.0.0',
  tiles: ['https://tiles.openfreemap.org/planet/mock/{z}/{x}/{y}.pbf'],
  maxzoom: 14,
});
await context.route('https://tiles.openfreemap.org/**', (route) => {
  if (route.request().url().endsWith('/planet')) {
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: MOCK_BASEMAP_TILEJSON,
    });
  }
  return route.fulfill({ status: 204 });
});

const page = await context.newPage();
page.on('pageerror', (err) => console.error('[page error]', err.message));

console.log(`workspace e2e against ${BASE}\n`);
await run(page);
await browser.close();

let failed = 0;
let skipped = 0;
for (const c of results) {
  console.log(`${c.failed ? 'FAIL' : c.skipped ? 'SKIP' : 'ok  '}  ${c.name}`);
  if (!c.failed && c.skipped) {
    skipped++;
    console.log(`        ${c.skipped}`);
  }
  for (const chk of c.checks) {
    if (!chk.ok) console.log(`        ✗ ${chk.what}${chk.detail ? ` — ${chk.detail}` : ''}`);
  }
  if (c.failed) failed++;
}
console.log(
  `\n${results.length - failed - skipped} passed, ${skipped} skipped, ${failed} failed (${results.length} cases)`,
);
process.exit(failed ? 1 : 0);
