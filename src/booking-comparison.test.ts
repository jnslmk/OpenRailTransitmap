import assert from 'node:assert/strict';
import test from 'node:test';
import { fareLeads, splitPrices, type BookingComparison } from './booking-comparison.ts';
import type { BookingPrice } from './booking-quotes.ts';

const capturedAt = new Date().toISOString();
const price = (
  cents: number,
  coverage: BookingPrice['coverage'],
  omission: BookingPrice['omission'] = 'unknown',
): BookingPrice => ({
  cents,
  coverage,
  capturedAt,
  omission,
  ...(coverage === 'full' ? { product: 'Sparpreis' } : {}),
});

test('split totals require two usable prices and inherit list coverage from either ticket', () => {
  assert.deepEqual(splitPrices([[price(1000, 'full')], [price(500, 'partial')]]), []);
  assert.deepEqual(splitPrices([[price(1000, 'list')], []]), []);
  const [both] = splitPrices([[price(1000, 'full')], [price(500, 'list')]]);
  assert.equal(both.coverage, 'list');
  assert.equal(both.cents, 1500);
});

test('only comparable full prices and sourced permission qualify a longer booking as a saving', () => {
  const option = { url: '', from: '', to: '', fromId: '', toId: '', departure: '' };
  const comparison: BookingComparison = {
    exact: [price(2600, 'full'), price(1800, 'list')],
    longer: [
      { option, prices: [price(800, 'full', 'prohibited')] },
      { option, prices: [price(1000, 'full')] },
      { option, prices: [price(1500, 'list')] },
      { option, prices: [price(2000, 'list')] },
      { option, prices: [price(2500, 'full', 'allowed')] },
    ],
    splits: [],
    incomplete: false,
  };
  assert.deepEqual(
    fareLeads(comparison).map(({ index, verified, difference }) => [index, verified, difference]),
    [
      [4, true, 100],
      [1, false, 1600],
      [2, false, 300],
    ],
  );
  comparison.exact = [{ ...price(2600, 'full'), capturedAt: '2026-01-01T00:00:00Z' }];
  assert.deepEqual(fareLeads(comparison), []);
});
