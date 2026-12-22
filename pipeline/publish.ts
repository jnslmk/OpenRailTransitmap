/**
 * Copy the committed data the site serves into public/.
 *
 * The punctuality scores are split on the way: whole, they are 5 MB of JSON for
 * a panel that shows one line. The app reads `punctuality/index.json` for what
 * is scored, one file per line for the scores, and `longdistance.json` for the
 * planner, which matches a long-distance train against every such line at once.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { withSampled, type PunctualityFile, type PunctualityIndex } from '../src/punctuality.ts';
import { writeLineFiles } from './lib/line-files.ts';

const read = (name: string) => JSON.parse(readFileSync(`data/${name}`, 'utf8')) as PunctualityFile;

mkdirSync('public', { recursive: true });
for (const name of ['lines.json', 'operator-logos.json']) {
  copyFileSync(`data/${name}`, `public/${name}`);
}

const { lines, ...meta } = withSampled(read('punctuality.json'), read('punctuality-local.json'));
const entries = Object.entries(lines);
const dir = 'public/punctuality';
const files = writeLineFiles(
  dir,
  entries.map(([id, score]) => [id, { score }]),
);
const index: PunctualityIndex = {
  ...meta,
  counts: Object.fromEntries(entries.map(([id, score]) => [id, score.aggregate.n])),
};
writeFileSync(`${dir}/index.json`, JSON.stringify(index));
writeFileSync(
  `${dir}/longdistance.json`,
  JSON.stringify(Object.fromEntries(entries.filter(([id]) => id.startsWith('longdistance|')))),
);
console.log(`==> punctuality: ${files} lines`);
