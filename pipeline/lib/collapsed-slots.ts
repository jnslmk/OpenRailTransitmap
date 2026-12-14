import type { Mode } from '../../shared/lnvg.ts';
import { slotOffset } from './taper.ts';

export interface SlotMember {
  id: string;
  mode: Mode;
}

/**
 * Assign a centred slot frame to the currently visible corridor members.
 * All long-distance members share one slot when at least three are present.
 * The caller must pass the members in physical slot order and apply filters
 * before calling this function.
 */
export function collapsedSlots(members: readonly SlotMember[]): Map<string, number> {
  const longDistanceCount = members.filter((member) => member.mode === 'longdistance').length;
  const collapse = longDistanceCount >= 3;
  const groups: SlotMember[][] = [];
  let longDistanceGroup: SlotMember[] | undefined;
  for (const member of members) {
    if (collapse && member.mode === 'longdistance') {
      if (!longDistanceGroup) {
        longDistanceGroup = [];
        groups.push(longDistanceGroup);
      }
      longDistanceGroup.push(member);
    } else {
      groups.push([member]);
    }
  }
  const result = new Map<string, number>();
  groups.forEach((group, index) => {
    for (const member of group) result.set(member.id, slotOffset(index, groups.length));
  });
  return result;
}
