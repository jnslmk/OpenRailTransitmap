/** What went wrong with a planner request, in the kinds a rider can act on. */
import { LiveDataError, type LiveDataReason } from './live.ts';

export type PlanFailure =
  | { kind: 'offline' | Exclude<LiveDataReason, 'out-of-range'> }
  | { kind: 'out-of-range'; from: string; to: string };

/** `online` is `navigator.onLine`, which is only to be believed when false. */
export function planFailure(err: unknown, online: boolean): PlanFailure {
  const reason = err instanceof LiveDataError ? err.reason : 'other';
  if (reason === 'out-of-range') {
    const [from, to] = (err as LiveDataError).window!;
    return { kind: reason, from, to };
  }
  return { kind: reason === 'unreachable' && !online ? 'offline' : reason };
}
