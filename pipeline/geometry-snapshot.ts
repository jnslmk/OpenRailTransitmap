/** Serializable pre-trim inputs and taper results for offline geometry investigations. */
import type { TaperResolution, TaperSegment } from './lib/taper.ts';

export function geometrySnapshot(
  segments: readonly TaperSegment[],
  resolution: Pick<TaperResolution, 'curves' | 'trims' | 'diagnostics'>,
) {
  return {
    version: 1,
    segments: segments.map(({ lineIds, chains, slots }) => ({
      lineIds,
      chains,
      slots: Object.fromEntries(slots),
    })),
    curves: resolution.curves,
    trims: [...resolution.trims].map(([segment, chains]) => ({
      segment,
      chains: [...chains].map(([chain, lines]) => ({ chain, lines: Object.fromEntries(lines) })),
    })),
    diagnostics: resolution.diagnostics,
  };
}
