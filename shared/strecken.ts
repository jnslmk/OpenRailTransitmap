/**
 * The client for DB InfraGO's strecken.info API, shared by the nightly build
 * (pipeline/closures.ts) and the disruption proxy (proxy/).
 *
 * Every read wants a `revision` - the planning database's version counter - and
 * rejects one that is stale or from the future. It is not served over HTTP; the
 * app subscribes to `/api/websocket` and is pushed the current number. So does
 * this: one socket, one message, then closed. The counter advances every few
 * seconds, so a rejected read is retried once with a fresh one.
 */

const BASE_URL = 'https://strecken-info.de/api';
const WS_URL = 'wss://strecken-info.de/api/websocket';
const TIMEOUT_MS = 20_000;

export const REGIONS = ['MITTE', 'NORD', 'OST', 'SUED', 'SUEDOST', 'SUEDWEST', 'WEST'];

/** Raised for anything wrong with the feed rather than with the caller. */
export class FeedError extends Error {}

async function fetchRevision(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    let settled = false;

    // Every path out of here has to go through `done`. The one that is easy to
    // miss is the socket closing before anything arrives - upstream hanging up,
    // a proxy in the way - which without this leaves the promise pending until
    // the job is killed rather than failing in a way the caller can retry.
    const done = (err: Error | null, value?: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.close();
      if (err) reject(err);
      else resolve(value!);
    };

    const timer = setTimeout(
      () => done(new FeedError('no revision pushed within the timeout')),
      TIMEOUT_MS,
    );

    ws.onerror = () => done(new FeedError('websocket handshake failed'));
    ws.onclose = () => done(new FeedError('websocket closed before sending a revision'));
    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as { revision?: { nummer?: number } };
        const nummer = msg.revision?.nummer;
        // Other message types exist on this socket; wait for one that carries
        // a revision rather than failing on the first thing that arrives.
        if (typeof nummer === 'number') done(null, nummer);
      } catch {
        done(new FeedError('websocket sent a body that did not parse as JSON'));
      }
    };
  });
}

async function post<T>(endpoint: string, revision: number, filter: object): Promise<T[]> {
  let res: Response;
  try {
    res = await fetch(`${BASE_URL}/${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision, filter }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new FeedError(`request failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) {
    throw new FeedError(`responded ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw new FeedError('returned a body that did not parse as JSON');
  }
  if (!Array.isArray(data)) throw new FeedError('body was not an array of restrictions');
  return data as T[];
}

/** `POST /api/<endpoint>` with a fresh revision, retried once. */
export async function readFeed<T>(endpoint: string, filter: object): Promise<T[]> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await post<T>(endpoint, await fetchRevision(), filter);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new FeedError(String(lastErr));
}
