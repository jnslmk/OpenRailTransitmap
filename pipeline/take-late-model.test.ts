import { test } from 'node:test';
import assert from 'node:assert/strict';
import shipped from '../data/likely-late.json' with { type: 'json' };
import type { LateModel } from '../src/likely-late.ts';
import { choose, unusable } from './take-late-model.ts';

const model = shipped as unknown as LateModel;
const from = (version: string, more: Partial<LateModel> = {}) => ({ ...model, version, ...more });
const NOW = new Date('2027-01-05T06:00:00Z');

test('the published model is taken if it is as new and fits', () => {
  const [old, next] = [from('2026-12-23'), from('2027-01-03')];
  assert.deepEqual(choose(old, next, NOW), { model: next, warnings: [] });
  assert.equal(choose(next, old, NOW).model, next);
  assert.equal(choose(old, null, NOW).model, old);
});

test('a model of other inputs, or a broken one, is left where it is', () => {
  const old = from('2026-12-23');
  const other = from('2027-01-03', { inputs: [...model.inputs.slice(1), 'rain'] });
  const { model: taken, warnings } = choose(old, other, NOW);
  assert.equal(taken, old);
  assert.match(warnings[0], /trained on other inputs/);
  const [first, ...rest] = model.layers;
  const cutShort = [{ ...first, weights: first.weights.slice(0, 400) }, ...rest];
  assert.match(unusable(from('2027-01-03', { layers: cutShort }))!, /of a train/);
  assert.ok(unusable({} as LateModel));
  assert.equal(unusable(model), null);
});

test('an old model is worth a warning', () => {
  const { warnings } = choose(from('2026-12-01'), null, NOW);
  assert.match(warnings[0], /nothing for 35 days/);
});
