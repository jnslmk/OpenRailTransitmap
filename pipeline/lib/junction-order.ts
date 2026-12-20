import type { Mode } from '../../shared/lnvg.ts';
import { resolveTapers, type EndRef, type JunctionDecision, type TaperSegment } from './taper.ts';

const chainKey = ({ segIdx, chainIdx }: EndRef) => `${segIdx}:${chainIdx}`;
const endKey = (end: EndRef) => `${chainKey(end)}:${Number(end.atStart)}`;

interface Junction {
  a: EndRef;
  b: EndRef;
  lines: Set<string>;
  connected: Set<string>;
  kind: JunctionDecision['kind'];
}

type Slots = ReadonlyMap<string, number>;

function inversions(junction: Junction, a: Slots, b: Slots): number {
  const lines = [...junction.lines];
  const sign = junction.a.atStart === junction.b.atStart ? -1 : 1;
  let crossings = 0;
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const first = lines[i];
      const second = lines[j];
      if (sign * (a.get(first)! - a.get(second)!) * (b.get(first)! - b.get(second)!) < 0) {
        crossings++;
      }
    }
  }
  return crossings;
}

/**
 * At a three-way junction even co-oriented chains can face the wrong way for
 * one of the pairs. Reorder only the lines that actually continue together
 * and keep the same slots. Accept a change if it removes a crossing and does
 * not increase the inversion count at another recorded continuation of the chain.
 */
export function orderJunctionLanes(
  segments: readonly TaperSegment[],
  modes: ReadonlyMap<string, Mode>,
  decisions: readonly JunctionDecision[],
): TaperSegment[] {
  const byEnds = new Map<string, Junction>();
  for (const { a, b, lineId, outcome, kind } of decisions) {
    if (
      chainKey(a) === chainKey(b) ||
      !['taper', 'zero-trim', 'same-slot', 'mirror-flip'].includes(outcome)
    ) {
      continue;
    }
    const [first, second] = endKey(a) < endKey(b) ? [a, b] : [b, a];
    const id = `${endKey(first)}>${endKey(second)}`;
    const group = byEnds.get(id) ?? {
      a: first,
      b: second,
      lines: new Set<string>(),
      connected: new Set<string>(),
      kind,
    };
    group.lines.add(lineId);
    if (outcome !== 'mirror-flip') group.connected.add(lineId);
    byEnds.set(id, group);
  }

  const junctions = [...byEnds.values()];
  const neighbors = new Map<string, Junction[]>();
  for (const junction of junctions) {
    for (const end of [junction.a, junction.b]) {
      const key = chainKey(end);
      const connected = neighbors.get(key);
      if (connected) connected.push(junction);
      else neighbors.set(key, [junction]);
    }
  }

  const canTaper = (junction: Junction, lineId: string, a: Slots, b: Slots) => {
    const routePart = (end: EndRef, slots: Slots): TaperSegment => ({
      lineIds: [lineId],
      chains: [segments[end.segIdx].chains[end.chainIdx]],
      slots,
    });
    const check: JunctionDecision[] = [];
    resolveTapers([routePart(junction.a, a), routePart(junction.b, b)], modes, check);
    return check.some((join) => {
      const first = join.a.segIdx === 0 ? join.a : join.b;
      const second = join.a.segIdx === 0 ? join.b : join.a;
      return (
        first.atStart === junction.a.atStart &&
        second.atStart === junction.b.atStart &&
        ['taper', 'zero-trim', 'same-slot'].includes(join.outcome)
      );
    });
  };
  const changed = new Map<string, Slots>();
  const slots = (end: EndRef) => changed.get(chainKey(end)) ?? segments[end.segIdx].slots;
  const score = (group: Junction) => inversions(group, slots(group.a), slots(group.b));
  const isLongDistance = (id: string) => modes.get(id) === 'longdistance';
  for (;;) {
    let improvements = 0;
    const crossings = junctions
      .map((group) => ({ group, count: score(group) }))
      .filter(({ count }) => count > 0)
      .sort((a, b) => b.count - a.count);
    for (const { group } of crossings) {
      if (score(group) === 0) continue;
      let best: { key: string; updated: Slots; gain: number } | undefined;
      for (const [end, other] of [
        [group.a, group.b],
        [group.b, group.a],
      ]) {
        const key = chainKey(end);
        const current = slots(end);
        const otherSlots = slots(other);
        const sign = end.atStart === other.atStart ? -1 : 1;
        const lines = [...group.lines].sort(
          (a, b) => sign * (otherSlots.get(a)! - otherSlots.get(b)!),
        );
        const values = lines.map((id) => current.get(id)!).sort((a, b) => a - b);
        const updated = new Map(current);
        lines.forEach((id, i) => updated.set(id, values[i]));

        const consider = (updated: Slots): boolean => {
          // The compact frame shares one stripe for the long-distance block.
          const order = [...updated.keys()].sort((a, b) => updated.get(a)! - updated.get(b)!);
          const first = order.findIndex(isLongDistance);
          const count = order.filter(isLongDistance).length;
          if (first >= 0 && !order.slice(first, first + count).every(isLongDistance)) return false;

          let gain = 0;
          for (const adjacent of neighbors.get(key)!) {
            const a = chainKey(adjacent.a) === key ? updated : slots(adjacent.a);
            const b = chainKey(adjacent.b) === key ? updated : slots(adjacent.b);
            const sign = adjacent.a.atStart === adjacent.b.atStart ? -1 : 1;
            // A join at a tight turn may already be continuous even
            // when its centerline cannot fit a taper to another slot.
            const losesJoin = [...adjacent.connected].some(
              (id) =>
                (a.get(id) !== slots(adjacent.a).get(id) ||
                  b.get(id) !== slots(adjacent.b).get(id)) &&
                (adjacent.kind === 'near' || a.get(id) !== sign * b.get(id)!) &&
                !canTaper(adjacent, id, a, b),
            );
            const saved = score(adjacent) - inversions(adjacent, a, b);
            if (losesJoin || saved < 0) return false;
            gain += saved;
          }
          if (gain > (best?.gain ?? 0)) best = { key, updated, gain };
          return gain > 0;
        };
        if (consider(updated)) continue;
        // A whole reorder can be blocked by a lane that must stay put at
        // the far end. Try removing individual inversions around it.
        for (let i = 0; i < lines.length; i++) {
          for (let j = i + 1; j < lines.length; j++) {
            const first = lines[i];
            const second = lines[j];
            const from = current.get(first)!;
            const to = current.get(second)!;
            if (from <= to) continue;
            const swapped = new Map(current);
            swapped.set(first, to);
            swapped.set(second, from);
            consider(swapped);
          }
        }
      }
      if (!best) continue;
      changed.set(best.key, best.updated);
      improvements++;
    }
    if (improvements === 0) break;
  }

  return segments.flatMap((segment, segIdx) => {
    const unchanged: TaperSegment['chains'][number][] = [];
    const result: TaperSegment[] = [];
    segment.chains.forEach((chain, chainIdx) => {
      const slots = changed.get(`${segIdx}:${chainIdx}`);
      if (slots) result.push({ lineIds: segment.lineIds, chains: [chain], slots });
      else unchanged.push(chain);
    });
    if (unchanged.length) result.push({ ...segment, chains: unchanged });
    return result;
  });
}
