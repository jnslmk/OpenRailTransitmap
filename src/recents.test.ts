import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  clearRecents,
  formatRecentDay,
  loadRecentPlaces,
  loadRecentTrips,
  RECENT_PLACES_KEY,
  RECENT_TRIPS_KEY,
  recordRecentPlace,
  recordRecentTrip,
} from './recents.ts';
import type { Place } from './routing.ts';

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

const hannover: Place = {
  name: 'Hannover Hbf',
  lat: 52.3767,
  lon: 9.741,
  stopId: 'de_DELFI_de:03241:31',
  area: 'Hannover',
  kind: 'STOP',
};

const freiburg: Place = {
  name: 'Freiburg (Breisgau) Hbf',
  lat: 47.9977,
  lon: 7.8412,
  stopId: 'de_DELFI_de:08311:6507',
  area: 'Freiburg',
  kind: 'STOP',
};

describe('recents storage', () => {
  it('stores, deduplicates, caps, and clears recent places', () => {
    const store = memoryStorage();
    recordRecentPlace(hannover, 1000, store);
    recordRecentPlace(freiburg, 2000, store);
    // Re-recording Hannover moves it to the top without duplicating.
    recordRecentPlace({ ...hannover }, 3000, store);
    const list = loadRecentPlaces(store);
    assert.equal(list.length, 2);
    assert.equal(list[0].place.name, 'Hannover Hbf');
    assert.equal(list[0].at, 3000);
    assert.equal(list[1].place.name, 'Freiburg (Breisgau) Hbf');

    // Cap at 6 entries.
    for (let i = 0; i < 8; i++) {
      recordRecentPlace(
        {
          name: `Stop ${i}`,
          lat: 50 + i * 0.1,
          lon: 8 + i * 0.1,
          stopId: `stop-${i}`,
          area: '',
          kind: 'STOP',
        },
        4000 + i,
        store,
      );
    }
    assert.equal(loadRecentPlaces(store).length, 6);

    clearRecents(store);
    assert.deepEqual(loadRecentPlaces(store), []);
  });

  it('stores, deduplicates, and clears recent trips', () => {
    const store = memoryStorage();
    recordRecentTrip(
      { from: hannover, to: freiburg, bikeMinutes: 0, carriage: false },
      1000,
      store,
    );
    recordRecentTrip(
      { from: hannover, to: freiburg, bikeMinutes: 20, carriage: false },
      2000,
      store,
    );
    // Same trip with bikeMinutes: 0 moves to top instead of duplicating.
    recordRecentTrip(
      { from: hannover, to: freiburg, bikeMinutes: 0, carriage: false },
      3000,
      store,
    );

    const trips = loadRecentTrips(store);
    assert.equal(trips.length, 2);
    assert.equal(trips[0].bikeMinutes, 0);
    assert.equal(trips[0].at, 3000);
    assert.equal(trips[1].bikeMinutes, 20);

    clearRecents(store);
    assert.deepEqual(loadRecentTrips(store), []);
  });

  it('ignores corrupted storage entries', () => {
    const store = memoryStorage();
    store.setItem(RECENT_PLACES_KEY, '{not-json');
    store.setItem(RECENT_TRIPS_KEY, JSON.stringify([{ bad: true }]));
    assert.deepEqual(loadRecentPlaces(store), []);
    assert.deepEqual(loadRecentTrips(store), []);
  });

  it('formats relative days for recent trips', () => {
    const now = new Date(2026, 11, 23, 14, 0).getTime(); // Wed 23 Dec 2026
    const labels = { today: 'Today', yesterday: 'Yesterday' };
    assert.equal(formatRecentDay(new Date(2026, 11, 23, 9, 0).getTime(), labels, now), 'Today');
    assert.equal(
      formatRecentDay(new Date(2026, 11, 22, 18, 0).getTime(), labels, now),
      'Yesterday',
    );
    assert.equal(formatRecentDay(new Date(2026, 11, 18, 12, 0).getTime(), labels, now), 'Friday');
    assert.equal(formatRecentDay(new Date(2026, 11, 10, 12, 0).getTime(), labels, now), '10 Dec');
  });
});
