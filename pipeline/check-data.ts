/**
 * Did this data build have all of its upstreams?
 *
 * Every one of them may be down without failing the build, and most leave a
 * well-formed file with nothing in it when they are. Such a build is fine to
 * deploy but not to reuse for the pushes that follow (see build.yml), so this
 * looks at what was read. Operator logos are left out: Commons lacking one file
 * is ordinary, and the panel is complete without it.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { archive, feeds } from './diversions.ts';

function read<T>(file: string): Partial<T> {
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Partial<T>) : {};
}

/** What the build in `work` had to do without. */
export function missingSources(work: string): string[] {
  const missing: string[] = [];
  const plan = read<{ day: string; closures: unknown[] }>(`${work}/build/closures.json`);
  if (!plan.closures?.length) missing.push('construction plan');
  const zips = existsSync(`${work}/build`) ? readdirSync(`${work}/build`) : [];
  for (const feed of feeds) {
    const name = archive(feed, plan.day ?? '')
      .split('/')
      .pop()!;
    if (!zips.includes(name)) missing.push(`${feed} timetable`);
  }
  if (!read<{ lines: unknown[] }>(`${work}/build/coach.json`).lines?.length) {
    missing.push('coach network');
  }
  if (!read<{ lines: unknown[] }>(`${work}/build/bus-meta.json`).lines?.length) {
    missing.push('bus network');
  }
  return missing;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const missing = missingSources(process.env.WORK_DIR ?? '.work');
  console.log(missing.length ? `==> built without: ${missing.join(', ')}` : '==> all sources read');
  process.exitCode = missing.length ? 1 : 0;
}
