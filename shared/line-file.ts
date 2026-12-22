/**
 * The name of a line's own data file.
 *
 * Line ids carry pipes, slashes and umlauts, so they cannot be file names as
 * they are, and an index into the registry would name another line's file for a
 * reader whose cached registry is one deploy behind. Two 32-bit FNV-1a hashes
 * side by side are stable across builds; writers check for collisions, and every
 * file repeats the id it is for so a reader can check too.
 */
export function lineFile(id: string): string {
  const hash = (h: number) => {
    for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
    return (h >>> 0).toString(16).padStart(8, '0');
  };
  return `${hash(2166136261)}${hash(0x9747b28c)}.json`;
}
