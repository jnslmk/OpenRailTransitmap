import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { collapsedSlots, type SlotMember } from './lib/collapsed-slots.ts';

test('collapses long-distance members into one centred slot while keeping other modes', () => {
  const members: SlotMember[] = [
    { id: 'ice', mode: 'longdistance' },
    { id: 'ic', mode: 'longdistance' },
    { id: 'ec', mode: 'longdistance' },
    { id: 're', mode: 'regional' },
    { id: 's', mode: 'suburban' },
  ];
  assert.deepEqual(
    [...collapsedSlots(members)],
    [
      ['re', -1],
      ['ice', 0],
      ['ic', 0],
      ['ec', 0],
      ['s', 1],
    ],
  );
  // The shared slot is in the middle of the others, wherever the lines stood.
  assert.deepEqual(
    [...collapsedSlots([members[3], members[4], members[0], members[1], members[2]])],
    [
      ['re', -1],
      ['ice', 0],
      ['ic', 0],
      ['ec', 0],
      ['s', 1],
    ],
  );
  // Filtering below the threshold restores the individual slots.
  assert.deepEqual(
    [...collapsedSlots(members.slice(1))],
    [
      ['ic', -1.5],
      ['ec', -0.5],
      ['re', 0.5],
      ['s', 1.5],
    ],
  );
  assert.deepEqual(
    [...collapsedSlots(members.slice(3))],
    [
      ['re', -0.5],
      ['s', 0.5],
    ],
  );
  assert.equal(collapsedSlots([]).size, 0);
});
