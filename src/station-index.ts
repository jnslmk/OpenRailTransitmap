import {
  STATION_DETAILS_FILE,
  STATION_SEARCH_FILE,
  compareStations,
  decodeStationSearch,
  joinStationDetails,
  type StationDetailsFile,
  type StationIndexEntry,
  type StationSearchFile,
} from '../shared/station-index.ts';

/** Per-request timeout for station index files. */
export const STATION_FETCH_TIMEOUT_MS = 15_000;
/**
 * Total timeout budget across both passes when a build-key mismatch triggers a
 * `'reload'` refetch, capping the worst-case wait at 20 s (instead of ~30 s)
 * while still giving pass 2 the full 15 s whenever pass 1 finishes within 5 s.
 */
export const STATION_INDEX_TOTAL_TIMEOUT_MS = 20_000;

export type StationFileFetcher = <T>(
  name: string,
  cache: RequestCache | undefined,
  timeoutMs: number,
) => Promise<T>;

export interface StationIndexLoaderOptions {
  base: string;
  fetchFile?: StationFileFetcher;
  now?: () => number;
  requestTimeoutMs?: number;
  totalTimeoutMs?: number;
  onSearchLoaded?: (rows: StationIndexEntry[]) => void;
  onSearchSettled?: () => void;
  onIndexLoaded?: (rows: StationIndexEntry[]) => void;
}

type StationSearch = { file: StationSearchFile; rows: StationIndexEntry[] };

function defaultFetchFile(base: string): StationFileFetcher {
  return async <T>(name: string, cache: RequestCache | undefined, timeoutMs: number) => {
    const response = await fetch(`${base}${name}`, {
      signal: AbortSignal.timeout(timeoutMs),
      cache,
    });
    if (!response.ok) throw new Error(`${name}: ${response.status}`);
    return (await response.json()) as T;
  };
}

export function createStationIndexLoader({
  base,
  fetchFile = defaultFetchFile(base),
  now = () => performance.now(),
  requestTimeoutMs = STATION_FETCH_TIMEOUT_MS,
  totalTimeoutMs = STATION_INDEX_TOTAL_TIMEOUT_MS,
  onSearchLoaded,
  onSearchSettled,
  onIndexLoaded,
}: StationIndexLoaderOptions) {
  let searchLoad: Promise<StationSearch | undefined> | null = null;
  let stationsLoad: Promise<void> | null = null;

  // A failed request is forgotten, so that the next one to need it asks again.
  function loadSearch(
    cache?: RequestCache,
    timeoutMs = requestTimeoutMs,
  ): Promise<StationSearch | undefined> {
    searchLoad ??= fetchFile<StationSearchFile>(STATION_SEARCH_FILE, cache, timeoutMs)
      .then((file) => {
        const rows = decodeStationSearch(file);
        onSearchLoaded?.(rows);
        return { file, rows };
      })
      .catch(() => {
        searchLoad = null;
        return undefined;
      })
      .finally(() => {
        onSearchSettled?.();
      });
    return searchLoad;
  }

  async function readIndex(): Promise<StationIndexEntry[] | undefined> {
    const startedAt = now();
    // The two files can be of different builds if one was cached before a
    // deploy. Asked for again past the cache, they are not.
    for (const cache of [undefined, 'reload'] as const) {
      const remaining = totalTimeoutMs - (now() - startedAt);
      const timeoutMs =
        cache === undefined ? requestTimeoutMs : Math.min(requestTimeoutMs, Math.max(0, remaining));
      if (timeoutMs <= 0) return;
      const [search, details] = await Promise.all([
        loadSearch(cache, timeoutMs),
        fetchFile<StationDetailsFile>(STATION_DETAILS_FILE, cache, timeoutMs).catch(
          () => undefined,
        ),
      ]);
      if (!search || !details) return;
      const joined = joinStationDetails(search.file, search.rows, details);
      if (joined) return joined.sort(compareStations);
      searchLoad = null;
    }
  }

  function loadIndex(): Promise<void> {
    stationsLoad ??= readIndex().then((data) => {
      if (!data) {
        stationsLoad = null;
        return;
      }
      onIndexLoaded?.(data);
    });
    return stationsLoad;
  }

  return { loadSearch, loadIndex };
}
