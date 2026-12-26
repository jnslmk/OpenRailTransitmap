import assert from 'node:assert/strict';
import { test } from 'node:test';

import cases from './fixtures/likely-late-cases.json' with { type: 'json' };
import shipped from '../data/likely-late.json' with { type: 'json' };
import { lateLineKey, predictLate, type LateInput, type LateModel } from './likely-late.ts';

const model = shipped as unknown as LateModel;

const train = (over: Partial<LateInput> = {}): LateInput => ({
  category: 'regional',
  line: 'X2|RB47',
  eva: 8002083,
  lead: 25,
  hour: 11,
  day: 'weekday',
  shown: 0,
  ends: false,
  ride: 40,
  here: [],
  around: [],
  ...over,
});
const chance = (over: Partial<LateInput>) => predictLate(model, train(over))!.chance;

test('gives the answers of the model it was exported from', () => {
  assert.ok(cases.length >= 30);
  for (const { input, basis, chance, expected } of cases) {
    const got = predictLate(model, input as LateInput);
    assert.ok(got);
    assert.equal(got.basis, basis);
    assert.ok(Math.abs(got.chance - chance) < 1e-3, `${got.chance} is not ${chance}`);
    assert.ok(Math.abs(got.expected - expected) < 1e-2, `${got.expected} is not ${expected}`);
  }
});

test('a train seen late a few stops back is likelier to be late, though DB says on time', () => {
  const punctual = chance({ seen: { delay: 0, run: 25 } });
  const late = chance({ seen: { delay: 9, run: 25 } });
  assert.ok(late > 2 * punctual, `${late} against ${punctual}`);
});

test('an incoming train that arrives after the planned departure makes the return trip late', () => {
  const incoming = { gap: 9, arrived: false };
  const punctual = chance({ ride: 0, incoming: { ...incoming, delay: 0 } });
  const late = chance({ ride: 0, incoming: { ...incoming, delay: 16 } });
  assert.ok(late > 3 * punctual, `${late} against ${punctual}`);
});

test('late trains just before raise the chance, and silence is not taken for punctuality', () => {
  assert.ok(chance({ here: [12, 9, 15] }) > chance({ here: [0, 0, 0] }));
  assert.notEqual(chance({ shown: null }), chance({ shown: 0 }));
});

test('how long a train has been going says nothing once it was seen, as in training', () => {
  const seen = { delay: 4, run: 12 };
  assert.equal(chance({ seen, ride: 5 }), chance({ seen, ride: 90 }));
  assert.notEqual(chance({ ride: 5 }), chance({ ride: 90 }));
});

test('names a line the way the history does', () => {
  assert.equal(lateLineKey('800337', 'S', 'S1'), '800337|S1');
  assert.equal(lateLineKey('800337', 'S', '1'), '800337|S1');
  assert.equal(lateLineKey('AS', 'AS', '10'), 'AS|10');
  assert.equal(lateLineKey('80', 'ICE', null), '80|ICE');
});

test('an unknown line falls back to the national average and says so', () => {
  const got = predictLate(model, train({ line: 'nobody|RB999' }));
  assert.equal(got?.cases, 0);
  assert.ok(got.chance > 0 && got.chance < 1);
  assert.equal(predictLate(model, train({ line: 'toString' }))?.cases, 0);
});

test('takes a delay DB does not pass on more seriously where it tends to last', () => {
  // DB says on time, the train was 8 late: S-Bahn Hamburg rarely recovers, S-Bahn München often does.
  const behind = (line: string) =>
    chance({ category: 'sbahn', line, seen: { delay: 8, run: 25 } }) /
    chance({ category: 'sbahn', line, seen: { delay: 0, run: 25 } });
  assert.ok(behind('0S|new') > behind('800725|new'));
});

test('follows the last weeks by operator and line, each on its own', () => {
  const { late, cases, vector } = model.lines['X2|RB47'];
  const line = { late, cases, vector };
  const operator = { vector: model.operators.X2.vector };
  const logit = (shifts: { operator?: number[]; line?: number[] }, input?: Partial<LateInput>) => {
    const changed = {
      ...model,
      operators: { X2: { ...operator, shift: shifts.operator } },
      lines: { 'X2|RB47': { ...line, shift: shifts.line } },
    };
    const p = predictLate(changed, train(input))!.chance;
    return Math.log(p / (1 - p));
  };
  const near = (got: number, expected: number) => assert.ok(Math.abs(got - expected) < 1e-9);
  const usual = logit({});
  near(logit({ operator: [1, 0, 0, 0] }), usual + 1);
  near(logit({ line: [1, 0, 0, 0] }), usual + 1);
  near(logit({ operator: [1, 0, 0, 0], line: [1, 0, 0, 0] }), usual + 2);
  // The second weight is for trains DB already shows as late.
  near(logit({ line: [0, 1, 0, 0] }), usual);
  near(logit({ line: [0, 1, 0, 0] }, { shown: 9 }), logit({}, { shown: 9 }) + 1);
  // The third is for a delay of the train that DB does not pass on: here 5 minutes.
  const seen = { delay: 5, run: 25 };
  near(logit({ line: [0, 0, 1, 0] }, { seen }), logit({}, { seen }) + 1);
});

test('expects more delay in the evening rush than on a Sunday morning', () => {
  const late = (over: Partial<LateInput>) => chance({ category: 'sbahn', line: '0S|new', ...over });
  assert.ok(late({ hour: 17 }) > late({ hour: 8, day: 'sunday' }));
});

test('stays silent outside the hour it was fitted for', () => {
  assert.equal(predictLate(model, train({ lead: 4 })), null);
  assert.equal(predictLate(model, train({ lead: 61 })), null);
  assert.equal(predictLate(model, train({ lead: Number.NaN })), null);
});

test('refuses a model trained on other inputs', () => {
  const [first, second, ...rest] = model.inputs;
  const swapped = { ...model, inputs: [second, first, ...rest] };
  assert.throws(() => predictLate(swapped, train()), /other inputs/);
  assert.throws(() => predictLate({ ...model, inputs: rest }, train()), /other inputs/);
});
