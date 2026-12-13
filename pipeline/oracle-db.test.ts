import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compareConnections,
  connectionMatches,
  deduplicateConnections,
  diagnoseWalkAndTransfers,
  formatDiffSection,
  isDbMetaStation,
  parseCliArgs,
  parseDbConnection,
  type OracleConnection,
  type OracleReport,
} from './oracle-db.ts';

test('parseDbConnection extracts legs, duration, transfers, and EUR price', () => {
  const conn = parseDbConnection({
    verbindung: {
      reiseDauer: 8700,
      umstiegeAnzahl: 1,
      verbindungsAbschnitte: [
        {
          typ: 'FAHRZEUG',
          produktGattung: 'ICE',
          mitteltext: 'ICE 652',
          abschnittsDauer: 2340,
          abgangsOrt: { name: 'Braunschweig Hbf' },
          ankunftsOrt: { name: 'Hannover Hbf' },
          abgangsDatum: '2026-12-14T09:58:00+01:00',
          ankunftsDatum: '2026-12-14T10:37:00+01:00',
        },
        {
          typ: 'FUSSWEG',
          abschnittsDauer: 480,
          abgangsOrt: { name: 'Hannover Hbf' },
          ankunftsOrt: { name: 'Hannover Hbf' },
          abgangsDatum: '2026-12-14T10:37:00+01:00',
          ankunftsDatum: '2026-12-14T10:45:00+01:00',
        },
        {
          typ: 'FAHRZEUG',
          produktGattung: 'EC_IC',
          mitteltext: 'IC 2432',
          abschnittsDauer: 5880,
          abgangsOrt: { name: 'Hannover Hbf' },
          ankunftsOrt: { name: 'Oldenburg(Oldb)Hbf' },
          abgangsDatum: '2026-12-14T10:45:00+01:00',
          ankunftsDatum: '2026-12-14T12:23:00+01:00',
        },
      ],
    },
    angebote: {
      preise: {
        istTeilpreis: false,
        gesamt: { ab: { waehrung: 'EUR', betrag: 43.99 } },
      },
    },
  });

  assert.ok(conn);
  assert.equal(conn.durationMin, 145);
  assert.equal(conn.transfers, 1);
  assert.deepEqual(conn.price, { amount: 43.99, currency: 'EUR', partial: false });
  assert.equal(conn.legs.length, 3);
  assert.equal(conn.legs[0].line, 'ICE 652');
  assert.equal(conn.legs[1].transit, false);
});

test('deduplicateConnections collapses tariff aliases keeping the best non-partial price', () => {
  const base: OracleConnection = {
    departure: '2026-12-14T09:17:00+01:00',
    arrival: '2026-12-14T12:23:00+01:00',
    durationMin: 186,
    transfers: 2,
    legs: [
      {
        transit: true,
        mode: 'REGIONAL',
        line: 'RE70',
        from: 'Braunschweig Hbf',
        to: 'Hannover Hbf',
        departure: '2026-12-14T09:17:00+01:00',
        arrival: '2026-12-14T10:00:00+01:00',
        durationMin: 43,
      },
    ],
    price: { amount: 35.0, currency: 'EUR', partial: true },
  };
  const better: OracleConnection = {
    ...base,
    price: { amount: 31.0, currency: 'EUR', partial: false },
  };

  const deduped = deduplicateConnections([base, better]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].price?.amount, 31.0);
  assert.equal(deduped[0].price?.partial, false);
});

test('isDbMetaStation distinguishes all-caps city meta-stations from concrete stations', () => {
  assert.equal(
    isDbMetaStation({ name: 'HAMBURG', id: '1', lat: 53.55, lon: 10.0, kind: 'ST' }),
    true,
  );
  assert.equal(
    isDbMetaStation({ name: 'FRANKFURT(MAIN)', id: '2', lat: 50.1, lon: 8.66, kind: 'ST' }),
    true,
  );
  assert.equal(
    isDbMetaStation({ name: 'Hamburg Hbf', id: '3', lat: 53.55, lon: 10.0, kind: 'ST' }),
    false,
  );
});

