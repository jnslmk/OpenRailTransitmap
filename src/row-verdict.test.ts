import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verdictText } from './planner.ts';

test('a past figure is said to be one when today differs', () => {
  const onTime = { kind: 'onTime', tone: 'good', percents: [81] } as const;
  const change = { kind: 'catch', tone: 'good', percents: [92] };
  assert.equal(verdictText({ ...onTime, percents: [81] }, false), '81% on time');
  assert.equal(verdictText({ ...onTime, percents: [81] }, true), 'usually 81% on time');
  assert.equal(verdictText(change as Parameters<typeof verdictText>[0], true), 'usually 92% catch');
});
