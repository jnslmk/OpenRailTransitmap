import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  BIKE_PRESETS,
  bikeRouteApiParams,
  bikeRouteFingerprint,
  classifyWayTags,
  computeFilteredDescentM,
  haversineDistanceM,
  isSignalNodeTags,
  isWithinCoverageBounds,
  normalizeBikeRouteOptions,
  parseBikeRouteApiOptions,
  parseBRouterGeoJson,
  parseLatLon,
  readBikeRouteUrlParams,
  resolveBRouterProfile,
  writeBikeRouteUrlParams,
  type BikeRouteOptions,
} from './bike-routing.ts';

interface OptionCase {
  name: string;
  input: Record<string, string | undefined>;
  expected: BikeRouteOptions;
  urlParams: Record<string, string>;
  profileName: string;
  keyValues: Record<string, string>;
  strictInvalid?: boolean;
}

const brouterDir = resolve(import.meta.dirname, 'brouter');
const optionCases = JSON.parse(
  readFileSync(resolve(brouterDir, 'fixtures/option-cases.json'), 'utf8'),
) as OptionCase[];

describe('shared/bike-routing parity fixtures', () => {
  it('matches all option-cases.json normalization, URL, and BRouter mapping expectations', () => {
    assert.ok(optionCases.length >= 25, `expected >= 25 fixture cases, got ${optionCases.length}`);

    for (const tc of optionCases) {
      const normalized = normalizeBikeRouteOptions(tc.input);
      assert.deepEqual(normalized, tc.expected, `normalize failed for "${tc.name}"`);

      const resolved = resolveBRouterProfile(normalized);
      assert.equal(resolved.profileName, tc.profileName, `profileName failed for "${tc.name}"`);
      assert.deepEqual(resolved.keyValues, tc.keyValues, `keyValues failed for "${tc.name}"`);

      // URL write omits defaults and round-trips identically
      const written = new URLSearchParams();
      writeBikeRouteUrlParams(written, normalized);
      assert.deepEqual(
        Object.fromEntries(written.entries()),
        tc.urlParams,
        `writeBikeRouteUrlParams failed for "${tc.name}"`,
      );
      assert.deepEqual(
        readBikeRouteUrlParams(written),
        tc.expected,
        `readBikeRouteUrlParams round-trip failed for "${tc.name}"`,
      );

      // Strict server parser accepts valid API params and rejects invalid ones
      const apiQuery = new URLSearchParams();
      if (tc.input.preset !== undefined) apiQuery.set('preset', tc.input.preset);
      if (tc.input.surface !== undefined) apiQuery.set('surface', tc.input.surface);
      if (tc.input.bikeRoutes !== undefined) apiQuery.set('routes', tc.input.bikeRoutes);
      if (tc.input.avoidSignals !== undefined) apiQuery.set('signals', tc.input.avoidSignals);
      if (tc.input.avoidHills !== undefined) apiQuery.set('hills', tc.input.avoidHills);

      const strict = parseBikeRouteApiOptions(apiQuery);
      if (tc.strictInvalid) {
        assert.equal(strict, null, `expected strict rejection for "${tc.name}"`);
      } else {
        assert.deepEqual(strict, tc.expected, `strict parse failed for "${tc.name}"`);
      }
    }
  });

  it('has curated MIT .brf templates declaring all four canonical override globals', () => {
    const lookups = readFileSync(resolve(brouterDir, 'lookups.dat'), 'utf8');
    assert.ok(lookups.includes('traffic_signals'), 'lookups.dat should include traffic_signals');
    assert.ok(lookups.includes('level_crossing'), 'lookups.dat should include level_crossing');

    for (const preset of BIKE_PRESETS) {
      const resolved = resolveBRouterProfile(normalizeBikeRouteOptions({ preset }));
      const content = readFileSync(resolve(brouterDir, 'profiles', resolved.profileFile), 'utf8');
      assert.match(content, /---context:global/);
      assert.match(content, /---context:way/);
      assert.match(content, /---context:node/);
      for (const variable of ['surface_mode', 'bike_route_pref', 'avoid_signals', 'avoid_hills']) {
        assert.match(
          content,
          new RegExp(`assign\\s+${variable}\\s*=`),
          `${resolved.profileFile} must declare assign ${variable} = ...`,
        );
      }
    }
  });

  it('builds quantized API params and distinct fingerprints', () => {
    const commute = normalizeBikeRouteOptions({ preset: 'commute' });
    const gravel = normalizeBikeRouteOptions({ preset: 'gravel', avoidHills: 'avoid' });
    assert.notEqual(bikeRouteFingerprint(commute), bikeRouteFingerprint(gravel));

    const params = bikeRouteApiParams(
      { lat: 52.37591234, lon: 9.73200987 },
      { lat: 52.401201, lon: 9.814502 },
      gravel,
    );
    assert.deepEqual(params, {
      from: '52.37591,9.73201',
      to: '52.40120,9.81450',
      preset: 'gravel',
      surface: 'gravel',
      routes: 'prefer',
      signals: 'normal',
      hills: 'avoid',
    });
  });
});

