/** What went wrong with a planner request, in the kinds a rider can act on. */
import { LiveDataError, type LiveDataReason } from './live.ts';

export type PlanFailure =
  | { kind: 'offline' | Exclude<LiveDataReason, 'out-of-range' | 'too-far' | 'out-of-coverage'> }
  | { kind: 'out-of-range'; from: string; to: string }
  | { kind: 'too-far'; maxDistanceKm?: number }
  | { kind: 'out-of-coverage'; missingTiles?: string[] };

/** `online` is `navigator.onLine`, which is only to be believed when false. */
export function planFailure(err: unknown, online: boolean): PlanFailure {
  const reason = err instanceof LiveDataError ? err.reason : 'other';
  if (reason === 'out-of-range') {
    const [from, to] = (err as LiveDataError).window!;
    return { kind: reason, from, to };
  }
  if (reason === 'too-far') {
    return { kind: 'too-far', maxDistanceKm: (err as LiveDataError).maxDistanceKm };
  }
  if (reason === 'out-of-coverage') {
    const missingTiles = (err as LiveDataError).missingTiles;
    return missingTiles?.length
      ? { kind: 'out-of-coverage', missingTiles }
      : { kind: 'out-of-coverage' };
  }
  return { kind: reason === 'unreachable' && !online ? 'offline' : reason };
}

/** Whether retrying the exact same query can reasonably succeed. */
export function isRetryablePlanFailure(failure: PlanFailure): boolean {
  return (
    failure.kind !== 'out-of-range' &&
    failure.kind !== 'too-far' &&
    failure.kind !== 'out-of-coverage'
  );
}
