import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSelection, readState } from './state.ts';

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

test('bike carriage cannot be restored for a walking journey', () => {
  assert.equal(restored('?bike=0&carry=1').plan.carriage, false);
  assert.equal(restored('?bike=90&carry=1').plan.carriage, true);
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