describe('shared/bike-routing geo & BRouter GeoJSON parser', () => {
  it('validates coordinates, coverage bounds, and haversine distance', () => {
    assert.deepEqual(parseLatLon('52.3767,9.7410'), { lat: 52.3767, lon: 9.741 });
    assert.equal(parseLatLon(''), null);
    assert.equal(parseLatLon('52.37,'), null);
    assert.equal(parseLatLon('95,9.7'), null);
    assert.equal(parseLatLon('NaN,9.7'), null);

    const hannover = { lat: 52.3767, lon: 9.741 };
    const hildesheim = { lat: 52.1604, lon: 9.9532 };
    assert.equal(isWithinCoverageBounds(hannover), true);
    assert.equal(isWithinCoverageBounds({ lat: 40.4168, lon: -3.7038 }), false);

    const distKm = haversineDistanceM(hannover, hildesheim) / 1000;
    assert.ok(distKm > 27 && distKm < 29, `expected ~28 km, got ${distKm}`);
  });

  it('classifies surface tags, cycleway/network tags, and signal node tags', () => {
    assert.deepEqual(classifyWayTags('highway=cycleway surface=asphalt'), {
      surface: 'paved',
      bikeRoute: true,
    });
    assert.deepEqual(classifyWayTags('highway=track tracktype=grade2 route_bicycle_rcn=yes'), {
      surface: 'compacted',
      bikeRoute: true,
    });
    assert.deepEqual(classifyWayTags('highway=track surface=dirt cycleway=no'), {
      surface: 'unpaved',
      bikeRoute: false,
    });
    assert.deepEqual(classifyWayTags('highway=residential cycleway:right=lane'), {
      surface: 'unknown',
      bikeRoute: true,
    });
    assert.equal(isSignalNodeTags('highway=traffic_signals'), true);
    assert.equal(isSignalNodeTags('crossing=traffic_signals'), true);
    assert.equal(isSignalNodeTags('highway=stop'), true);
    assert.equal(isSignalNodeTags('railway=level_crossing'), true);
    assert.equal(isSignalNodeTags('barrier=bollard'), false);
  });

  it('parses BRouter GeoJSON properties, messages, surface shares, and filtered descent', () => {
    const raw = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: {
            'track-length': '10000',
            'filtered ascend': '145',
            'plain-ascend': '15',
            'total-time': '2520',
            messages: [
              [
                'Longitude',
                'Latitude',
                'Elevation',
                'Distance',
                'CostPerKm',
                'ElevCost',
                'TurnCost',
                'NodeCost',
                'InitialCost',
                'WayTags',
                'NodeTags',
                'Time',
                'Energy',
              ],
              [
                '9741000',
                '52376700',
                '55',
                '6000',
                '1000',
                '0',
                '0',
                '0',
                '0',
                'highway=cycleway surface=asphalt',
                'highway=traffic_signals',
                '1200',
                '0',
              ],
              [
                '9760000',
                '52380000',
                '80',
                '2500',
                '1100',
                '0',
                '0',
                '0',
                '0',
                'highway=track surface=compacted route_bicycle_rcn=yes',
                '',
                '600',
                '0',
              ],
              [
                '9780000',
                '52385000',
                '65',
                '1000',
                '1300',
                '0',
                '0',
                '0',
                '0',
                'highway=track surface=dirt',
                'railway=level_crossing',
                '420',
                '0',
              ],
              [
                '9790000',
                '52390000',
                '70',
                '500',
                '1100',
                '0',
                '0',
                '0',
                '0',
                'highway=residential',
                'highway=stop',
                '300',
                '0',
              ],
            ],
          },
          geometry: {
            type: 'LineString',
            coordinates: [
              [9.741001, 52.376709, 55],
              [9.760004, 52.380001, 120],
              [9.780009, 52.385002, 70],
              [9.790002, 52.390008, 70],
            ],
          },
        },
      ],
    };

    const opts = normalizeBikeRouteOptions({ preset: 'commute', avoidSignals: 'avoid' });
    const parsed = parseBRouterGeoJson(raw, opts, '2026-12-28');
    assert.equal(parsed.summary.engine, 'brouter');
    assert.equal(parsed.summary.distanceM, 10000);
    assert.equal(parsed.summary.durationS, 2520);
    assert.equal(parsed.summary.ascentM, 145);
    assert.equal(parsed.summary.descentM, 50);
    assert.deepEqual(parsed.summary.surface, {
      pavedPct: 60,
      compactedPct: 25,
      unpavedPct: 10,
      unknownPct: 5,
    });
    assert.equal(parsed.summary.bikeRoutePct, 85);
    assert.equal(parsed.summary.signalCount, 3);
    assert.equal(parsed.summary.dataTimestamp, '2026-12-28');
    assert.deepEqual(parsed.geometry[0], [9.741, 52.37671]);
    assert.equal(parsed.geometry.length, 4);
  });

  it('filters small elevation jitter when computing descent', () => {
    assert.equal(computeFilteredDescentM([100, 96, 101, 97, 100]), 0);
    assert.equal(computeFilteredDescentM([100, 80, 85, 60]), 40);
  });
});
