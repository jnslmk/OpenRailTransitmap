import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { collapsedSlots, type SlotMember } from './lib/collapsed-slots.ts';

const re: SlotMember = { id: 're', mode: 'regional' };
const s1: SlotMember = { id: 's1', mode: 'suburban' };
const s2: SlotMember = { id: 's2', mode: 'suburban' };
const ld: SlotMember[] = ['ice', 'ic', 'ec'].map((id) => ({ id, mode: 'longdistance' }));

test('compacts the long-distance block without moving local lines across it', () => {
  assert.deepEqual(
    [...collapsedSlots([re, ...ld, s1])],
    [
      ['re', -1],
      ['ice', 0],
      ['ic', 0],
      ['ec', 0],
      ['s1', 1],
    ],
  );
  assert.deepEqual(
    [...collapsedSlots([...ld, s1, s2])],
    [
      ['ice', -1],
      ['ic', -1],
      ['ec', -1],
      ['s1', 0],
      ['s2', 1],
    ],
  );
  assert.deepEqual(
    [...collapsedSlots([s2, s1, ...ld])],
    [
      ['s2', -1],
      ['s1', 0],
      ['ice', 1],
      ['ic', 1],
      ['ec', 1],
    ],
  );
});

test('keeps individual slots in physical order below the collapse threshold', () => {
  assert.deepEqual(
    [...collapsedSlots([re, ...ld.slice(1), s1])],
    [
      ['re', -1.5],
      ['ic', -0.5],
      ['ec', 0.5],
      ['s1', 1.5],
    ],
  );
  assert.equal(collapsedSlots([]).size, 0);
});
