import type { LineRecord } from './registry.ts';

export const refKey = (ref: string) => ref.toLowerCase().replace(/\s+/g, '');

/** Match the way riders write references, even when two networks space them differently. */
export function matchingLines<T extends Pick<LineRecord, 'name' | 'ref'>>(
  lines: T[],
  query: string,
): T[] {
  const q = query.trim().toLowerCase();
  const key = refKey(q);
  const exact: T[] = [],
    prefix: T[] = [],
    other: T[] = [];
  for (const line of lines) {
    const ref = refKey(line.ref);
    if (ref === key) exact.push(line);
    else if (ref.startsWith(key)) prefix.push(line);
    else if (ref.includes(key) || line.name.toLowerCase().includes(q)) other.push(line);
  }
  return [...exact, ...prefix, ...other];
}
