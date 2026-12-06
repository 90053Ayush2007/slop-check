import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commitFile, makeDirtyBranch, makeRepo, makeTempDir } from './helpers.js';

const BIN = fileURLToPath(new URL('../bin/slop-check.js', import.meta.url));

function run(cwd, args, env = {}) {
  const result = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '', ...env },
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

test('--version prints the package version', () => {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(run(tmpdir(), ['--version']).stdout.trim(), version);
});

test('--help lists every flag', () => {
  const { stdout, code } = run(tmpdir(), ['--help']);
  assert.equal(code, 0);
  for (const flag of ['--staged', '--all', '--json', '--badge', '--max-score', '--ignore', '--list-rules', '--no-color', '--help', '--version']) {
    assert.ok(stdout.includes(flag), flag);
  }
});

test('--list-rules lists all 14 rules with weight and status', () => {
  const { stdout } = run(tmpdir(), ['--list-rules']);
  const rows = stdout.trim().split('\n');
  assert.equal(rows.length, 14);
  assert.match(stdout, /empty-catch\s+high\s+on/);
  assert.match(stdout, /ai-attribution\s+high\s+off/);
});

test('a dirty branch prints the score and exits 0', (t) => {
  const { stdout, code } = run(makeDirtyBranch(t), []);
  assert.equal(code, 0);
  assert.match(stdout, /Slop score: 25\/100/);
});

test('--max-score fails when the score is above it', (t) => {
  assert.equal(run(makeDirtyBranch(t), ['--max-score', '0']).code, 1);
  assert.equal(run(makeDirtyBranch(t), ['--max-score', '25']).code, 0);
});

test('--json prints parseable JSON', (t) => {
  const parsed = JSON.parse(run(makeDirtyBranch(t), ['--json']).stdout);
  assert.equal(parsed.score, 25);
  assert.equal(parsed.findings[0].rule, 'empty-catch');
});

test('--badge prints only the badge', (t) => {
  assert.equal(
    run(makeDirtyBranch(t), ['--badge']).stdout,
    '[![slop score](https://img.shields.io/badge/slop_score-25-yellow)](https://github.com/tisankanj/slop-check)\n',
  );
});

test('NO_COLOR and --no-color turn colour off', (t) => {
  assert.ok(!run(makeDirtyBranch(t), [], { NO_COLOR: '1' }).stdout.includes('\x1b['));
  assert.ok(!run(makeDirtyBranch(t), ['--no-color']).stdout.includes('\x1b['));
});

test('outside a git repo it exits 2 with one line', (t) => {
  const dir = makeTempDir(t, 'slop-check-cli-');
  const { code, stderr } = run(dir, []);
  assert.equal(code, 2);
  assert.equal(stderr, 'slop-check: not inside a git repository\n');
});

test('an unknown flag exits 2', () => {
  const { code, stderr } = run(tmpdir(), ['--nope']);
  assert.equal(code, 2);
  assert.match(stderr, /^slop-check: /);
});

test('--staged and --all together exit 2', (t) => {
  assert.equal(run(makeDirtyBranch(t), ['--staged', '--all']).code, 2);
});

test('--staged or --all with a base argument exit 2', (t) => {
  for (const flag of ['--staged', '--all']) {
    const { code, stderr } = run(makeDirtyBranch(t), [flag, 'develop']);
    assert.equal(code, 2);
    assert.equal(stderr, 'slop-check: a base only works without --staged or --all\n');
  }
});

test('maxScore from config is used and the flag wins', (t) => {
  const dir = makeDirtyBranch(t);
  writeFileSync(join(dir, '.slopcheckrc.json'), '{ "maxScore": 10 }');
  assert.equal(run(dir, []).code, 1);
  assert.equal(run(dir, ['--max-score', '50']).code, 0);
});

test('config warnings go to stderr', (t) => {
  const dir = makeDirtyBranch(t);
  writeFileSync(join(dir, '.slopcheckrc.json'), '{ "rules": { "nope": "off" } }');
  const { stderr, code } = run(dir, []);
  assert.equal(code, 0);
  assert.match(stderr, /slop-check: warning: unknown rule "nope"/);
});

test('--ignore skips matching paths in addition to config ignore', (t) => {
  const dir = makeRepo(t);
  const sloppy = 'try {\n  run();\n} catch (e) {}\n';
  mkdirSync(join(dir, 'vendor'), { recursive: true });
  commitFile(dir, 'vendor/a.js', sloppy);
  commitFile(dir, 'api.pb.go', 'if err != nil {}\n');
  commitFile(dir, 'cfg.js', sloppy);
  commitFile(dir, 'keep.js', sloppy);
  writeFileSync(join(dir, '.slopcheckrc.json'), '{ "ignore": ["cfg.js"] }');

  const { code, stdout } = run(dir, ['--all', '--json', '--ignore', 'vendor/**', '--ignore', '**/*.pb.go']);
  assert.equal(code, 0);
  const parsed = JSON.parse(stdout);
  assert.deepEqual(parsed.findings.map((f) => f.file), ['keep.js']);
});

test('an unexpected crash exits 2 and still prints its stack trace', (t) => {
  const dir = makeTempDir(t, 'slop-check-crash-');
  cpSync(fileURLToPath(new URL('../bin', import.meta.url)), join(dir, 'bin'), { recursive: true });
  cpSync(fileURLToPath(new URL('../src', import.meta.url)), join(dir, 'src'), { recursive: true });
  const result = spawnSync(process.execPath, [join(dir, 'bin', 'slop-check.js'), '--version'], {
    cwd: dir,
    encoding: 'utf8',
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /ENOENT/);
  assert.match(result.stderr, /at readVersion/);
});
