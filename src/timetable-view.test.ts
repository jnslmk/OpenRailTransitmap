import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickDeparture } from './timetable-view.ts';
import type { Run } from './timetable.ts';

const T0 = Date.parse('2026-12-15T07:00:00Z');
const min = (n: number) => T0 + n * 60000;
/** `A0 B4 C9`: a run calling at A at minute 0, B at 4 and C at 9. */
function run(id: string, spec: string): Run {
  const calls = spec.split(' ').map((c) => ({ stop: c[0], at: min(Number(c.slice(1))) }));
  return {
    id,
    train: null,
    calls: calls.map(({ stop, at }, i) => ({
      stop,
      arrive: i ? at : null,
      depart: i < calls.length - 1 ? at : null,
    })),
  };
}

test('a picked departure stays picked, even beside a coupled twin at the same minute', () => {
  const board = [
    { run: run('early', 'A-30 B-20'), at: min(-30) },
    { run: run('front', 'A0 B10'), at: min(0) },
    { run: run('rear', 'A0 C12'), at: min(0) },
    { run: run('late', 'A30 B40'), at: min(30) },
  ];
  const start = min(-120);
  const at = (i: number) => board[i].at - start;
  // Chosen by hand: the run itself, though it leaves with another.
  assert.equal(pickDeparture(board, { runId: 'rear', clock: at(2) }, start, 0), 2);
  // Kept across a change of stop where the run is missing: the nearest time.
  assert.equal(pickDeparture(board, { runId: 'gone', clock: at(3) - 60000 }, start, 0), 3);
  // Nothing chosen yet: the next to leave, or the last once the day is over.
  assert.equal(pickDeparture(board, { runId: null, clock: null }, start, at(1) - 1), 1);
  assert.equal(pickDeparture(board, { runId: null, clock: null }, start, at(3) + 1), 3);
});
