import { test } from 'node:test';
import assert from 'node:assert/strict';
import { t } from './strings.ts';

test('planner explains departure delays with the estimated threshold and correct units', () => {
  const sentence = (minutes: number, openEnded = false) =>
    t().planDepartureDelay(minutes, openEnded).join('');
  assert.equal(sentence(44), 'About 10% of trains leave at least 44 minutes late.');
  assert.equal(sentence(1), 'About 10% of trains leave at least 1 minute late.');
  assert.equal(sentence(0), 'At least 90% of trains leave on time or early.');
  assert.equal(sentence(91, true), 'At least 10% of trains leave 91 minutes late or more.');
});

test('filter summary leads with Off so truncation cannot invert meaning', () => {
  const text = t().modesOff('S-Bahn, Metro, Tram, Frequent bus, Bus, Coach');
  assert.ok(text.startsWith('Off: '));
  assert.ok(text.includes('S-Bahn'));
  assert.ok(text.includes('Coach'));
});
