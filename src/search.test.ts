import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchingLines } from './search.ts';

test('spaced references find unspaced equivalents before partial matches', () => {
  const lines = ['RE 11', 'RE60', 'RE 1', 'RE17', 'RE 16', 'RE15', 'RE14', 'RE1'].map((ref) => ({
    ref,
    name: 'Hannover',
  }));
  assert.deepEqual(matchingLines(lines, ' re 60 '), [lines[1]]);
  assert.deepEqual(matchingLines(lines, 'RE1').slice(0, 2), [lines[2], lines[7]]);
  assert.deepEqual(matchingLines(lines, 'RE 1'), matchingLines(lines, 're1'));
  assert.equal(matchingLines(lines, 'Hannover').length, 8);
});
