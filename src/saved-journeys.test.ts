import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applySavedJourney,
  buildSavedJourney,
  isJourneySaved,
  loadSavedJourneys,
  MAX_SAVED_JOURNEYS,
  removeSavedJourney,
  SAVED_JOURNEYS_STORAGE_KEY,
  saveSavedJourneys,
  upsertSavedJourney,
  type SavedJourney,
} from './saved-journeys.ts';
import { DEFAULT_BIKE_ROUTE_OPTIONS, normalizeBikeRouteOptions } from '../shared/bike-routing.ts';
import { defaultPlannerState } from './planner.ts';
import type { Itinerary, Leg, LegPlace, Place } from './routing.ts';

function place(name: string, stopId: string | null, lat: number, lon: number): Place {
  return { name, stopId, lat, lon, area: '', kind: stopId ? 'STOP' : 'PLACE' };
}

function legPlace(
  name: string,
  stopId: string | null,
  iso: string,
  track: string | null,
): LegPlace {
  const time = new Date(iso);
  return {
    name,
    stopId,
    lat: 51.5,
    lon: 9.9,
    scheduled: time,
    actual: time,
    track,
    tz: 'Europe/Berlin',
  };
}

function sampleItinerary(
  startIso = '2026-12-23T08:50:00Z',
  endIso = '2026-12-23T12:55:00Z',
): Itinerary {
  const leg1: Leg = {
    mode: 'HIGHSPEED_RAIL',
    transit: true,
    tripId: 'ice-771',
    line: 'ICE 771',
    headsign: 'Stuttgart Hbf',
    operator: 'DB Fernverkehr AG',
    colour: null,
    from: legPlace('Göttingen', 'de:03159:1600', startIso, '8'),
    to: legPlace('Frankfurt(Main)Hbf', 'de:06412:10', '2026-12-23T10:36:00Z', '9'),
    seconds: 6360,
    metres: null,
    realTime: false,
    cancelled: false,
    bikesAllowed: null,
    wheelchairAccessible: null,
    reservation: null,
    intermediateStops: [],
    url: '',
    path: [],
  };
  const leg2: Leg = {
    mode: 'REGIONAL_RAIL',
    transit: true,
    tripId: 're-7',
    line: 'RE 7',
    headsign: 'Freiburg(Breisgau) Hbf',
    operator: 'DB Regio AG',
    colour: null,
    from: legPlace('Frankfurt(Main)Hbf', 'de:06412:10', '2026-12-23T10:50:00Z', '15'),
    to: legPlace('Freiburg(Breisgau) Hbf', 'de:08311:6508', endIso, '3'),
    seconds: 7500,
    metres: null,
    realTime: false,
    cancelled: false,
    bikesAllowed: null,
    wheelchairAccessible: null,
    reservation: null,
    intermediateStops: [],
    url: '',
    path: [],
  };
  return {
    id: 'it-1',
    start: new Date(startIso),
    end: new Date(endIso),
    seconds: 14700,
    transfers: 1,
    legs: [leg1, leg2],
    bikeSeconds: 0,
    direct: false,
    fare: null,
  };
}

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    raw: data,
  };
}

