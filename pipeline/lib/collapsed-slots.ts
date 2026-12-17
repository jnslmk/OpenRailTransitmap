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
 *
 * The shared slot sits in the middle of the other members rather than where
 * the first long-distance line happened to be. A bundle's long-distance lines
 * are scattered through it, and which line comes first changes with every
 * local train that joins on its left, so a slot placed there swings from one
 * side of the bundle to the other along the corridor - a red stripe cutting
 * diagonally across everything else. In the middle it moves by half a pitch
 * for each line that joins, like the bundle itself.
 */
export function collapsedSlots(members: readonly SlotMember[]): Map<string, number> {
  const longDistance = members.filter((member) => member.mode === 'longdistance');
  const collapse = longDistance.length >= 3;
  const others = collapse ? members.filter((member) => member.mode !== 'longdistance') : members;
  const groups: SlotMember[][] = others.map((member) => [member]);
  if (collapse) groups.splice(Math.floor(others.length / 2), 0, longDistance);
  const result = new Map<string, number>();
  groups.forEach((group, index) => {
    for (const member of group) result.set(member.id, slotOffset(index, groups.length));
  });
  return result;
}
