import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { appendLog, readLog, type ClosureEvent } from './closures.ts';

const script = resolve('pipeline/closure-log.sh');
const DIR = 'data/closure-log';
const SINGLE = 'data/closure-log.jsonl';

/** An event as the job writes one, `t` first. */
const event = (t: string, id: string) => JSON.stringify({ t, e: 'withdrawn', id }) + '\n';
const SEED = event('2026-08-22', 'seed');

function sandbox(seed: Record<string, string> = { [`${DIR}/2026-08.jsonl`]: SEED }) {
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
    execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' });
  const origin = join(dir, 'origin.git');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  const main = join(dir, 'seed');
  git(dir, 'init', '-q', '-b', 'main', main);
  for (const [file, text] of Object.entries({ ...seed, README: 'code\n' })) {
    mkdirSync(dirname(join(main, file)), { recursive: true });
    writeFileSync(join(main, file), text);
  }
  git(main, 'add', '.');
  git(main, 'commit', '-qm', 'seed');
  git(main, 'push', '-q', `file://${origin}`, 'main');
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
    /** The files on the branch, and the log they make. */
    branch() {
      const files = git(origin, 'ls-tree', '-r', '--name-only', 'closure-log').trim().split('\n');
      return {
        files,
        log: files.map((file) => git(origin, 'show', `closure-log:${file}`)).join(''),
        commits: Number(git(origin, 'rev-list', '--count', 'closure-log')),
      };
    },
    /** Put a single-file log on the branch, as the job did before the months. */
    single(text: string) {
      const from = join(dir, 'old');
      git(dir, 'init', '-q', '-b', 'closure-log', from);
      mkdirSync(join(from, 'data'));
      writeFileSync(join(from, SINGLE), text);
      git(from, 'add', '.');
      git(from, 'commit', '-qm', 'old layout');
      git(from, 'push', '-q', `file://${origin}`, 'closure-log');
    },
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
}

const month = (dir: string, name: string) => join(dir, DIR, `${name}.jsonl`);

test('the log is carried from run to run on its own branch, and main is left alone', () => {
  const s = sandbox();
  try {
    const main = s.git(s.origin, 'rev-parse', 'main');
    const days = ['2026-08-23', '2026-09-01'];
    for (const day of days) {
      const dir = s.checkout();
      assert.equal(s.run(dir, 'pull').status, 0);
      appendFileSync(month(dir, day.slice(0, 7)), event(day, day));
      const pushed = s.run(dir, 'push');
      assert.equal(pushed.status, 0, pushed.stderr);
    }
    const branch = s.branch();
    assert.deepEqual(branch.files, [`${DIR}/2026-08.jsonl`, `${DIR}/2026-09.jsonl`]);
    assert.equal(branch.log, SEED + days.map((day) => event(day, day)).join(''));
    assert.equal(branch.commits, 2);
    assert.equal(s.git(s.origin, 'rev-parse', 'main'), main);

    // A day without news makes no commit.
    const quiet = s.checkout();
    s.run(quiet, 'pull');
    assert.match(s.run(quiet, 'push').stdout, /no change/);
    assert.equal(s.branch().commits, 2);
  } finally {
    s.done();
  }
});

test('a single-file branch is carried over by month, without losing a byte', () => {
  const old =
    SEED + event('2026-08-31', 'late') + event('2026-09-01', 'a') + event('2027-01-02', 'b');
  // Whatever main was seeded with gives way to the branch.
  const s = sandbox({ [`${DIR}/2026-12.jsonl`]: event('2026-12-01', 'seed-only') });
  try {
    s.single(old);
    const dir = s.checkout();
    const pulled = s.run(dir, 'pull');
    assert.equal(pulled.status, 0, pulled.stderr);
    assert.deepEqual(readdirSync(join(dir, DIR)), [
      '2026-08.jsonl',
      '2026-09.jsonl',
      '2027-01.jsonl',
    ]);
    assert.ok(!existsSync(join(dir, SINGLE)));
    assert.deepEqual(readdirSync(join(dir, 'data')), ['closure-log'], 'nothing left behind');

    // The next push replaces the single file, news or none.
    const pushed = s.run(dir, 'push');
    assert.equal(pushed.status, 0, pushed.stderr);
    const branch = s.branch();
    assert.deepEqual(branch.files, [
      `${DIR}/2026-08.jsonl`,
      `${DIR}/2026-09.jsonl`,
      `${DIR}/2027-01.jsonl`,
    ]);
    assert.equal(branch.log, old);
    assert.equal(branch.commits, 2, 'on top of the old history');

    const next = s.checkout();
    s.run(next, 'pull');
    appendFileSync(month(next, '2027-01'), event('2027-01-03', 'c'));
    assert.equal(s.run(next, 'push').status, 0);
    assert.equal(s.branch().log, old + event('2027-01-03', 'c'));
  } finally {
    s.done();
  }
});

