import { SaxesParser } from 'saxes';
import type {
  FacilityOutage,
  StationFacilities,
  StationLiveFacilities,
  SteplessAccess,
} from '../shared/station-facilities.ts';
import { cached } from './cache.ts';

const NETEX_URL = 'https://bahnhof.de/daten/netex';
const SIRI_URL = 'https://bahnhof.de/daten/siri-lite/fm.xml';
const NETEX_NS = 'http://www.netex.org.uk/netex';
const SIRI_NS = 'http://www.siri.org.uk/siri';
const STADA_CODE = 'https://daten.bahnhof.de/namespace/stada/';
const EQUIPMENT_CODE = 'https://daten.bahnhof.de/namespace/eq/';
const MINUTE = 60_000;

interface XmlElement {
  name: string;
  attributes: Record<string, string>;
  text: string;
  children: XmlElement[];
}

function children(element: XmlElement | undefined, name: string): XmlElement[] {
  return element?.children.filter((child) => child.name === name) ?? [];
}

function child(element: XmlElement | undefined, name: string): XmlElement | undefined {
  return element?.children.find((entry) => entry.name === name);
}

function value(element: XmlElement | undefined): string {
  return element?.text.trim() || child(element, 'Text')?.text.trim() || '';
}

function numericCode(text: string): number | undefined {
  const code = Number(text);
  return /^\d+$/.test(text) && Number.isSafeInteger(code) ? code : undefined;
}

function privateCode(element: XmlElement, type: string): number | undefined {
  const match = children(child(element, 'privateCodes'), 'PrivateCode').find(
    (code) => code.attributes.type === type,
  );
  return numericCode(value(match));
}

interface XmlDelivery {
  root: string;
  namespace: string;
  record: string;
  parent: string;
  timestamp: string;
  limit: number;
}

