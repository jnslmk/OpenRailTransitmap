import type { Mode } from '../../shared/lnvg.ts';
import { slotOffset } from './taper.ts';

export interface SlotMember {
  id: string;
  mode: Mode;
}

/**
 * Assign a centred slot frame to the currently visible corridor members.
 * The caller must pass the members in physical slot order and apply filters
 * before calling this function.
 *
 * Long-distance bands are centred in the compact frame: all of them share one
 * slot when at least three are present, and fewer keep individual slots next to
 * the middle. This keeps the long-distance frame in the middle of the bundle
 * whether a stretch collapses or not, so crossing the collapse threshold never
 * sweeps the red stripe or the local lines beside it across the bundle. In the
 * middle the shared slot moves by half a pitch for each line that joins, like
 * the bundle itself.
 */
export function collapsedSlots(members: readonly SlotMember[]): Map<string, number> {
  const longDistance = members.filter((member) => member.mode === 'longdistance');
  const others = members.filter((member) => member.mode !== 'longdistance');
  const groups: SlotMember[][] = others.map((member) => [member]);
  const insertAt = Math.floor(others.length / 2);
  if (longDistance.length >= 3) {
    groups.splice(insertAt, 0, longDistance);
  } else {
    for (let i = 0; i < longDistance.length; i++) {
      groups.splice(insertAt + i, 0, [longDistance[i]]);
    }
  }
  const result = new Map<string, number>();
  groups.forEach((group, index) => {
    for (const member of group) result.set(member.id, slotOffset(index, groups.length));
  });
  return result;
}
