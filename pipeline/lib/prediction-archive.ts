import { spawn } from 'node:child_process';
import { createWriteStream, existsSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';

import { splitCsvLine } from './gtfs-csv.ts';

export async function zipRows(
  zip: string,
  member: string,
  row: (line: string) => void,
): Promise<void> {
  const unzip = spawn('unzip', ['-p', zip, member], { stdio: ['ignore', 'pipe', 'inherit'] });
  const done = new Promise<number | null>((resolve) => unzip.on('close', resolve));
  for await (const line of createInterface({ input: unzip.stdout, crlfDelay: Infinity })) row(line);
  const code = await done;
  if (code !== 0) throw new Error(`unzip ${member} from ${zip} exited ${code}`);
}

export function zipTables(zip: string, { skipEmpty = false } = {}) {
  return async (member: string, row: (get: (column: string) => string) => void): Promise<void> => {
    let head: string[] | null = null;
    await zipRows(zip, member, (raw) => {
      const line = skipEmpty ? raw.replace(/\r$/, '') : raw;
      if (skipEmpty && !line) return;
      const fields = splitCsvLine(line);
      if (!head) head = fields.map((h) => h.replace(/^\uFEFF/, ''));
      else row((column) => fields[head!.indexOf(column)] ?? '');
    });
  };
}

export async function downloadArchive(
  url: string,
  path: string,
  retryDelayMs: number,
): Promise<void> {
  if (existsSync(path)) return;
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': 'everyline-maps-pipeline' } });
      if (!res.ok || !res.body) throw new Error(`${res.status} ${url}`);
      await pipeline(
        Readable.fromWeb(res.body as ReadableStream),
        createWriteStream(`${path}.part`),
      );
      await rename(`${path}.part`, path);
      return;
    } catch (err) {
      if (attempt >= 4) throw err;
      console.warn(`  retrying ${url}: ${(err as Error).message}`);
      await new Promise((r) => setTimeout(r, attempt * retryDelayMs));
    }
  }
}