describe('saved journeys', () => {
  it('builds, saves, reloads, deduplicates, and removes journeys', () => {
    const storage = memoryStorage();
    const state = defaultPlannerState();
    state.from = place('Göttingen', 'de:03159:1600', 51.5368, 9.9261);
    state.to = place('Freiburg(Breisgau) Hbf', 'de:08311:6508', 47.9977, 7.8414);
    state.fare = 'regional';
    state.bikeMinutes = 15;
    state.carriage = true;

    const queryTime = new Date('2026-12-23T08:45:00Z');
    const entry = buildSavedJourney(sampleItinerary(), state, queryTime, 'cursor-1');
    assert.ok(entry);
    assert.deepEqual(entry.summary.lines, ['ICE 771', 'RE 7']);
    assert.equal(entry.cursor, 'cursor-1');
    assert.equal(entry.bikeMinutes, 15);
    assert.equal(entry.carriage, true);

    let list = upsertSavedJourney([], entry);
    assert.equal(list.length, 1);
    assert.equal(isJourneySaved(list, entry.id), true);

    // Upserting the same journey deduplicates rather than duplicating.
    list = upsertSavedJourney(list, { ...entry, savedAt: '2026-12-23T09:00:00.000Z' });
    assert.equal(list.length, 1);

    saveSavedJourneys(list, storage);
    const reloaded = loadSavedJourneys(storage);
    assert.deepEqual(reloaded, list);

    list = removeSavedJourney(reloaded, entry.id);
    assert.equal(list.length, 0);
    assert.equal(isJourneySaved(list, entry.id), false);
  });

  it('caps saved journeys at MAX_SAVED_JOURNEYS and drops malformed storage records', () => {
    const storage = memoryStorage();
    const state = defaultPlannerState();
    state.from = place('Hannover Hbf', 'de:1', 52.37, 9.73);
    state.to = place('Bremen Hbf', 'de:2', 53.08, 8.81);

    let list: SavedJourney[] = [];
    for (let i = 0; i < MAX_SAVED_JOURNEYS + 5; i++) {
      const start = new Date(Date.UTC(2026, 11, 23, 8, i)).toISOString();
      const end = new Date(Date.UTC(2026, 11, 23, 9, i)).toISOString();
      const entry = buildSavedJourney(sampleItinerary(start, end), state, new Date(start));
      assert.ok(entry);
      list = upsertSavedJourney(list, entry);
    }
    assert.equal(list.length, MAX_SAVED_JOURNEYS);

    storage.raw.set(
      SAVED_JOURNEYS_STORAGE_KEY,
      JSON.stringify([null, { id: 'bad' }, list[0], list[0]]),
    );
    const loaded = loadSavedJourneys(storage);
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].id, list[0].id);

    storage.raw.set(SAVED_JOURNEYS_STORAGE_KEY, '{not-json');
    assert.deepEqual(loadSavedJourneys(storage), []);
  });

  it('restores saved journeys in open mode (with cursor) and live mode (fresh departure time)', () => {
    const state = defaultPlannerState();
    state.from = place('Göttingen', 'de:03159:1600', 51.5368, 9.9261);
    state.to = place('Freiburg(Breisgau) Hbf', 'de:08311:6508', 47.9977, 7.8414);
    state.arriveBy = true;
    state.travelMode = 'compare';
    state.groups = new Set(['rail']);
    state.bikeMinutes = 20;
    state.carriage = false;

    const queryTime = new Date('2026-12-23T13:00:00Z');
    state.time = queryTime;
    const saved = buildSavedJourney(sampleItinerary(), state, queryTime, 'page-2');
    assert.ok(saved);

    const openState = defaultPlannerState();
    applySavedJourney(openState, saved, 'open');
    assert.equal(openState.from?.name, 'Göttingen');
    assert.equal(openState.to?.name, 'Freiburg(Breisgau) Hbf');
    assert.equal(openState.arriveBy, true);
    assert.equal(openState.travelMode, 'compare');
    assert.equal(openState.time?.toISOString(), queryTime.toISOString());
    assert.deepEqual([...openState.groups], ['rail']);
    assert.equal(openState.bikeMinutes, 20);
    assert.deepEqual(openState.sharedJourney, {
      time: queryTime,
      cursor: 'page-2',
      identity: saved.identity,
    });

    const liveState = defaultPlannerState();
    applySavedJourney(liveState, saved, 'live');
    assert.equal(liveState.arriveBy, false);
    assert.equal(liveState.travelMode, 'compare');
    assert.equal(liveState.time?.toISOString(), saved.summary.scheduledStart);
    assert.deepEqual(liveState.sharedJourney, {
      time: new Date(saved.summary.scheduledStart!),
      identity: saved.identity,
    });

    // When saved while delayed, live re-check still queries from the scheduled departure.
    const delayed = sampleItinerary('2026-12-23T09:05:00Z', '2026-12-23T13:10:00Z');
    delayed.legs[0].from.scheduled = new Date('2026-12-23T08:50:00Z');
    const savedDelayed = buildSavedJourney(delayed, state, queryTime);
    assert.ok(savedDelayed);
    const liveDelayed = defaultPlannerState();
    applySavedJourney(liveDelayed, savedDelayed, 'live');
    assert.equal(liveDelayed.time?.toISOString(), '2026-12-23T08:50:00.000Z');
  });

  it('keeps "Leave now" after reopening, while replaying the saved query time', () => {
    const state = defaultPlannerState();
    state.from = place('Map point', null, 52.1234567, 9.7654321);
    state.to = place('Bremen Hbf', 'de:2', 53.08, 8.81);
    const queryTime = new Date('2026-12-23T08:45:00Z');
    const saved = buildSavedJourney(sampleItinerary(), state, queryTime);
    assert.ok(saved);
    for (const mode of ['open', 'live'] as const) {
      const restored = defaultPlannerState();
      applySavedJourney(restored, saved, mode);
      assert.equal(restored.time, null);
      assert.ok(restored.sharedJourney && restored.sharedJourney !== 'legacy');
    }

    // A reload reads coordinates rounded from the URL; it is the same journey.
    state.from = place('Map point', null, 52.12346, 9.76543);
    assert.equal(buildSavedJourney(sampleItinerary(), state, queryTime)?.id, saved.id);
  });

  it('drops a record whose time zone would break rendering', () => {
    const storage = memoryStorage();
    const state = defaultPlannerState();
    state.from = place('Hannover Hbf', 'de:1', 52.37, 9.73);
    state.to = place('Bremen Hbf', 'de:2', 53.08, 8.81);
    const saved = buildSavedJourney(sampleItinerary(), state, new Date());
    assert.ok(saved);
    saveSavedJourneys([{ ...saved, summary: { ...saved.summary, startTz: 'Foo/Bar' } }], storage);
    assert.deepEqual(loadSavedJourneys(storage), []);
  });

  it('returns null when origin or destination is missing', () => {
    const state = defaultPlannerState();
    state.from = place('Göttingen', 'de:1', 51.5, 9.9);
    assert.equal(buildSavedJourney(sampleItinerary(), state, new Date()), null);
  });

  it('persists and restores bikeRoute options while defaulting older records cleanly', () => {
    const storage = memoryStorage();
    const state = defaultPlannerState();
    state.from = place('Hannover Hbf', null, 52.3767, 9.741);
    state.to = place('Herrenhäuser Gärten', null, 52.3912, 9.6982);
    state.travelMode = 'bike';
    state.bikeRoute = normalizeBikeRouteOptions({ preset: 'gravel', avoidHills: 'avoid' });

    const entry = buildSavedJourney(sampleItinerary(), state, new Date('2026-11-18T10:00:00Z'));
    assert.ok(entry);
    assert.deepEqual(entry.bikeRoute, state.bikeRoute);
    saveSavedJourneys([entry], storage);

    const [loaded] = loadSavedJourneys(storage);
    assert.deepEqual(loaded.bikeRoute, state.bikeRoute);

    const restored = defaultPlannerState();
    applySavedJourney(restored, loaded, 'open');
    assert.deepEqual(restored.bikeRoute, state.bikeRoute);

    // Older record without bikeRoute falls back to DEFAULT_BIKE_ROUTE_OPTIONS
    const legacy = { ...loaded };
    delete legacy.bikeRoute;
    applySavedJourney(restored, legacy, 'open');
    assert.deepEqual(restored.bikeRoute, DEFAULT_BIKE_ROUTE_OPTIONS);
  });
});
