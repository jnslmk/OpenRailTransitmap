/**
 * Read DB at most once per interval however many visitors ask, and keep
 * serving the last good answer when it cannot be reached.
 */
export interface Reading<T> {
  value: T;
  fetchedAt: Date;
}

interface CacheOptions {
  ttlMs?: number;
  retryMs?: number;
  patienceMs?: number;
  now?: () => number;
  onError?: (error: unknown) => void;
}

export function cached<T>(
  load: () => Promise<T>,
  {
    ttlMs = 60_000,
    retryMs = ttlMs,
    patienceMs = 5000,
    now = Date.now,
    onError = console.error,
  }: CacheOptions = {},
): () => Promise<Reading<T> | null> {
  let last: Reading<T> | null = null;
  let attempted = -Infinity;
  let pending: Promise<void> | null = null;
  let failed = false;

  return async () => {
    if (!pending && now() - attempted >= (failed ? retryMs : ttlMs)) {
      attempted = now();
      pending = load()
        .then(
          (value) => {
            last = { value, fetchedAt: new Date(now()) };
            failed = false;
          },
          (error: unknown) => {
            failed = true;
            onError(error);
          },
        )
        .finally(() => (pending = null));
    }
    if (pending) {
      // With something to show, a slow upstream is not worth waiting out.
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        pending,
        ...(last ? [new Promise((resolve) => (timer = setTimeout(resolve, patienceMs)))] : []),
      ]);
      clearTimeout(timer);
    }
    return last;
  };
}
