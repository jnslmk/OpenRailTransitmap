import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSelection, readState, writeState } from './state.ts';

const registry = new Map<string, { mode: 'tram'; operator: string }>();
registry.set('tram|test|1', { mode: 'tram', operator: 'Test Transit' });

function restored(query: string) {
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { search: query, hash: '', pathname: '/' },
  });
  return readState({ center: [9.73, 52.63], zoom: 7 });
}

test('a restored selection is cleared when its registered mode is disabled', () => {
  const state = restored('?modes=regional&line=tram%7Ctest%7C1');

  assert.equal(normalizeSelection(state, registry), true);
  assert.equal(state.selected, null);
});

test('a restored selection is cleared when it is absent from the loaded registry', () => {
  const state = restored('?line=unknown%7Cline');

  assert.equal(normalizeSelection(state, registry), true);
  assert.equal(state.selected, null);
});

test('a restored selection is cleared when its operator is excluded', () => {
  const state = restored('?opoff=Test+Transit&line=tram%7Ctest%7C1');

  assert.equal(normalizeSelection(state, registry), true);
  assert.equal(state.selected, null);
});

test('a restored selection survives while its line remains visible', () => {
  const state = restored('?modes=tram&op=Test+Transit&line=tram%7Ctest%7C1');

  assert.equal(normalizeSelection(state, registry), false);
  assert.equal(state.selected, 'tram|test|1');
});

test('a link preserves having every map mode turned off', (t) => {
  const replaceState = t.mock.fn((_state: unknown, _unused: string, _url: string) => {});
  Object.defineProperty(globalThis, 'history', { configurable: true, value: { replaceState } });

  const state = restored('');
  state.modes.clear();
  writeState(state);
  const url = new URL(replaceState.mock.calls[0].arguments[2], 'https://example.test');
  assert.equal(url.searchParams.get('modes'), '');
  assert.equal(restored(url.search).modes.size, 0);
  assert.deepEqual(restored('?modes=unknown').modes, restored('').modes);
});

test('bike carriage cannot be restored for a walking journey', () => {
  assert.equal(restored('?bike=0&carry=1').plan.carriage, false);
  assert.equal(restored('?carry=1').plan.carriage, false);
  assert.equal(restored('?bike=90&carry=1').plan.carriage, true);
});

test('bike defaults to off and only non-default values are serialized in the URL', (t) => {
  const replaceState = t.mock.fn((_state: unknown, _unused: string, _url: string) => {});
  Object.defineProperty(globalThis, 'history', { configurable: true, value: { replaceState } });

  const initial = restored('');
  assert.equal(initial.plan.bikeMinutes, 0);
  writeState(initial);
  const initialUrl = new URL(replaceState.mock.calls[0].arguments[2], 'https://example.test');
  assert.equal(initialUrl.searchParams.has('bike'), false);

  const riding = restored('?bike=30');
  assert.equal(riding.plan.bikeMinutes, 30);
  writeState(riding);
  const ridingUrl = new URL(replaceState.mock.calls[1].arguments[2], 'https://example.test');
  assert.equal(ridingUrl.searchParams.get('bike'), '30');
});

test('bike URL values snap to the nearest supported slider step', () => {
  assert.equal(restored('?bike=15').plan.bikeMinutes, 15);
  assert.equal(restored('?bike=37').plan.bikeMinutes, 30);
  assert.equal(restored('?bike=100').plan.bikeMinutes, 90);
  assert.equal(restored('?bike=-2').plan.bikeMinutes, 0);
  assert.equal(restored('?bike=garbage').plan.bikeMinutes, restored('').plan.bikeMinutes);
});

test('a link restores the timetable and its day, and ignores a day that is not one', () => {
  const state = restored('?line=tram%7Ctest%7C1&show=timetable&day=2026-12-19');
  assert.equal(state.evidence, 'timetable');
  assert.equal(state.day, '2026-12-19');

  const plain = restored('?line=tram%7Ctest%7C1&day=2026-02-31');
  assert.equal(plain.evidence, 'punctuality');
  assert.equal(plain.day, null);
});

test('a shared journey round-trips the absolute query time and page without a result index', (t) => {
  const state = restored('');
  const time = new Date('2026-12-20T08:36:00Z');
  state.plan.sharedJourney = { time, cursor: 'later-page', identity: '[["ICE 686"]]' };
  state.plan.selected = 2;
  const replaceState = t.mock.fn((_state: unknown, _unused: string, _url: string) => {});
  Object.defineProperty(globalThis, 'history', { configurable: true, value: { replaceState } });
  writeState(state);
  const url = new URL(replaceState.mock.calls[0].arguments[2], 'https://example.test');
  assert.equal(url.searchParams.has('itin'), false);
  assert.deepEqual(restored(url.search).plan.sharedJourney, state.plan.sharedJourney);
  assert.equal(restored(url.search).plan.selected, null);
});

