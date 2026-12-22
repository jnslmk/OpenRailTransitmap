import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const script = resolve('pipeline/closure-log.sh');
const LOG = 'data/closure-log.jsonl';

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'closure-log-'));
  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'bot',
    GIT_AUTHOR_EMAIL: 'bot@example.com',
    GIT_COMMITTER_NAME: 'bot',
    GIT_COMMITTER_EMAIL: 'bot@example.com',
    CLOSURE_LOG_RETRY_S: '0',
  };
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  const origin = join(dir, 'origin.git');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  const seed = join(dir, 'seed');
  git(dir, 'init', '-q', '-b', 'main', seed);
  mkdirSync(join(seed, 'data'));
  writeFileSync(join(seed, LOG), 'seed\n');
  writeFileSync(join(seed, 'README'), 'code\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-qm', 'seed');
  git(seed, 'push', '-q', `file://${origin}`, 'main');
  let clones = 0;
  return {
    origin,
    git,
    /** A checkout as actions/checkout leaves one: main alone, one commit deep. */
    checkout() {
      const to = join(dir, `run-${clones++}`);
      git(dir, 'clone', '-q', '--depth=1', `file://${origin}`, to);
      return to;
    },
    run: (cwd: string, verb: string) =>
      spawnSync('bash', [script, verb], { cwd, env, encoding: 'utf8' }),
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
}

const append = (dir: string, line: string) =>
  writeFileSync(join(dir, LOG), readFileSync(join(dir, LOG), 'utf8') + line + '\n');

test('the log is carried from run to run on its own branch, and main is left alone', () => {
  const s = sandbox();
  try {
    const main = s.git(s.origin, 'rev-parse', 'main');
    for (const day of ['one', 'two']) {
      const dir = s.checkout();
      assert.equal(s.run(dir, 'pull').status, 0);
      append(dir, day);
      const pushed = s.run(dir, 'push');
      assert.equal(pushed.status, 0, pushed.stderr);
    }
    assert.equal(s.git(s.origin, 'show', `closure-log:${LOG}`), 'seed\none\ntwo');
    assert.equal(s.git(s.origin, 'ls-tree', '-r', '--name-only', 'closure-log'), LOG);
    assert.equal(s.git(s.origin, 'rev-list', '--count', 'closure-log'), '2');
    assert.equal(s.git(s.origin, 'rev-parse', 'main'), main);

    // A day without news makes no commit.
    const quiet = s.checkout();
    s.run(quiet, 'pull');
    assert.match(s.run(quiet, 'push').stdout, /no change/);
    assert.equal(s.git(s.origin, 'rev-list', '--count', 'closure-log'), '2');
  } finally {
    s.done();
  }
});

test('a run that lost the race is refused, not merged over the other', () => {
  const s = sandbox();
  try {
    const [first, late] = [s.checkout(), s.checkout()];
    s.run(first, 'pull');
    append(first, 'one');
    s.run(first, 'push');
    s.run(late, 'pull');
    s.run(first, 'pull');
    append(first, 'two');
    assert.equal(s.run(first, 'push').status, 0);
    append(late, 'other');
    assert.notEqual(s.run(late, 'push').status, 0);
    assert.equal(s.git(s.origin, 'show', `closure-log:${LOG}`), 'seed\none\ntwo');
  } finally {
    s.done();
  }
});

test('an unreachable origin is an error, not a missing branch', () => {
  const s = sandbox();
  try {
    const dir = s.checkout();
    s.git(dir, 'remote', 'set-url', 'origin', `file://${s.origin}-gone`);
    const pulled = s.run(dir, 'pull');
    assert.notEqual(pulled.status, 0);
    assert.doesNotMatch(pulled.stdout, /starting from/);
  } finally {
    s.done();
  }
});