test('diagnoseWalkAndTransfers ignores normal platform transfers and flags real issues', () => {
  const normalTransfer: OracleConnection = {
    departure: '2026-12-14T09:58:00Z',
    arrival: '2026-12-14T12:23:00Z',
    durationMin: 145,
    transfers: 1,
    legs: [
      {
        transit: true,
        mode: 'HIGHSPEED_RAIL',
        line: 'ICE 652',
        from: 'Braunschweig Hbf',
        to: 'Hannover Hbf',
        departure: '2026-12-14T09:58:00Z',
        arrival: '2026-12-14T10:37:00Z',
        durationMin: 39,
      },
      {
        transit: false,
        mode: 'WALK',
        line: '',
        from: 'Hannover Hbf',
        to: 'Hannover Hbf',
        departure: '2026-12-14T10:37:00Z',
        arrival: '2026-12-14T10:42:00Z',
        durationMin: 5,
      },
      {
        transit: true,
        mode: 'LONG_DISTANCE',
        line: 'IC 2432',
        from: 'Hannover Hbf',
        to: 'Oldenburg Hbf',
        departure: '2026-12-14T10:45:00Z',
        arrival: '2026-12-14T12:23:00Z',
        durationMin: 98,
      },
    ],
    price: null,
  };
  assert.deepEqual(diagnoseWalkAndTransfers([normalTransfer]), []);

  const accessWalkAndTight: OracleConnection = {
    ...normalTransfer,
    legs: [
      {
        transit: false,
        mode: 'WALK',
        line: '',
        from: 'Hamburg Hbf',
        to: 'Hamburg ZOB',
        departure: '2026-12-14T09:38:00Z',
        arrival: '2026-12-14T09:44:00Z',
        durationMin: 6,
      },
      normalTransfer.legs[0],
      {
        ...normalTransfer.legs[2],
        departure: '2026-12-14T10:39:00Z', // 2 min gap
      },
    ],
  };
  const flags = diagnoseWalkAndTransfers([accessWalkAndTight]);
  assert.ok(flags.includes('ACCESS_EGRESS_WALK'));
  assert.ok(flags.includes('TIGHT_TRANSFER'));
});

test('connectionMatches and compareConnections score matching journeys accurately', () => {
  const dbConn: OracleConnection = {
    departure: '2026-12-14T09:58:00+01:00',
    arrival: '2026-12-14T12:23:00+01:00',
    durationMin: 145,
    transfers: 1,
    legs: [],
    price: { amount: 43.99, currency: 'EUR', partial: false },
  };
  const appConn: OracleConnection = {
    departure: '2026-12-14T08:58:00.000Z',
    arrival: '2026-12-14T11:23:00.000Z',
    durationMin: 145,
    transfers: 1,
    legs: [],
    price: null,
  };
  assert.equal(connectionMatches(dbConn, appConn), true);

  const cmp = compareConnections(
    { from: 'Braunschweig', to: 'Oldenburg' },
    '2026-12-14T09:00:00+01:00',
    false,
    {
      from: { name: 'Braunschweig Hbf', id: '1', lat: 52.252, lon: 10.54, kind: 'ST' },
      to: { name: 'Oldenburg(Oldb)Hbf', id: '2', lat: 53.144, lon: 8.222, kind: 'ST' },
      connections: [dbConn],
      error: null,
    },
    {
      from: { name: 'Braunschweig Hbf', id: 'a', lat: 52.252, lon: 10.54, kind: 'STOP' },
      to: { name: 'Oldenburg Hbf', id: 'b', lat: 53.144, lon: 8.222, kind: 'STOP' },
      connections: [appConn],
      error: null,
    },
  );
  assert.equal(cmp.metrics.fastestDeltaMin, 0);
  assert.equal(cmp.metrics.matchedDbConnections, 1);
  assert.deepEqual(cmp.metrics.flags, []);

  const report: OracleReport = {
    generatedAt: '2026-12-14T08:00:00Z',
    queryTime: '2026-12-14T09:00:00+01:00',
    regionalOnly: false,
    routes: [cmp],
  };
  assert.match(formatDiffSection(report, report), /Delta vs Previous Round/);
});

test('parseCliArgs handles --suite, --route, --regional-only, and --compare', () => {
  const opts = parseCliArgs([
    '--suite',
    'all',
    '--regional-only',
    '--compare',
    '.work/r1.json',
    '--time',
    '2026-12-14T09:00:00+01:00',
  ]);
  assert.equal(opts.routes.length, 12);
  assert.equal(opts.regionalOnly, true);
  assert.equal(opts.comparePath, '.work/r1.json');

  const custom = parseCliArgs(['--route', 'Halle -> Berlin']);
  assert.deepEqual(custom.routes, [{ from: 'Halle', to: 'Berlin' }]);
});
