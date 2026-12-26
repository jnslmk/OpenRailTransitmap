/**
 * Puts the model of late trains that its workflow last published in place of the committed one,
 * if this version of the app can use it.
 *
 * The model comes from a branch of its own (delay-model.sh), so it can be from before or after a
 * change to what `src/likely-late.ts` feeds it. The site must not go out with one it cannot read.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { predictLate, type LateInput, type LateModel } from '../src/likely-late.ts';

const COMMITTED = 'data/likely-late.json';
/** Two weeks are four missed refreshes, or as many refused. */
const OLD_DAYS = 14;

/** One train of each kind the model tells apart, on a line it knows. */
function samples(model: LateModel): LateInput[] {
  const train: LateInput = {
    category: 'regional',
    line: Object.keys(model.lines)[0] ?? '',
    eva: 8000152,
    lead: 20,
    hour: 8,
    day: 'weekday',
    shown: 0,
    ends: false,
    ride: 30,
    here: [2],
    around: [1, 0, 4],
  };
  return [
    train,
    { ...train, category: 'sbahn', day: 'sunday', hour: 23, line: 'none' },
    { ...train, seen: { delay: 6, run: 15 } },
    { ...train, ride: 0, incoming: { delay: 12, gap: 8, arrived: false } },
  ];
}

/** Why the app cannot use a model, or null if it can. */
export function unusable(model: LateModel): string | null {
  try {
    if (!/^\d{4}-\d\d-\d\d$/.test(model.version)) return 'it has no date';
    for (const input of samples(model)) {
      const said = predictLate(model, input);
      if (!said || !(said.chance >= 0 && said.chance <= 1) || !(Math.abs(said.expected) < 120))
        return `it says ${JSON.stringify(said)} of a train`;
    }
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** Which of the two to ship, and what is worth a warning. */
export function choose(
  committed: LateModel,
  published: LateModel | null,
  now: Date,
): { model: LateModel; warnings: string[] } {
  const warnings: string[] = [];
  const problem = published && unusable(published);
  if (problem) warnings.push(`The published late-train model does not fit this app: ${problem}`);
  const model =
    published && !problem && published.version >= committed.version ? published : committed;
  const days = Math.floor((+now - Date.parse(model.version)) / 86_400_000);
  if (days > OLD_DAYS) warnings.push(`The late-train model has learned nothing for ${days} days`);
  return { model, warnings };
}

function read(file: string): LateModel | null {
  try {
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as LateModel) : null;
  } catch {
    console.log(`::warning::${file} is not a model`);
    return null;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const committed = read(COMMITTED)!;
  const published = read(process.argv[2]);
  const { model, warnings } = choose(committed, published, new Date());
  for (const warning of warnings) console.log(`::warning::${warning}`);
  if (model !== committed) writeFileSync(COMMITTED, readFileSync(process.argv[2]));
  console.log(
    `==> ${model === committed ? 'committed' : 'published'} model, up to ${model.version}`,
  );
}
