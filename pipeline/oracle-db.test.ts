import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpsRequest, type Agent } from 'node:https';
import { createServer } from 'node:net';
import { createDbAgent } from '../shared/db-vendo.ts';
import {
  compareConnections,
  connectionDominates,
  connectionMatches,
  deduplicateConnections,
  diagnoseWalkAndTransfers,
  filterConnectionsFromQueryTime,
  formatDiffSection,
  isDbMetaStation,
  parseCliArgs,
  parseDbConnection,
  type OracleConnection,
  type OracleReport,
} from './oracle-db.ts';

function parseClientHelloGroups(buf: Buffer): number[] {
  if (buf[0] !== 0x16 || buf[5] !== 0x01) return [];
  let p = 9 + 2 + 32;
  p += 1 + buf[p];
  p += 2 + buf.readUInt16BE(p);
  p += 1 + buf[p];
  const extensionsEnd = p + 2 + buf.readUInt16BE(p);
  p += 2;
  while (p + 4 <= extensionsEnd) {
    const type = buf.readUInt16BE(p);
    const len = buf.readUInt16BE(p + 2);
    p += 4;
    if (type === 10) {
      const groups: number[] = [];
      const end = p + len;
      for (let q = p + 2; q + 2 <= end; q += 2) groups.push(buf.readUInt16BE(q));
      return groups;
    }
    p += len;
  }
  return [];
}

function captureClientHelloGroups(agent: Agent): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => {
      socket.once('data', (data) => {
        server.close();
        socket.destroy();
        resolve(parseClientHelloGroups(Buffer.isBuffer(data) ? data : Buffer.from(data)));
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      const req = httpsRequest(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          agent,
          rejectUnauthorized: false,
          headers: { 'Content-Length': 0 },
        },
        () => {},
      );
      req.on('error', () => {});
      req.end();
    });
  });
}

test('DB TLS agent sends a non-default supported_groups order', async () => {
  const agent = createDbAgent();
  try {
    const groups = await captureClientHelloGroups(agent);
    // P-256, P-384, X25519: DB's edge blocks Node's default group order.
    assert.deepEqual(groups, [23, 24, 29]);
  } finally {
    agent.destroy();
  }
});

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

  // A walk/transfer quirk far outside the top-6 comparison window (e.g. slot #7+)
  // should not pollute flags for an otherwise clean corridor.
  const lateDetour: OracleConnection = {
    ...appConn,
    legs: [
      {
        transit: true,
        mode: 'REGIONAL_RAIL',
        line: 'RE3',
        from: 'Frankfurt Hbf',
        to: 'Frankfurt Flughafen Regionalbahnhof',
        departure: '2026-12-14T10:54:00Z',
        arrival: '2026-12-14T11:05:00Z',
        durationMin: 11,
      },
      {
        transit: false,
        mode: 'WALK',
        line: '',
        from: 'Frankfurt Flughafen Regionalbahnhof',
        to: 'Frankfurt Flughafen Fernbahnhof',
        departure: '2026-12-14T11:05:00Z',
        arrival: '2026-12-14T11:15:00Z',
        durationMin: 10,
      },
      {
        transit: true,
        mode: 'HIGHSPEED_RAIL',
        line: 'ICE 225',
        from: 'Frankfurt Flughafen Fernbahnhof',
        to: 'Stuttgart Hbf',
        departure: '2026-12-14T11:20:00Z',
        arrival: '2026-12-14T12:34:00Z',
        durationMin: 74,
      },
    ],
  };
  const cmpWindowed = compareConnections(
    { from: 'Frankfurt', to: 'Stuttgart' },
    '2026-12-14T09:00:00+01:00',
    false,
    {
      from: { name: 'Frankfurt(Main)Hbf', id: '1', lat: 50.107, lon: 8.663, kind: 'ST' },
      to: { name: 'Stuttgart Hbf', id: '2', lat: 48.784, lon: 9.182, kind: 'ST' },
      connections: [dbConn],
      error: null,
    },
    {
      from: { name: 'Frankfurt (M) Hbf', id: 'a', lat: 50.107, lon: 8.663, kind: 'STOP' },
      to: { name: 'Stuttgart Hbf', id: 'b', lat: 48.784, lon: 9.182, kind: 'STOP' },
      connections: [appConn, appConn, appConn, appConn, appConn, appConn, lateDetour],
      error: null,
    },
  );
  assert.deepEqual(cmpWindowed.metrics.flags, []);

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
  assert.equal(opts.routes.length, 28);
  assert.equal(opts.regionalOnly, true);
  assert.equal(opts.comparePath, '.work/r1.json');

  const germany = parseCliArgs(['--suite', 'germany']);
  assert.equal(germany.routes.length, 16);

  const custom = parseCliArgs(['--route', 'Halle -> Berlin']);
  assert.deepEqual(custom.routes, [{ from: 'Halle', to: 'Berlin' }]);
});

test('filterConnectionsFromQueryTime drops pre-queryTime departures and keeps at/after', () => {
  const mk = (departure: string): OracleConnection => ({
    departure,
    arrival: '2026-12-14T11:00:00+01:00',
    durationMin: 120,
    transfers: 0,
    legs: [],
    price: null,
  });

  const before = mk('2026-12-14T08:58:00+01:00');
  const exact = mk('2026-12-14T09:00:00+01:00');
  const after = mk('2026-12-14T09:15:00+01:00');
  const invalid = mk('not-a-timestamp');

  const filtered = filterConnectionsFromQueryTime(
    [before, exact, after, invalid],
    '2026-12-14T09:00:00+01:00',
  );
  assert.deepEqual(
    filtered.map((c) => c.departure),
    [exact.departure, after.departure, invalid.departure],
  );
});

