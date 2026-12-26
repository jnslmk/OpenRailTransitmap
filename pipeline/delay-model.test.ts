import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const script = resolve('pipeline/delay-model.sh');
const MODEL = 'data/likely-late.json';
const LOG = 'data/likely-late-log.jsonl';

/** The few commands of `gh` the script uses, on a folder. `sent` lists the uploads. */
const GH = `#!/usr/bin/env bash
set -euo pipefail
[[ -z "\${GH_DOWN:-}" ]] || { echo 'cannot reach GitHub' >&2; exit 1; }
rel="$GH_DIR/delay-model-data"
case "$1 $2" in
  'release list') [[ ! -d "$rel" ]] || echo delay-model-data ;;
  'release view') [[ -d "$rel" ]] ;;
  'release create') mkdir "$rel" ;;
  'release upload')
    for file in "\${@:4}"; do
      [[ "$file" == --clobber ]] || { cp "$file" "$rel/"; basename "$file" >> "$GH_DIR/sent"; }
    done ;;
  'release delete-asset') rm "$rel/$4" ;;
  'release download')
    for file in "$rel"/$5; do
      [[ -s "$file" ]] || { echo 'not uploaded' >&2; exit 1; }
      cp "$file" "$7/"
    done ;;
  api*) for file in "$rel"/*; do
      [[ -e "$file" ]] || continue
      state=uploaded; [[ -s "$file" ]] || state=starter
      jq -nc --arg name "$(basename "$file")" --arg state "$state" \
        --arg digest "sha256:$(sha256sum "$file" | cut -d' ' -f1)" '{name: $name, state: $state, digest: $digest}'
    done | jq -rs "{assets: .} | $4" ;;
  *) echo "unexpected: gh $*" >&2; exit 9 ;;
esac
`;

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'delay-model-'));
  const [bin, hub, origin] = ['bin', 'hub', 'origin.git'].map((name) => join(dir, name));
  mkdirSync(bin);
  mkdirSync(hub);
  writeFileSync(join(bin, 'gh'), GH);
  chmodSync(join(bin, 'gh'), 0o755);
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: dir,
    GH_DIR: hub,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'bot',
    GIT_AUTHOR_EMAIL: 'bot@example.com',
    GIT_COMMITTER_NAME: 'bot',
    GIT_COMMITTER_EMAIL: 'bot@example.com',
    DELAY_MODEL_RETRY_S: '0',
  };
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' });
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  const seed = join(dir, 'seed');
  git(dir, 'init', '-q', '-b', 'main', seed);
  mkdirSync(join(seed, 'data'));
  writeFileSync(join(seed, MODEL), '"seed"\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-qm', 'seed');
  git(seed, 'push', '-q', `file://${origin}`, 'main');
  let runs = 0;
  return {
    origin,
    git,
    /** A run of the workflow: a fresh checkout and an empty cache. */
    start() {
      const cwd = join(dir, `run-${runs}`);
      const cache = join(dir, `cache-${runs++}`);
      git(dir, 'clone', '-q', '--depth=1', `file://${origin}`, cwd);
      return {
        cwd,
        cache,
        run: (verb: string, more = {}) =>
          spawnSync('bash', [script, ...verb.split(' ')], {
            cwd,
            env: { ...env, DELAY_CACHE: cache, ...more },
            encoding: 'utf8',
          }),
        write(files: Record<string, string>) {
          for (const [name, text] of Object.entries(files)) {
            mkdirSync(join(cache, name, '..'), { recursive: true });
            writeFileSync(join(cache, name), text);
          }
        },
        publish(model: string, log: string) {
          writeFileSync(join(cwd, MODEL), model);
          writeFileSync(join(cwd, LOG), log);
        },
      };
    },
    /** What the release holds, and what was sent to it since the last time. */
    release() {
      const sent = join(hub, 'sent');
      const names = existsSync(sent) ? readFileSync(sent, 'utf8').trim().split('\n').sort() : [];
      rmSync(sent, { force: true });
      return { files: readdirSync(join(hub, 'delay-model-data')).sort(), sent: names };
    },
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test('the first run starts from the committed model, and the next from its own', () => {
  const s = sandbox();
  try {
    const main = s.git(s.origin, 'rev-parse', 'main');
    const first = s.start();
    const pulled = first.run('pull');
    assert.equal(pulled.status, 0, pulled.stderr);
    assert.equal(readFileSync(join(first.cwd, MODEL), 'utf8'), '"seed"\n');
    first.publish('"one"\n', '1\n');
    const pushed = first.run('push');
    assert.equal(pushed.status, 0, pushed.stderr);

    const second = s.start();
    assert.equal(second.run('pull').status, 0);
    assert.equal(readFileSync(join(second.cwd, MODEL), 'utf8'), '"one"\n');
    assert.match(second.run('push').stdout, /no change/);
    // Refused: the same model, one more line in the log.
    second.publish('"one"\n', '1\n2\n');
    assert.equal(second.run('push').status, 0);
    assert.equal(s.git(s.origin, 'show', `delay-model:${LOG}`), '1\n2\n');
    assert.equal(s.git(s.origin, 'rev-list', '--count', 'delay-model').trim(), '2');
    assert.equal(s.git(s.origin, 'rev-parse', 'main'), main);
  } finally {
    s.done();
  }
});

test('the site takes the model alone, and does without a branch', () => {
  const s = sandbox();
  try {
    const run = s.start();
    const none = run.run('model .work/model.json');
    assert.equal(none.status, 0, none.stderr);
    assert.ok(!existsSync(join(run.cwd, '.work/model.json')));

    run.publish('"one"\n', '1\n');
    run.run('push');
    const site = s.start();
    // GitHub's releases have no part in it.
    const taken = site.run('model .work/model.json', { GH_DOWN: '1' });
    assert.equal(taken.status, 0, taken.stderr);
    assert.equal(readFileSync(join(site.cwd, '.work/model.json'), 'utf8'), '"one"\n');
    assert.equal(readFileSync(join(site.cwd, MODEL), 'utf8'), '"seed"\n');

    s.git(site.cwd, 'remote', 'set-url', 'origin', `file://${s.origin}-gone`);
    assert.notEqual(site.run('model .work/other.json').status, 0);
    assert.ok(!existsSync(join(site.cwd, '.work/other.json')));
  } finally {
    s.done();
  }
});

test('a run that lost the race is refused', () => {
  const s = sandbox();
  try {
    const [one, other] = [s.start(), s.start()];
    one.run('pull');
    other.run('pull');
    one.publish('"one"\n', '1\n');
    other.publish('"other"\n', '1\n');
    assert.equal(one.run('push').status, 0);
    assert.notEqual(other.run('push').status, 0);
    assert.equal(s.git(s.origin, 'show', `delay-model:${MODEL}`), '"one"\n');
  } finally {
    s.done();
  }
});

test('tables go from run to run, only what changed is sent, and what is over is deleted', () => {
  const s = sandbox();
  try {
    const first = s.start();
    first.write({
      'tables/moments-2025-11.parquet': 'old',
      'tables/moments-2026-11.parquet': 'm',
      'tables/usual-2026-11.parquet': 'u',
      'tables/fetches-2026-11.raw.parquet': 'f',
      'tables/snaps-2026-11.0.parquet': 'left over from a failed run',
      'raw-parts/2026-11/plan-1.parquet': 'raw',
    });
    const stored = first.run('store');
    assert.equal(stored.status, 0, stored.stderr);
    const all = [
      'fetches-2026-11.raw.parquet',
      'moments-2025-11.parquet',
      'moments-2026-11.parquet',
      'raw-parts-2026-11.tar',
      'usual-2026-11.parquet',
    ];
    assert.deepEqual(s.release(), { files: all, sent: all });

    const second = s.start();
    const pulled = second.run('pull');
    assert.equal(pulled.status, 0, pulled.stderr);
    const raw = join(second.cache, 'raw-parts/2026-11/plan-1.parquet');
    assert.equal(readFileSync(raw, 'utf8'), 'raw');
    assert.equal(second.run('store').status, 0);
    assert.deepEqual(s.release(), { files: all, sent: [] });

    rmSync(join(second.cache, 'raw-parts/2026-11'), { recursive: true });
    rmSync(join(second.cache, 'tables/moments-2025-11.parquet'));
    rmSync(join(second.cache, 'tables/fetches-2026-11.raw.parquet'));
    second.write({ 'tables/moments-2026-12.parquet': 'new' });
    assert.equal(second.run('store').status, 0);
    assert.deepEqual(s.release(), {
      files: ['moments-2026-11.parquet', 'moments-2026-12.parquet', 'usual-2026-11.parquet'],
      sent: ['moments-2026-12.parquet'],
    });
  } finally {
    s.done();
  }
});

test('a file whose upload was cut short is deleted, and does not stop the run', () => {
  const s = sandbox();
  try {
    const first = s.start();
    first.write({ 'tables/moments-2026-10.parquet': 'm', 'tables/moments-2026-11.parquet': '' });
    assert.equal(first.run('store').status, 0);
    const second = s.start();
    const pulled = second.run('pull');
    assert.equal(pulled.status, 0, pulled.stderr);
    assert.match(pulled.stdout, /moments-2026-11\.parquet was only partly uploaded/);
    assert.deepEqual(readdirSync(join(second.cache, 'tables')), ['moments-2026-10.parquet']);
    assert.deepEqual(s.release().files, ['moments-2026-10.parquet']);
  } finally {
    s.done();
  }
});

test('nothing is started over because GitHub could not be asked', () => {
  const s = sandbox();
  try {
    const first = s.start();
    first.write({ 'tables/moments-2026-11.parquet': 'm' });
    first.run('store');
    const run = s.start();
    assert.notEqual(run.run('pull', { GH_DOWN: '1' }).status, 0);
    assert.notEqual(run.run('store').status, 0, 'an empty cache must not empty the release');
    assert.deepEqual(s.release().files, ['moments-2026-11.parquet']);
    s.git(run.cwd, 'remote', 'set-url', 'origin', `file://${s.origin}-gone`);
    const pulled = run.run('pull');
    assert.notEqual(pulled.status, 0);
    assert.doesNotMatch(pulled.stdout, /starting from/);
  } finally {
    s.done();
  }
});
