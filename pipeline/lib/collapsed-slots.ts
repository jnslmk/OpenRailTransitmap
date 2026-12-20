import type { Mode } from '../../shared/lnvg.ts';
import { slotOffset } from './taper.ts';

export interface SlotMember {
  id: string;
  mode: Mode;
}

/**
 * Compact the long-distance block in place. The bundle stays centred, and a
 * local line keeps its side of the block even when other lines join or leave.
 */
export function collapsedSlots(members: readonly SlotMember[]): Map<string, number> {
  const longDistance = members.filter((member) => member.mode === 'longdistance');
  const collapsed = longDistance.length >= 3;
  const count = collapsed ? members.length - longDistance.length + 1 : members.length;
  const result = new Map<string, number>();
  let next = 0;
  let shared: number | undefined;
  for (const { id, mode } of members) {
    if (collapsed && mode === 'longdistance') {
      shared ??= slotOffset(next++, count);
      result.set(id, shared);
    } else {
      result.set(id, slotOffset(next++, count));
    }
  }
  return result;
}
