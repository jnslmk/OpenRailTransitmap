import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { StationFacilities, StationFacilitiesBatch } from '../shared/station-facilities.ts';
import { createOpenStation } from './openstation.ts';
import { createApp } from './server.ts';

const TIME = '2026-12-30T17:12:03Z';
const NOW = Date.parse(TIME);
const metadata = (eva: string, code: string, name: string) => `
  <StopPlace>
    <keyList><KeyValue><Key>EVA</Key><Value>${eva}</Value></KeyValue></keyList>
    <privateCodes><PrivateCode type="https://daten.bahnhof.de/namespace/stada/">${code}</PrivateCode></privateCodes>
    <Name lang="de">${name}<Text>${name}</Text></Name>
    <AccessibilityAssessment><limitations><AccessibilityLimitation>
      <StepFreeAccess>true</StepFreeAccess>
    </AccessibilityLimitation></limitations></AccessibilityAssessment>
    <placeEquipments>
      <LiftEquipment id="diid:lift1"><Name>Gleis 1/2</Name><privateCodes>
        <PrivateCode type="https://daten.bahnhof.de/namespace/eq/">10441677</PrivateCode>
      </privateCodes></LiftEquipment>
      <LiftEquipment id="diid:lift2"><Name>Gleis 3/4</Name></LiftEquipment>
      <LiftEquipment id="diid:lift3"><Name>Gleis 7/8</Name></LiftEquipment>
      <EscalatorEquipment id="diid:stairs"><Name>Mittelgang</Name></EscalatorEquipment>
    </placeEquipments>
    <quays><Quay><Name>Gleis 99</Name><AccessibilityAssessment><limitations>
      <AccessibilityLimitation><StepFreeAccess>false</StepFreeAccess></AccessibilityLimitation>
    </limitations></AccessibilityAssessment></Quay></quays>
  </StopPlace>`;

const NETEX = `<PublicationDelivery xmlns="http://www.netex.org.uk/netex">
  <PublicationTimestamp>${TIME}</PublicationTimestamp>
  <dataObjects><CompositeFrame><frames><SiteFrame><stopPlaces>
    ${metadata('8000152', '2545', 'Hannover Hbf')}
    ${metadata('8000169', '2658', 'Hildesheim Hbf')}
  </stopPlaces></SiteFrame></frames></CompositeFrame></dataObjects>
</PublicationDelivery>`;
const condition = (ref: string, state: string, reason: string) => `
  <s:FacilityCondition>
    <s:FacilityRef>diid:${ref}</s:FacilityRef>
    <s:FacilityStatus><s:Status>${state}</s:Status><s:Description xml:lang="en">${reason}</s:Description></s:FacilityStatus>
  </s:FacilityCondition>`;
const SIRI = `<s:Siri xmlns:s="http://www.siri.org.uk/siri"><s:ServiceDelivery>
  <s:ResponseTimestamp>${TIME}</s:ResponseTimestamp>
  <s:FacilityMonitoringDelivery>
    ${condition('lift1', 'unknown', 'monitoring disrupted')}
    ${condition('lift2', 'notAvailable', 'under maintenance')}
    ${condition('stairs', 'available', 'available')}
  </s:FacilityMonitoringDelivery>
</s:ServiceDelivery></s:Siri>`;

test('public station routes join OpenStation by EVA and equipment ID without DB credentials', async (t) => {
  let catalogRequests = 0;
  let monitoringRequests = 0;
  const stations = createOpenStation({
    now: () => NOW,
    fetchImpl: (url, init) => {
      assert.equal(init?.headers, undefined);
      if (
        (typeof url === 'string' ? url : url instanceof URL ? url.href : url.url).endsWith('/netex')
      ) {
        catalogRequests++;
        return Promise.resolve(new Response(NETEX));
      }
      monitoringRequests++;
      return Promise.resolve(new Response(SIRI));
    },
  });
  const origin = 'https://map.example';
  const app = createApp(() => Promise.resolve(null), [origin], undefined, undefined, stations);
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const [single, batch] = await Promise.all([
    fetch(`${base}/stations/8000152`, { headers: { origin } }),
    fetch(`${base}/stations?evas=8000152,8000169,8000000,8000152`),
  ]);

  assert.equal(single.status, 200);
  assert.equal(single.headers.get('access-control-allow-origin'), origin);
  assert.equal(single.headers.get('cache-control'), 'public, max-age=60');
  const station = (await single.json()) as StationFacilities;
  assert.equal(station.stationNumber, 2545);
  assert.equal(station.name, 'Hannover Hbf');
  assert.equal(station.steplessAccess, 'yes');
  assert.equal(station.wifi, undefined);
  assert.equal(station.facilities?.elevatorsTotal, 3);
  assert.equal(station.facilities?.escalatorsTotal, 1);
  assert.equal(station.facilities?.fetchedAt, new Date(NOW).toISOString());
  assert.deepEqual(
    station.facilities?.outages.map(({ id, state, explanationLang }) => [
      id,
      state,
      explanationLang,
    ]),
    [
      ['diid:lift2', 'inactive', 'en'],
      [10441677, 'unknown', 'en'],
      ['diid:lift3', 'unknown', undefined],
    ],
  );
  assert.equal(batch.status, 200);
  const batchBody = (await batch.json()) as StationFacilitiesBatch;
  assert.deepEqual(Object.keys(batchBody.stations), ['8000152', '8000169']);
  assert.deepEqual(batchBody.stations['8000152'], station);
  assert.equal(catalogRequests, 1);
  assert.equal(monitoringRequests, 1);
  assert.equal((await fetch(`${base}/stations/8000000`)).status, 404);
  assert.equal((await fetch(`${base}/stations/invalid`)).status, 400);
});

test('missing catalog is retryable and old SIRI status does not hide static access data', async () => {
  const minute = 60_000;
  let now = NOW;
  let catalogRequests = 0;
  const stations = createOpenStation({
    now: () => now,
    onError: () => {},
    fetchImpl: (url) => {
      if (
        !(typeof url === 'string' ? url : url instanceof URL ? url.href : url.url).endsWith(
          '/netex',
        )
      )
        return Promise.resolve(new Response(SIRI));
      catalogRequests++;
      if (catalogRequests === 1) return Promise.resolve(new Response('', { status: 503 }));
      return Promise.resolve(new Response(NETEX));
    },
  });
  assert.equal(await stations.getStations(['8000152']), null);
  now += minute;
  assert.equal(
    (await stations.getStations(['8000152']))?.['8000152'].facilities?.elevatorsTotal,
    3,
  );
  now += 20 * minute;
  const stale = (await stations.getStations(['8000152']))?.['8000152'];
  assert.equal(stale?.steplessAccess, 'yes');
  assert.equal(stale.facilities, null);
  assert.equal(catalogRequests, 2);
});