// Keep one record at a time. The decompressed NeTEx delivery is hundreds of MB.
async function readDelivery(
  response: Response,
  delivery: XmlDelivery,
  accept: (record: XmlElement) => void,
): Promise<number> {
  if (!response.ok || !response.body) {
    throw new Error(`OpenStation ${delivery.root} returned HTTP ${response.status}`);
  }
  const reader = response.body.getReader();
  const parser = new SaxesParser({ xmlns: true });
  const stack: XmlElement[] = [];
  const path: string[] = [];
  let bytes = 0;
  let timestamp = NaN;
  let readingTimestamp = false;

  parser.on('doctype', () => {
    throw new Error('Unexpected OpenStation XML doctype');
  });
  parser.on('opentag', (tag) => {
    const parent = path.at(-1);
    const name = tag.uri === delivery.namespace ? tag.local : '';
    path.push(name);
    if (path.length === 1 && name !== delivery.root) {
      throw new Error(`Unexpected OpenStation XML root: ${tag.name}`);
    }
    if (stack.length || (name === delivery.record && parent === delivery.parent)) {
      // Only a few attributes inside a record are needed by the extractors.
      const attributes: Record<string, string> = {};
      for (const key of ['id', 'type', 'xml:lang']) {
        const attribute = tag.attributes[key];
        if (attribute) attributes[key] = attribute.value;
      }
      const node = { name, attributes, text: '', children: [] };
      stack.at(-1)?.children.push(node);
      stack.push(node);
    } else if (name === delivery.timestamp && !Number.isFinite(timestamp)) {
      readingTimestamp = true;
    }
  });
  let timestampText = '';
  const addText = (text: string) => {
    const current = stack.at(-1);
    if (current) current.text += text;
    else if (readingTimestamp) timestampText += text;
  };
  parser.on('text', addText);
  parser.on('cdata', addText);
  parser.on('closetag', (tag) => {
    const node = stack.pop();
    if (node && !stack.length) accept(node);
    if (readingTimestamp && tag.local === delivery.timestamp) {
      timestamp = Date.parse(timestampText.trim());
      timestampText = '';
      readingTimestamp = false;
    }
    path.pop();
  });

  const decoder = new TextDecoder('utf-8', { fatal: true });
  try {
    for (;;) {
      const { value: chunk, done } = await reader.read();
      if (done) break;
      bytes += chunk.byteLength;
      if (bytes > delivery.limit) throw new Error('OpenStation XML exceeded the download limit');
      parser.write(decoder.decode(chunk, { stream: true }));
    }
    parser.write(decoder.decode()).close();
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (!Number.isFinite(timestamp)) throw new Error('OpenStation XML is missing its feed timestamp');
  return timestamp;
}

interface Equipment {
  ref: string;
  id: FacilityOutage['id'];
  type: FacilityOutage['type'];
  description: string;
}

interface Station {
  eva: string;
  stationNumber: number;
  name: string;
  category?: number;
  steplessAccess: SteplessAccess;
  equipment: Equipment[];
}

interface Catalog {
  timestamp: number;
  stations: Map<string, Station>;
}

interface EquipmentStatus {
  state: 'available' | FacilityOutage['state'];
  explanation?: string;
  explanationLang?: string;
}

interface Monitoring {
  timestamp: number;
  statuses: Map<string, EquipmentStatus>;
}

async function parseCatalog(response: Response): Promise<Catalog> {
  const stations = new Map<string, Station>();
  const ambiguous = new Set<string>();
  const timestamp = await readDelivery(
    response,
    {
      root: 'PublicationDelivery',
      namespace: NETEX_NS,
      record: 'StopPlace',
      parent: 'stopPlaces',
      timestamp: 'PublicationTimestamp',
      limit: 768 * 1024 * 1024,
    },
    (record) => {
      const keys = new Map(
        children(child(record, 'keyList'), 'KeyValue').map((entry) => [
          value(child(entry, 'Key')),
          value(child(entry, 'Value')),
        ]),
      );
      const eva = keys.get('EVA') ?? '';
      const stationNumber = privateCode(record, STADA_CODE);
      const name = value(child(record, 'Name'));
      if (!/^\d{7}$/.test(eva) || stationNumber === undefined || !name || ambiguous.has(eva))
        return;
      if (stations.has(eva)) {
        stations.delete(eva);
        ambiguous.add(eva);
        return;
      }
      const assessment = child(record, 'AccessibilityAssessment');
      const limitation = child(child(assessment, 'limitations'), 'AccessibilityLimitation');
      const stepFree = value(child(limitation, 'StepFreeAccess'));
      const steplessAccess =
        stepFree === 'true'
          ? 'yes'
          : stepFree === 'false'
            ? 'no'
            : stepFree === 'partial'
              ? 'partial'
              : 'unknown';
      const equipment: Equipment[] = [];
      const refs = new Set<string>();
      for (const asset of child(record, 'placeEquipments')?.children ?? []) {
        const type =
          asset.name === 'LiftEquipment'
            ? 'elevator'
            : asset.name === 'EscalatorEquipment'
              ? 'escalator'
              : null;
        const ref = asset.attributes.id;
        if (!type || !ref || refs.has(ref)) continue;
        refs.add(ref);
        equipment.push({
          ref,
          id: privateCode(asset, EQUIPMENT_CODE) ?? ref,
          type,
          description: value(child(asset, 'Name')),
        });
      }
      stations.set(eva, {
        eva,
        stationNumber,
        name,
        category: numericCode(keys.get('DBINFRAGO_STATION_CATEGORY') ?? ''),
        steplessAccess,
        equipment,
      });
    },
  );
  if (!stations.size) throw new Error('OpenStation NeTEx contained no usable stations');
  return { timestamp, stations };
}

async function parseMonitoring(response: Response): Promise<Monitoring> {
  const statuses = new Map<string, EquipmentStatus>();
  const timestamp = await readDelivery(
    response,
    {
      root: 'Siri',
      namespace: SIRI_NS,
      record: 'FacilityCondition',
      parent: 'FacilityMonitoringDelivery',
      timestamp: 'ResponseTimestamp',
      limit: 16 * 1024 * 1024,
    },
    (condition) => {
      const ref = value(child(condition, 'FacilityRef'));
      if (!ref) return;
      const status = child(condition, 'FacilityStatus');
      const raw = value(child(status, 'Status'));
      const state =
        raw === 'available' ? 'available' : raw === 'notAvailable' ? 'inactive' : 'unknown';
      const description = child(status, 'Description');
      statuses.set(ref, {
        state: statuses.has(ref) ? 'unknown' : state,
        explanation: value(description) || undefined,
        explanationLang: description?.attributes['xml:lang'],
      });
    },
  );
  if (!statuses.size) throw new Error('OpenStation SIRI contained no facility statuses');
  return { timestamp, statuses };
}

function summarizeEquipment(equipment: Equipment[], monitoring: Monitoring): StationLiveFacilities {
  let elevatorsTotal = 0;
  let escalatorsTotal = 0;
  const outages: FacilityOutage[] = [];
  for (const asset of equipment) {
    if (asset.type === 'elevator') elevatorsTotal++;
    else escalatorsTotal++;
    const status = monitoring.statuses.get(asset.ref);
    if (status?.state === 'available') continue;
    outages.push({
      id: asset.id,
      type: asset.type,
      description: asset.description,
      state: status?.state ?? 'unknown',
      explanation: status?.explanation,
      explanationLang: status?.explanationLang,
    });
  }
  outages.sort(
    (a, b) =>
      a.state.localeCompare(b.state) ||
      a.type.localeCompare(b.type) ||
      a.description.localeCompare(b.description, 'de'),
  );
  return {
    fetchedAt: new Date(monitoring.timestamp).toISOString(),
    elevatorsTotal,
    escalatorsTotal,
    outages,
  };
}

export interface StationSource {
  getStations(evas: readonly string[]): Promise<Record<string, StationFacilities> | null>;
}

export function createOpenStation({
  fetchImpl = fetch,
  now = Date.now,
  onError = console.error,
}: {
  fetchImpl?: typeof fetch;
  now?: () => number;
  onError?: (error: unknown) => void;
} = {}): StationSource {
  const catalog = cached(
    async () => parseCatalog(await fetchImpl(NETEX_URL, { signal: AbortSignal.timeout(180_000) })),
    { ttlMs: 12 * 60 * MINUTE, retryMs: MINUTE, patienceMs: 100, now, onError },
  );
  const monitoring = cached(
    async () => parseMonitoring(await fetchImpl(SIRI_URL, { signal: AbortSignal.timeout(10_000) })),
    { ttlMs: MINUTE, patienceMs: 100, now, onError },
  );

  return {
    async getStations(evas) {
      const [staticReading, liveReading] = await Promise.all([catalog(), monitoring()]);
      if (!staticReading) return null;
      const live = liveReading?.value;
      const fresh =
        live && now() - live.timestamp <= 20 * MINUTE && live.timestamp <= now() + MINUTE;
      const result: Record<string, StationFacilities> = {};
      for (const eva of evas) {
        const station = staticReading.value.stations.get(eva);
        if (!station) continue;
        const { equipment, ...metadata } = station;
        result[eva] = {
          ...metadata,
          facilities: fresh ? summarizeEquipment(equipment, live) : null,
          fetchedAt: new Date(staticReading.value.timestamp).toISOString(),
        };
      }
      return result;
    },
  };
}
