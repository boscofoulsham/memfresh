import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { VERSION, main } from '../src/cli.js';
import { MAKE_DEMO, makeDemo, project, run, tmp } from './helpers.js';
import { execFileSync } from 'node:child_process';

const demo = makeDemo('dirty');
const clean = makeDemo('clean');
const A = (d) => ['--root', d.repo, '--claude-memory-dir', d.memory, '--no-user'];

const json = (args, o) => JSON.parse(run(args, o).stdout);

test('--version and --help work for the tool and every command', () => {
  assert.equal(run(['--version']).stdout.trim(), VERSION);
  assert.equal(run(['-V']).stdout.trim(), VERSION);
  assert.match(run(['--help']).stdout, /Usage:/);
  for (const c of ['check', 'list', 'snapshot', 'diff', 'init']) {
    const h = run([c, '--help']);
    assert.equal(h.code, 0, c);
    assert.match(h.stdout, new RegExp(`memfresh ${c}`), c);
    assert.equal(run([c, '--version']).stdout.trim(), VERSION, c);
  }
});

test('e2e: dirty demo reports every planted problem, exit 0 without --ci', () => {
  const r = run(A(demo));
  assert.equal(r.code, 0);
  assert.equal(r.stderr, '');
  const out = r.stdout;
  for (const needle of [
    'missing-script', '`npm run lint:fix` refers to a script that is not in package.json',
    'stale-reference', '`src/legacy/auth.ts` was renamed to `src/auth/login.ts`',
    'conflicting package manager: pnpm (AGENTS.md:4) vs npm (CLAUDE.md:6)',
    'conflicting indentation: spaces:2 (.cursor/rules/style.mdc:5) vs spaces:4 (AGENTS.md:5)',
    'conflicting Node version: node 18 (CLAUDE.md:21)',
    '"never use semicolons"',
    'duplicate', 'also appears in CLAUDE.md:18',
    'stale-age', '12 commits have touched',
    'lines 201-230 are never loaded',
    "exceeds Codex's 32.0 KiB project AGENTS.md limit",
  ]) assert.ok(out.includes(needle), `missing: ${needle}\n${out}`);
  assert.doesNotMatch(out, /\u001b/);
  assert.match(out, /\d+ findings: 3 errors, 5 warnings, 4 info\n?$/);
});

test('e2e: exit codes with --ci and --fail-on', () => {
  assert.equal(run([...A(demo), '--ci']).code, 1);
  assert.equal(run([...A(demo), '--fail-on', 'error']).code, 1);
  assert.equal(run([...A(demo), '--fail-on', 'warn']).code, 1);
  assert.equal(run([...A(demo), '--fail-on', 'error']).code, 1);
  assert.equal(run([...A(clean), '--ci']).code, 0);
  assert.equal(run([...A(clean), '--ci', '--fail-on', 'error']).code, 0);
});

test('--ci fails only on errors by default; --fail-on warn is the strict mode', () => {
  const dir = project({ 'CLAUDE.md': 'See `src/gone.ts` here.\n', 'src/a.ts': '' });
  assert.equal(run(['--root', dir, '--no-user']).code, 0);
  assert.equal(run(['--root', dir, '--no-user', '--ci']).code, 0, 'a missing-path warning does not fail the default gate');
  assert.equal(run(['--root', dir, '--no-user', '--ci', '--fail-on', 'error']).code, 0);
  assert.equal(run(['--root', dir, '--no-user', '--ci', '--fail-on', 'warn']).code, 1);
  const bad = project({ 'package.json': '{"scripts":{}}', 'CLAUDE.md': 'Run `npm run nope`.\n' });
  assert.equal(run(['--root', bad, '--no-user', '--ci']).code, 1, 'a missing script is an error');
});

test('e2e: clean demo has zero findings', () => {
  const r = run(A(clean));
  assert.match(r.stdout, /No findings\./);
  assert.match(r.stdout, /0 findings: 0 errors, 0 warnings, 0 info/);
  assert.deepEqual(json([...A(clean), '--json']).findings, []);
});

test('JSON output has a stable schema', () => {
  const j = json([...A(demo), '--json']);
  assert.deepEqual(Object.keys(j), ['schemaVersion', 'tool', 'version', 'root', 'files', 'findings', 'summary', 'notes']);
  assert.equal(j.schemaVersion, 1);
  assert.equal(j.tool, 'memfresh');
  assert.deepEqual(Object.keys(j.findings[0]), ['id', 'severity', 'file', 'line', 'message', 'fix', 'related']);
  assert.deepEqual(Object.keys(j.files[0]), ['path', 'scope', 'kind', 'tools', 'bytes', 'lines', 'importedFrom']);
  assert.deepEqual(Object.keys(j.summary), ['errors', 'warnings', 'info', 'total']);
  assert.equal(j.summary.total, j.findings.length);
  for (const f of j.findings) {
    assert.ok(['error', 'warn', 'info'].includes(f.severity));
    assert.equal(typeof f.message, 'string');
    assert.ok(f.line === null || Number.isInteger(f.line));
    assert.ok(Array.isArray(f.related));
  }
  assert.equal(JSON.stringify(j), JSON.stringify(json([...A(demo), '--json'])), 'deterministic');
});

