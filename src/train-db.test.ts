import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { setNearbyStations } from './iris.ts';
import { askAboutTrain, labelNumber } from './train-db.ts';
import type { TrainPosition } from './train-positions.ts';

afterEach(() => setNearbyStations(() => Promise.resolve([])));

const train = (more: Partial<TrainPosition> = {}): TrainPosition => ({
  id: 't',
  kind: 'point',
  at: [9.5, 52],
  label: 'RB38 (14438)',
  mode: 'regional',
  realTime: true,
  fromStop: { at: [9.2, 52] },
  toStop: { at: [9.7, 52] },
  from: 'Astadt',
  to: 'Bdorf',
  nextTime: Date.parse('2026-12-23T17:20:00Z'),
  nextPlanned: Date.parse('2026-12-23T17:17:00Z'),
  beyond: 'Astadt',
  ...more,
});

test('a label gives the number of the train, not of its line', () => {
  const number = (label: string, mode: TrainPosition['mode']) => labelNumber({ label, mode });
  assert.equal(number('RB38 (14438)', 'regional'), '14438');
  assert.equal(number('RE60', 'regional'), null);
  assert.equal(number('RE 60', 'regional'), null);
  assert.equal(number('ICE 570', 'longdistance'), '570');
  assert.equal(number('IC56 (52032)', 'longdistance'), '52032');
  assert.equal(number('IC56', 'longdistance'), null);
});

test('DB is asked about the stop ahead, or the one a train waits at', async (context) => {
  setNearbyStations((lon) =>
    Promise.resolve([
      lon === 9.7 ? { eva: '8000701', name: 'Bdorf' } : { eva: '8000702', name: 'Astadt' },
    ]),
  );
  context.mock.method(globalThis, 'fetch', (url: string) => {
    const b = url.includes('8000701');
    const body = url.includes('/station/')
      ? `<stations><station name="${b ? 'Bdorf' : 'Astadt'}" eva="${b ? 8000701 : 8000702}"/></stations>`
      : url.includes('/plan/')
        ? b
          ? '<timetable><s id="r-1-2"><tl c="RB" n="14438"/><ar pt="2612231817" pp="4" l="RB38" ppth="Astadt"/></s></timetable>'
          : '<timetable><s id="r-1-1"><tl c="RB" n="14438"/><dp pt="2612231817" pp="1" l="RB38" ppth="Bdorf"/></s></timetable>'
        : b
          ? '<timetable><s id="r-1-2" eva="1"><ar ct="2612231823" cp="7"><m id="1" t="d" c="34" ts="1"/></ar></s></timetable>'
          : '<timetable><s id="r-1-1" eva="1"><dp cs="c"/></s></timetable>';
    return Promise.resolve(new Response(body));
  });
  assert.deepEqual(await askAboutTrain(train()), {
    cancelled: false,
    expected: Date.parse('2026-12-23T17:23:00Z'),
    late: 6,
    platform: '7',
    platformWas: '4',
    notes: ['34'],
  });
  const waiting = await askAboutTrain(
    train({ kind: 'dwell', fromStop: { at: [9.2, 52] }, to: 'Astadt', beyond: 'Bdorf' }),
  );
  assert.deepEqual([waiting?.cancelled, waiting?.expected], [true, null]);
  // Without a number the way decides, by the map's name where the feed has its own.
  const unnamed = await askAboutTrain(train({ label: 'RB38', beyond: 'A-Stadt West' }));
  assert.equal(unnamed?.platform, '7');
  assert.equal(await askAboutTrain(train({ label: 'RB38 (999)' })), null);
  assert.equal(await askAboutTrain(train({ mode: 'tram' })), null);
});