test('a legacy or malformed journey link does not restore an unrelated itinerary index', () => {
  for (const search of ['?itin=0', '?journey=broken', '?journey=%5B%5D']) {
    const { plan } = restored(search);
    assert.equal(plan.selected, null);
    assert.equal(plan.sharedJourney, 'legacy');
  }
});

test('explore is the default tab, trip links open plan, and URL persistence round-trips cleanly', (t) => {
  const replaceState = t.mock.fn((_state: unknown, _unused: string, _url: string) => {});
  Object.defineProperty(globalThis, 'history', { configurable: true, value: { replaceState } });

  const initial = restored('');
  assert.equal(initial.tab, 'explore');
  writeState(initial);
  const initialUrl = new URL(replaceState.mock.calls[0].arguments[2], 'https://example.test');
  assert.equal(initialUrl.searchParams.has('tab'), false);

  assert.equal(restored('?tab=explore').tab, 'explore');
  assert.equal(restored('?tab=unknown').tab, 'explore');

  const emptyPlan = restored('?tab=plan');
  assert.equal(emptyPlan.tab, 'plan');
  writeState(emptyPlan);
  const emptyPlanUrl = new URL(replaceState.mock.calls[1].arguments[2], 'https://example.test');
  assert.equal(emptyPlanUrl.searchParams.get('tab'), 'plan');
  assert.equal(restored(emptyPlanUrl.search).tab, 'plan');

  const fromOnly = restored('?from=~53.08300~8.81300~Bremen+Hbf');
  assert.equal(fromOnly.tab, 'plan');
  writeState(fromOnly);
  const fromOnlyUrl = new URL(replaceState.mock.calls[2].arguments[2], 'https://example.test');
  assert.equal(fromOnlyUrl.searchParams.has('tab'), false);
  assert.equal(restored(fromOnlyUrl.search).tab, 'plan');

  const toOnly = restored('?to=~52.37670~9.74100~Hannover+Hbf');
  assert.equal(toOnly.tab, 'plan');

  const exploreWithDraft = restored('?tab=explore&from=~53.08300~8.81300~Bremen+Hbf');
  assert.equal(exploreWithDraft.tab, 'explore');
  writeState(exploreWithDraft);
  const exploreWithDraftUrl = new URL(
    replaceState.mock.calls[3].arguments[2],
    'https://example.test',
  );
  assert.equal(exploreWithDraftUrl.searchParams.get('tab'), 'explore');
  assert.equal(restored(exploreWithDraftUrl.search).tab, 'explore');
});

test('bike routing options round-trip through the URL and omit defaults', (t) => {
  const replaceState = t.mock.fn((_state: unknown, _unused: string, _url: string) => {});
  Object.defineProperty(globalThis, 'history', { configurable: true, value: { replaceState } });

  const defaultBike = restored('?travel=bike');
  assert.deepEqual(defaultBike.plan.bikeRoute, {
    preset: 'commute',
    surface: 'mixed',
    bikeRoutes: 'prefer',
    avoidSignals: 'normal',
    avoidHills: 'normal',
  });
  writeState(defaultBike);
  const defaultUrl = new URL(replaceState.mock.calls[0].arguments[2], 'https://example.test');
  assert.equal(defaultUrl.searchParams.get('travel'), 'bike');
  assert.equal(defaultUrl.searchParams.has('bpreset'), false);
  assert.equal(defaultUrl.searchParams.has('bsurface'), false);

  const custom = restored('?travel=bike&bpreset=gravel&bhills=avoid&bsignals=avoid');
  assert.deepEqual(custom.plan.bikeRoute, {
    preset: 'gravel',
    surface: 'gravel',
    bikeRoutes: 'prefer',
    avoidSignals: 'avoid',
    avoidHills: 'avoid',
  });
  writeState(custom);
  const customUrl = new URL(replaceState.mock.calls[1].arguments[2], 'https://example.test');
  assert.equal(customUrl.searchParams.get('bpreset'), 'gravel');
  assert.equal(customUrl.searchParams.has('bsurface'), false);
  assert.equal(customUrl.searchParams.get('bhills'), 'avoid');
  assert.equal(customUrl.searchParams.get('bsignals'), 'avoid');
  assert.deepEqual(restored(customUrl.search).plan.bikeRoute, custom.plan.bikeRoute);

  // Unknown query values fall back safely to preset defaults
  const malformed = restored('?travel=bike&bpreset=bogus&bsurface=lava');
  assert.equal(malformed.plan.bikeRoute.preset, 'commute');
  assert.equal(malformed.plan.bikeRoute.surface, 'mixed');
});
