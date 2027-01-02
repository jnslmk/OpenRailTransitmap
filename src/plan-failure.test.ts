import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveDataError, request } from './live.ts';
import { isRetryablePlanFailure, planFailure } from './plan-failure.ts';
import { t } from './strings.ts';

/** What the planner makes of a request answered by `fetcher`. */
async function failureOf(fetcher: () => Promise<Response>, online = true) {
  const real = globalThis.fetch;
  globalThis.fetch = fetcher;
  try {
    await request('/plan', {}, new AbortController().signal);
  } catch (err) {
    return planFailure(err, online);
  } finally {
    globalThis.fetch = real;
  }
  throw new Error('the request did not fail');
}
const answers =
  (status: number, body = '') =>
  () =>
    Promise.resolve(new Response(body, { status }));
const lost = () => Promise.reject(new TypeError('Failed to fetch'));

test('tells offline, unreachable, rate limiting and a failing service apart', async () => {
  assert.deepEqual(await failureOf(lost, false), { kind: 'offline' });
  assert.deepEqual(await failureOf(lost), { kind: 'unreachable' });
  assert.deepEqual(await failureOf(answers(429)), { kind: 'rate-limit' });
  assert.deepEqual(await failureOf(answers(503)), { kind: 'server' });
  assert.deepEqual(await failureOf(answers(400, '{"error":"nope"}')), { kind: 'other' });
  assert.deepEqual(await failureOf(answers(200, '<html>')), { kind: 'other' });
  assert.deepEqual(planFailure(new TypeError('a defect'), false), { kind: 'other' });
  assert.deepEqual(planFailure(new LiveDataError('x', 'rate-limit'), false), {
    kind: 'rate-limit',
  });
});

test('names the days with a timetable when the chosen time is outside them', async () => {
  // As Transitous answered on 2026-12-23.
  const body = JSON.stringify({
    error:
      'query time 2027-09-01 10:00 is outside of loaded timetable window [2026-11-22 00:00, 2027-03-13 00:00[',
  });
  const failure = await failureOf(answers(400, body));
  assert.deepEqual(failure, { kind: 'out-of-range', from: '2026-11-22', to: '2027-03-12' });
  assert.match(t().planFailure(failure), /from 22 Nov 2026 to 12 Mar 2027\.$/);
});

test('maps bike-routing distance, coverage, and timeout failures with honest retryability', () => {
  const tooFar = planFailure(new LiveDataError('too far', 'too-far', undefined, 150), true);
  assert.deepEqual(tooFar, { kind: 'too-far', maxDistanceKm: 150 });
  assert.equal(isRetryablePlanFailure(tooFar), false);
  assert.match(t().planFailure(tooFar), /150 km/);

  const outside = planFailure(new LiveDataError('outside', 'out-of-coverage'), true);
  assert.deepEqual(outside, { kind: 'out-of-coverage' });
  assert.equal(isRetryablePlanFailure(outside), false);
  assert.match(t().planFailure(outside), /not available for this area/i);

  const timeout = planFailure(new LiveDataError('slow', 'timeout'), true);
  assert.deepEqual(timeout, { kind: 'timeout' });
  assert.equal(isRetryablePlanFailure(timeout), true);
  assert.match(t().planFailure(timeout), /took too long/i);
});