test('colour: off when piped or NO_COLOR, on with FORCE_COLOR', () => {
  assert.doesNotMatch(run(A(demo)).stdout, /\u001b/);
  assert.doesNotMatch(run(A(demo), { env: { NO_COLOR: '1', FORCE_COLOR: '1' } }).stdout, /\u001b/);
  assert.match(run(A(demo), { env: { FORCE_COLOR: '1' } }).stdout, /\u001b\[/);
  assert.doesNotMatch(run([...A(demo), '--json'], { env: { FORCE_COLOR: '1' } }).stdout, /\u001b/);
});

test('user errors: exit 2, one-line message, no stack trace', () => {
  const cases = [
    [['bogus'], /unknown command "bogus"/],
    [['--nope'], /Unknown option '--nope'/],
    [['--root', '/definitely/not/here'], /is not a directory/],
    [['--limit', 'x'], /bad --limit/],
    [['--limit', 'nope.thing=3'], /unknown limit/],
    [['--fail-on', 'banana'], /--fail-on must be/],
    [['--user', '--no-user'], /cannot be combined/],
    [['--max-import-depth', 'x'], /whole number/],
    [['--config', '/no/such.json'], /not found/],
    [['init'], /use `memfresh init --ci`/],
    [['diff', '--since', 'someday'], /cannot understand --since/],
    [['check', 'extra'], /Unexpected argument|positional/i],
  ];
  const dir = project({ 'CLAUDE.md': 'x' });
  for (const [args, re] of cases) {
    const r = run(args.includes('--root') ? args : [...args, ...(args[0] === 'diff' || args[0] === 'init' ? ['--root', dir] : [])], { cwd: dir });
    assert.equal(r.code, 2, `${args.join(' ')} -> ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, re, args.join(' '));
    assert.doesNotMatch(r.stderr, /\n\s+at /, 'no stack trace');
    assert.equal(r.stderr.trim().split('\n').length <= 2, true, args.join(' '));
  }
});

test('bad config files give clear errors', () => {
  const dir = project({ 'CLAUDE.md': 'x', '.memfresh.json': '{nope' });
  assert.match(run(['--root', dir, '--no-user']).stderr, /cannot parse/);
  fs.writeFileSync(path.join(dir, '.memfresh.json'), '{"bogus": 1}');
  assert.match(run(['--root', dir, '--no-user']).stderr, /unknown key "bogus"/);
});

test('config file: ignore, limits and thresholds are applied', () => {
  const dir = project({ 'CLAUDE.md': 'See `src/gone.ts` here.\n', 'src/a.ts': '', '.memfresh.json': JSON.stringify({ ignore: ['missing-path'] }) });
  assert.match(run(['--root', dir, '--no-user']).stdout, /No findings/);
  fs.writeFileSync(path.join(dir, '.memfresh.json'), JSON.stringify({ limits: { 'file.lines': 0 } }));
  const dir2 = project({ 'GEMINI.md': 'a\nb\nc\n', '.memfresh.json': JSON.stringify({ limits: { 'file.lines': 2 } }) });
  assert.match(run(['--root', dir2, '--no-user']).stdout, /file\.lines limit of 2/);
  assert.match(run(['--root', dir2, '--no-user', '--limit', 'file.lines=off']).stdout, /No findings/);
});

test('default command is check, from the current directory', () => {
  const dir = project({ 'CLAUDE.md': 'See `src/gone.ts` here.\n', 'src/a.ts': '' });
  const r = run([], { cwd: dir, env: { HOME: tmp() } });
  assert.match(r.stdout, /missing-path/);
});

test('empty project: no files, no findings, exit 0', () => {
  const r = run(['--root', project({}), '--no-user', '--ci']);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /checked 0 files/);
});

test('list: table and JSON, budget flag, git dates', () => {
  const r = run(['list', ...A(demo)]);
  assert.match(r.stdout, /^FILE\s+READ BY\s+SCOPE\s+BYTES\s+LINES\s+MODIFIED\s+BUDGET/);
  assert.match(r.stdout, /services\/billing\/AGENTS\.md\s+Codex.*project\s+\d+\s+342\s+2025-03-05\s+OVER/);
  assert.match(r.stdout, /CLAUDE\.md\s+Claude Code\s+project\s+\d+\s+21\s+2025-02-03\s+ok/);
  assert.match(r.stdout, /claude-memory:MEMORY\.md\s+Claude Code auto-memory\s+user\s+\d+\s+230\s+\S+\s+OVER/);
  const j = json(['list', '--json', ...A(demo)]);
  assert.equal(j.schemaVersion, 1);
  assert.deepEqual(Object.keys(j.files[0]), ['path', 'tools', 'scope', 'kind', 'bytes', 'lines', 'modified', 'modifiedFrom', 'overBudget', 'aliases', 'importedFrom']);
  assert.equal(j.files.find((f) => f.path === 'CLAUDE.md').modifiedFrom, 'git');
  assert.match(run(['list', '--root', project({}), '--no-user']).stdout, /No memory or instruction files found/);
});

test('user scope via fake HOME is shown clearly and --no-user hides it', () => {
  const home = project({ '.claude/CLAUDE.md': 'Use 4 spaces for indentation.\n' });
  const dir = project({ 'CLAUDE.md': 'Use 2 spaces for indentation.\n' });
  const r = run(['--root', dir], { env: { HOME: home } });
  assert.match(r.stdout, /\(1 project, 1 user scope\)/);
  assert.match(r.stdout, /~\/\.claude\/CLAUDE\.md|CLAUDE\.md\n/);
  assert.match(r.stdout, /user scope vs project/);
  const n = run(['--root', dir, '--no-user'], { env: { HOME: home } });
  assert.match(n.stdout, /\(1 project, 0 user scope\)/);
  assert.doesNotMatch(n.stdout, /user scope vs project/);
  const l = run(['list', '--root', dir], { env: { HOME: home } });
  assert.match(l.stdout, /~\/\.claude\/CLAUDE\.md\s+Claude Code\s+user/);
});

test('snapshot --dry-run writes nothing; snapshot then diff round-trips', () => {
  const d = makeDemo('dirty');
  const before = fs.readdirSync(d.repo).sort();
  const dry = run(['snapshot', '--dry-run', ...A(d)]);
  assert.match(dry.stdout, /Would write 6 file\(s\)/);
  assert.deepEqual(fs.readdirSync(d.repo).sort(), before);
  const s = run(['snapshot', ...A(d)]);
  assert.match(s.stdout, /Snapshot .*: 6 file\(s\) copied/);
  assert.equal(fs.readFileSync(path.join(d.repo, '.memfresh/.gitignore'), 'utf8'), '*\n');
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: d.repo, encoding: 'utf8' }), '', '.memfresh does not show up in git status');
  fs.appendFileSync(path.join(d.memory, 'MEMORY.md'), '- Habit 231: a new line added after the snapshot.\n');
  const diff = run(['diff', '--since', 'latest', ...A(d)]);
  assert.match(diff.stdout, /=== claude-memory:MEMORY\.md {2}\[user scope\] {2}\(changed, \+1 -0\)/);
  assert.match(diff.stdout, /\+- Habit 231/);
  assert.match(diff.stdout, /1 file\(s\) changed/);
  const dj = json(['diff', '--since', 'latest', '--json', ...A(d)]);
  assert.equal(dj.schemaVersion, 1);
  assert.equal(dj.files.filter((f) => f.status === 'changed').length, 1);
});

test('diff on the demo uses git history', () => {
  const r = run(['diff', '--since', '2025-01-01', '--root', demo.repo, '--no-user']);
  assert.match(r.stdout, /=== CLAUDE\.md {2}\(changed, \+\d+ -0\)/);
  assert.match(r.stdout, /--- commit [0-9a-f]{7} {2}2025-02-03T/);
  assert.match(r.stdout, /\+- Authentication lives in `src\/legacy\/auth\.ts`\./);
});

test('init --ci: dry-run, write, refuse overwrite, --force', () => {
  const dir = project({});
  const dry = run(['init', '--ci', '--dry-run'], { cwd: dir });
  assert.match(dry.stdout, /Would write \.github\/workflows\/memfresh\.yml/);
  assert.equal(fs.existsSync(path.join(dir, '.github')), false);
  assert.match(run(['init', '--ci'], { cwd: dir }).stdout, /Wrote \.github\/workflows\/memfresh\.yml/);
  const again = run(['init', '--ci'], { cwd: dir });
  assert.equal(again.code, 2);
  assert.match(again.stderr, /already exists; not overwriting/);
  assert.equal(run(['init', '--ci', '--force'], { cwd: dir }).code, 0);
});

test('make-demo.sh refuses to overwrite and validates arguments', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'repo'));
  let err = '';
  try {
    execFileSync('bash', [MAKE_DEMO, dir], { stdio: 'pipe' });
  } catch (e) {
    err = String(e.stderr);
  }
  assert.match(err, /refusing to overwrite/);
  assert.throws(() => execFileSync('bash', [MAKE_DEMO], { stdio: 'pipe' }));
});

test('demo history is reproducible (fixed commit hashes)', () => {
  const again = makeDemo('dirty');
  const log = (d) => execFileSync('git', ['log', '--format=%H %s'], { cwd: d.repo, encoding: 'utf8' });
  assert.equal(log(again), log(demo));
});

test('main() can be driven in-process and never throws', async () => {
  let out = '';
  let err = '';
  const io = { stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } }, env: {}, cwd: clean.repo };
  assert.equal(await main(['--no-user'], io), 0);
  assert.match(out, /No findings/);
  assert.equal(await main(['--wat'], io), 2);
  assert.match(err, /memfresh: error/);
  err = '';
  assert.equal(await main(['check', '--root', clean.repo, '--no-user', '--ci'], { ...io, cwd: '/' }), 0);
});