test('a single-file log that cannot be split exactly is left alone', () => {
  for (const old of [SEED + 'not an event\n', SEED.trimEnd()]) {
    const s = sandbox();
    try {
      s.single(old);
      const dir = s.checkout();
      const pulled = s.run(dir, 'pull');
      assert.notEqual(pulled.status, 0, old);
      assert.deepEqual(readdirSync(join(dir, DIR)), ['2026-08.jsonl'], 'the seed is untouched');
      assert.equal(s.git(s.origin, 'show', `closure-log:${SINGLE}`), old);
    } finally {
      s.done();
    }
  }
});

test('a push that would drop or change a logged event is refused', () => {
  const s = sandbox();
  try {
    const first = s.checkout();
    s.run(first, 'pull');
    appendFileSync(month(first, '2026-08'), event('2026-08-23', 'one'));
    assert.equal(s.run(first, 'push').status, 0);

    const dir = s.checkout();
    s.run(dir, 'pull');
    writeFileSync(month(dir, '2026-08'), event('2026-08-23', 'one'));
    const pushed = s.run(dir, 'push');
    assert.notEqual(pushed.status, 0);
    assert.match(pushed.stderr, /drop or change/);
    assert.equal(s.branch().log, SEED + event('2026-08-23', 'one'));

    rmSync(join(dir, DIR), { recursive: true });
    assert.notEqual(s.run(dir, 'push').status, 0, 'nor may an empty log replace it');
  } finally {
    s.done();
  }
});

test('a run that lost the race is refused, not merged over the other', () => {
  const s = sandbox();
  try {
    const [first, late] = [s.checkout(), s.checkout()];
    s.run(first, 'pull');
    appendFileSync(month(first, '2026-08'), event('2026-08-23', 'one'));
    s.run(first, 'push');
    s.run(late, 'pull');
    s.run(first, 'pull');
    appendFileSync(month(first, '2026-08'), event('2026-08-24', 'two'));
    assert.equal(s.run(first, 'push').status, 0);
    appendFileSync(month(late, '2026-08'), event('2026-08-24', 'other'));
    assert.notEqual(s.run(late, 'push').status, 0);
    assert.doesNotMatch(s.branch().log, /other/);
    assert.match(s.branch().log, /two/);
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
    assert.equal(readFileSync(month(dir, '2026-08'), 'utf8'), SEED);
  } finally {
    s.done();
  }
});

test('a branch with no log at a known path fails pull and push', () => {
  const s = sandbox();
  try {
    const dir = s.checkout();
    const other = s.checkout();
    mkdirSync(join(other, 'renamed'));
    writeFileSync(join(other, 'renamed', '2026-08.jsonl'), SEED);
    s.git(other, 'checkout', '-q', '--orphan', 'closure-log');
    s.git(other, 'rm', '-qrf', '.');
    mkdirSync(join(other, 'renamed'), { recursive: true });
    writeFileSync(join(other, 'renamed', '2026-08.jsonl'), SEED);
    s.git(other, 'add', 'renamed');
    s.git(other, 'commit', '-qm', 'rearranged');
    s.git(other, 'push', '-q', 'origin', 'closure-log');

    const pulled = s.run(dir, 'pull');
    assert.notEqual(pulled.status, 0);
    assert.match(pulled.stderr, /no closure log/);
    assert.equal(readFileSync(month(dir, '2026-08'), 'utf8'), SEED);

    // Fetch the branch ref so push hits the branch_log guard directly.
    s.git(dir, 'fetch', '-q', 'origin', 'refs/heads/closure-log:refs/closure-log/head');
    appendFileSync(month(dir, '2026-12'), event('2026-12-01', 'new'));
    const pushed = s.run(dir, 'push');
    assert.notEqual(pushed.status, 0);
    assert.match(pushed.stderr, /no closure log/);
  } finally {
    s.done();
  }
});

test('a zero-byte log on the branch fails pull and leaves the seed intact', () => {
  const s = sandbox();
  try {
    s.single('');
    const dir = s.checkout();
    const pulled = s.run(dir, 'pull');
    assert.notEqual(pulled.status, 0);
    assert.match(pulled.stderr, /empty closure log/);
    assert.equal(readFileSync(month(dir, '2026-08'), 'utf8'), SEED);
  } finally {
    s.done();
  }
});

test('events are appended to the month they were logged in and read back in order', () => {
  const dir = mkdtempSync(join(tmpdir(), 'closure-log-'));
  try {
    const events: ClosureEvent[] = [
      { t: '2026-12-31', e: 'withdrawn', id: 'a' },
      { t: '2027-01-01', e: 'withdrawn', id: 'b' },
    ];
    appendLog(events, `${dir}/log`);
    appendLog([{ t: '2027-01-02', e: 'withdrawn', id: 'c' }], `${dir}/log`);
    assert.deepEqual(readdirSync(`${dir}/log`), ['2026-12.jsonl', '2027-01.jsonl']);
    assert.deepEqual(
      readLog(`${dir}/log`).map((e) => e.id),
      ['a', 'b', 'c'],
    );
    assert.deepEqual(readLog(`${dir}/absent`), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the committed log reads as one', () => {
  assert.ok(readdirSync(DIR).every((name) => /^\d{4}-\d{2}\.jsonl$/.test(name)));
  const log = readLog();
  assert.ok(log.length > 13_000);
  assert.ok(log.every((e, i) => !i || e.t >= log[i - 1].t));
});
