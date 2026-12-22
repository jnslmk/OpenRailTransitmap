/** One small file per line, so that opening a line does not fetch every line's data. */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { lineFile } from '../../shared/line-file.ts';

/** Replace `dir` with one JSON file per entry, named by `lineFile` and carrying its line id. */
export function writeLineFiles(dir: string, entries: Iterable<[string, object]>): number {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const names = new Map<string, string>();
  for (const [line, data] of entries) {
    const name = lineFile(line);
    const other = names.get(name);
    if (other !== undefined) throw new Error(`'${line}' and '${other}' share the file ${name}`);
    names.set(name, line);
    writeFileSync(`${dir}/${name}`, JSON.stringify({ line, ...data }));
  }
  return names.size;
}