test('connectionDominates and connectionMatches accept Pareto-dominating app connections', () => {
  const mk = (departure: string, arrival: string, transfers: number): OracleConnection => ({
    departure,
    arrival,
    durationMin: Math.round((new Date(arrival).getTime() - new Date(departure).getTime()) / 60000),
    transfers,
    legs: [],
    price: null,
  });

  // DB slower option: 09:21–13:41 with 1 transfer
  const dbSlow = mk('2026-12-14T09:21:00+01:00', '2026-12-14T13:41:00+01:00', 1);
  // App faster option: 09:55–13:15 with 1 transfer (departs later, arrives earlier, <= transfers)
  const appDominating = mk('2026-12-14T09:55:00+01:00', '2026-12-14T13:15:00+01:00', 1);
  assert.equal(connectionDominates(appDominating, dbSlow), true);
  assert.equal(connectionMatches(dbSlow, appDominating), true);

  // Same departure, faster arrival, fewer transfers (e.g. direct vs 1-chg)
  const db1Chg = mk('2026-12-14T09:28:00+01:00', '2026-12-14T15:06:00+01:00', 1);
  const appDirect = mk('2026-12-14T09:28:00+01:00', '2026-12-14T14:05:00+01:00', 0);
  assert.equal(connectionDominates(appDirect, db1Chg), true);
  assert.equal(connectionMatches(db1Chg, appDirect), true);

  // App arrives later -> does NOT dominate or match
  const appLaterArr = mk('2026-12-14T09:55:00+01:00', '2026-12-14T13:50:00+01:00', 1);
  assert.equal(connectionDominates(appLaterArr, dbSlow), false);
  assert.equal(connectionMatches(dbSlow, appLaterArr), false);

  // App departs earlier (outside 5m window) -> does NOT dominate or match
  const appEarlierDep = mk('2026-12-14T09:10:00+01:00', '2026-12-14T13:15:00+01:00', 1);
  assert.equal(connectionDominates(appEarlierDep, dbSlow), false);
  assert.equal(connectionMatches(dbSlow, appEarlierDep), false);

  // App needs more transfers -> does NOT dominate or match
  const appMoreTransfers = mk('2026-12-14T09:55:00+01:00', '2026-12-14T13:15:00+01:00', 2);
  assert.equal(connectionDominates(appMoreTransfers, dbSlow), false);
  assert.equal(connectionMatches(dbSlow, appMoreTransfers), false);
});

test('diagnoseWalkAndTransfers normalizes Hauptbahnhof/Hbf aliases while flagging genuine walks', () => {
  const transitLeg = {
    transit: true,
    mode: 'REGIONAL_FAST_RAIL',
    line: 'RE 3',
    from: 'München Hbf',
    to: 'Passau Hbf',
    departure: '2026-12-14T09:24:00Z',
    arrival: '2026-12-14T11:45:00Z',
    durationMin: 141,
  };

  // Intra-station alias walk at origin should NOT be flagged
  const intraStationAccess: OracleConnection = {
    departure: '2026-12-14T09:19:00Z',
    arrival: '2026-12-14T11:45:00Z',
    durationMin: 146,
    transfers: 0,
    legs: [
      {
        transit: false,
        mode: 'WALK',
        line: '',
        from: 'München Hauptbahnhof',
        to: 'München Hbf',
        departure: '2026-12-14T09:19:00Z',
        arrival: '2026-12-14T09:24:00Z',
        durationMin: 5,
      },
      transitLeg,
    ],
    price: null,
  };
  assert.deepEqual(diagnoseWalkAndTransfers([intraStationAccess]), []);

  // Intra-station alias transfer walk (>= 8m) should NOT be flagged as CROSS_STATION_WALK
  const intraStationTransfer: OracleConnection = {
    departure: '2026-12-14T08:00:00Z',
    arrival: '2026-12-14T11:45:00Z',
    durationMin: 225,
    transfers: 1,
    legs: [
      {
        ...transitLeg,
        from: 'Augsburg Hbf',
        to: 'München Hauptbahnhof',
        departure: '2026-12-14T08:00:00Z',
        arrival: '2026-12-14T09:10:00Z',
        durationMin: 70,
      },
      {
        transit: false,
        mode: 'WALK',
        line: '',
        from: 'München Hauptbahnhof',
        to: 'München Hbf',
        departure: '2026-12-14T09:10:00Z',
        arrival: '2026-12-14T09:19:00Z',
        durationMin: 9,
      },
      transitLeg,
    ],
    price: null,
  };
  assert.deepEqual(diagnoseWalkAndTransfers([intraStationTransfer]), []);

  // Genuine access walk to a different station MUST remain flagged
  for (const [from, to] of [
    ['Hamburg Hauptbahnhof', 'Hamburg central bus station'],
    ['Trier, Hauptbahnhof', 'Trier, Balduinsbrunnen/Hbf'],
    ['Konstanz Hafen', 'Konstanz Bahnhof'],
  ]) {
    const genuineAccess: OracleConnection = {
      departure: '2026-12-14T09:18:00Z',
      arrival: '2026-12-14T11:45:00Z',
      durationMin: 147,
      transfers: 0,
      legs: [
        {
          transit: false,
          mode: 'WALK',
          line: '',
          from,
          to,
          departure: '2026-12-14T09:18:00Z',
          arrival: '2026-12-14T09:24:00Z',
          durationMin: 6,
        },
        transitLeg,
      ],
      price: null,
    };
    assert.ok(
      diagnoseWalkAndTransfers([genuineAccess]).includes('ACCESS_EGRESS_WALK'),
      `expected ACCESS_EGRESS_WALK for ${from} -> ${to}`,
    );
  }
});
