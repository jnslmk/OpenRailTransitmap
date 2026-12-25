import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBusNetwork,
  BUS_TRUNK_MIN_TRIPS,
  candidateWednesdays,
  type TableReader,
} from './bus.ts';
import type { Bbox } from './coach.ts';

function makeMemoryReader(tables: Record<string, string[]>): TableReader {
  return (member, onLine, optional = false) => {
    const rows = tables[member];
    if (!rows) {
      if (optional) return Promise.resolve();
      return Promise.reject(new Error(`missing table ${member}`));
    }
    for (const row of rows) onLine(row);
    return Promise.resolve();
  };
}

const NDS_BBOX: Bbox = [6.35, 51.29, 11.6, 54.2];

test('candidateWednesdays returns Wednesdays in the 35-day window', () => {
  const weds = candidateWednesdays('20261219');
  assert.deepEqual(weds, ['20261223', '20261230', '20270106', '20270113', '20270120']);
});

test('buildBusNetwork picks busiest Wednesday, classifies tiers, derives names, and splits >10 km gaps', async () => {
  const trips: string[] = ['route_id,service_id,trip_id,shape_id'];
  // Route R_TRUNK: 50 trips on normal Wednesday (20270113 via SVC_SCHOOL), 10 on holiday (20261230)
  for (let i = 0; i < 40; i++) trips.push(`R_TRUNK,SVC_SCHOOL,t_tr_a_${i},SH_TRUNK_A`);
  for (let i = 0; i < 10; i++) trips.push(`R_TRUNK,SVC_SCHOOL,t_tr_b_${i},SH_TRUNK_B`);
  for (let i = 0; i < 10; i++) trips.push(`R_TRUNK,SVC_HOLIDAY,t_tr_h_${i},SH_TRUNK_A`);
  // Route R_LOCAL: 6 trips on normal Wednesday -> bus tier
  for (let i = 0; i < 6; i++) trips.push(`R_LOCAL,SVC_SCHOOL,t_loc_${i},SH_LOCAL`);
  // Route R_SCHOOL: 2 trips -> dropped (< 4)
  trips.push('R_SCHOOL,SVC_SCHOOL,t_sch_0,SH_LOCAL');
  trips.push('R_SCHOOL,SVC_SCHOOL,t_sch_1,SH_LOCAL');
  // Route R_TRAM: route_type=0 -> ignored by bus pipeline
  for (let i = 0; i < 60; i++) trips.push(`R_TRAM,SVC_SCHOOL,t_tram_${i},SH_TRUNK_A`);

  const reader = makeMemoryReader({
    'agency.txt': ['agency_id,agency_name', 'AG1,ÜSTRA'],
    'routes.txt': [
      'route_id,agency_id,route_short_name,route_long_name,route_type,route_color',
      'R_TRUNK,AG1,100,,3,',
      'R_LOCAL,AG1,500,,700,',
      'R_SCHOOL,AG1,999,,3,',
      'R_TRAM,AG1,1,,0,',
    ],
    'calendar.txt': [
      'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date',
      'SVC_SCHOOL,1,1,1,1,1,0,0,20261219,20270120',
      'SVC_HOLIDAY,0,0,1,0,0,0,0,20261219,20270120',
    ],
    'calendar_dates.txt': [
      'service_id,date,exception_type',
      // Remove SVC_SCHOOL on 20261223, 20261230, 20270106 so 20270113 is busiest
      'SVC_SCHOOL,20261223,2',
      'SVC_SCHOOL,20261230,2',
      'SVC_SCHOOL,20270106,2',
    ],
    'trips.txt': trips,
    'stops.txt': [
      'stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station',
      'P1,Hannover Kröpcke,52.3745,9.7385,1,',
      'P2,Hannover Linden,52.3690,9.7120,1,',
      'P3,Hannover Ricklingen,52.3450,9.7210,1,',
      'S1a,Hannover Kröpcke Steig A,52.3745,9.7386,0,P1',
      'S2a,Hannover Linden Steig 1,52.3690,9.7121,0,P2',
      'S3a,Hannover Ricklingen Steig 1,52.3450,9.7211,0,P3',
    ],
    'stop_times.txt': [
      'trip_id,arrival_time,departure_time,stop_id,stop_sequence',
      't_tr_a_0,08:00:00,08:00:00,S1a,1',
      't_tr_a_0,08:05:00,08:05:00,S2a,2',
      't_tr_a_0,08:12:00,08:12:00,S3a,3',
      // Reverse direction for SH_TRUNK_B (endpoints reversed -> kept as 2nd shape)
      't_tr_b_0,08:20:00,08:20:00,S3a,1',
      't_tr_b_0,08:27:00,08:27:00,S1a,2',
      // Loop route for R_LOCAL (quoted IDs exercise the CSV fast-path guard)
      '"t_loc_0",09:00:00,09:00:00,S1a,1',
      '"t_loc_0",09:10:00,09:10:00,S2a,2',
      '"t_loc_0",09:20:00,09:20:00,S1a,3',
    ],
    'shapes.txt': [
      'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence',
      // SH_TRUNK_A has a >10 km jump in the middle -> must split into 2 parts
      'SH_TRUNK_A,52.3745,9.7385,1',
      'SH_TRUNK_A,52.3690,9.7120,2',
      'SH_TRUNK_A,52.5200,9.7120,3',
      'SH_TRUNK_A,52.5250,9.7200,4',
      // SH_TRUNK_B
      'SH_TRUNK_B,52.3450,9.7210,1',
      'SH_TRUNK_B,52.3745,9.7385,2',
      // SH_LOCAL (quoted shape_id exercises the CSV fast-path guard)
      '"SH_LOCAL",52.3745,9.7385,1',
      '"SH_LOCAL",52.3690,9.7120,2',
    ],
  });

  const features: {
    geometry: { type: string; coordinates: unknown[] };
    properties: Record<string, unknown>;
  }[] = [];
  const result = await buildBusNetwork(reader, NDS_BBOX, (f) => {
    features.push(f as (typeof features)[number]);
  });

  assert.equal(result.weekday, '2027-01-13');
  assert.equal(result.lines.length, 2);

  const trunk = result.lines.find((l) => l.ref === '100')!;
  const local = result.lines.find((l) => l.ref === '500')!;
  assert.equal(trunk.mode, 'bustrunk');
  assert.ok(trunk.tripsPerDay >= BUS_TRUNK_MIN_TRIPS);
  assert.equal(trunk.name, 'Hannover Kröpcke – Hannover Ricklingen');
  // 2 parts from SH_TRUNK_A (split across >10km gap) + 1 part from SH_TRUNK_B = 3 parts
  assert.equal(trunk.ways, 3);
  assert.deepEqual(trunk.stopIds, ['P1', 'P2', 'P3']);

  assert.equal(local.mode, 'bus');
  assert.equal(local.name, 'Hannover Kröpcke (Ring)');
  assert.equal(local.ways, 1);

  const trunkFeat = features.find((f) => f.properties.line === trunk.id)!;
  assert.equal(trunkFeat.geometry.type, 'MultiLineString');
  assert.equal(trunkFeat.geometry.coordinates.length, 3);
});
