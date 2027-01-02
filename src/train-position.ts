/**
 * The selected train's reported position, asked of the rail-api proxy.
 *
 * The proxy matches DB's board entry to the train and returns fresh
 * coordinates, or null where no unambiguous report exists. The map keeps its
 * own estimate in that case and whenever a report expires.
 */
import {
  isFreshReportedPosition,
  REPORTED_POSITION_MAX_AGE_MS,
  type ReportedPosition,
} from '../shared/train-position.ts';
import { stationAt } from './iris.ts';
import { LiveDataError, RAIL_API_URL } from './live.ts';
import type { TrainPosition } from './train-positions.ts';

export { REPORTED_POSITION_MAX_AGE_MS };
export type { ReportedPosition };

export function positionKey(
  train: Pick<TrainPosition, 'id' | 'kind' | 'to' | 'from' | 'nextPlanned'>,
): string {
  return [train.id, train.kind, train.from, train.to, train.nextPlanned].join('|');
}

export function reportedAgeMs(
  position: Pick<ReportedPosition, 'timestamp'>,
  now: number,
): number | null {
  if (!isFreshReportedPosition(position, now)) return null;
  const at = Date.parse(position.timestamp);
  if (!Number.isFinite(at)) return null;
  return Math.max(0, now - at);
}

export function reportedAgeText(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes} min ${rest} s` : `${minutes} min`;
}

export interface AskPositionOptions {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  base?: string;
}

export async function askTrainPosition(
  train: TrainPosition,
  options: AskPositionOptions = {},
): Promise<ReportedPosition | null> {
  if (train.mode === 'tram') return null;
  const waiting = train.kind === 'dwell';
  const { at } = waiting ? train.fromStop : train.toStop;
  if (!at || !train.beyond || !Number.isFinite(train.nextPlanned)) return null;
  const station = await stationAt(at[0], at[1]);
  if (!station) return null;
  const query = new URLSearchParams({
    eva: station.eva,
    stop: station.name,
    label: train.label,
    mode: train.mode,
    at: new Date(train.nextPlanned).toISOString(),
    side: waiting ? 'dp' : 'ar',
    beyond: train.beyond,
  });
  const base = (options.base ?? RAIL_API_URL).replace(/\/$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl(`${base}/train-position?${query}`, {
      signal: options.signal ?? AbortSignal.timeout(12_000),
    });
    if (!res.ok) throw new LiveDataError(`/train-position responded ${res.status}`);
    const body = (await res.json()) as unknown;
    if (
      typeof body !== 'object' ||
      body === null ||
      Array.isArray(body) ||
      !('position' in body)
    )
      throw new LiveDataError('invalid train position response');
    const raw = (body as { position?: unknown }).position;
    if (raw === null) return null;
    if (typeof raw !== 'object' || Array.isArray(raw))
      throw new LiveDataError('invalid train position response');
    const { lat, lon, timestamp } = raw as Record<string, unknown>;
    if (
      typeof lat !== 'number' ||
      typeof lon !== 'number' ||
      typeof timestamp !== 'string' ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      lat < -90 ||
      lat > 90 ||
      lon < -180 ||
      lon > 180 ||
      !Number.isFinite(Date.parse(timestamp))
    )
      throw new LiveDataError('invalid train position response');
    const position = { lat, lon, timestamp };
    return isFreshReportedPosition(position, Date.now()) ? position : null;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    if (err instanceof LiveDataError) throw err;
    throw new LiveDataError(
      `/train-position request failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
