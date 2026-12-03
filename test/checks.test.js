import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { lineAtByteLimit } from '../src/checks/budget.js';
import { mask } from '../src/util.js';
import { check, commit, gitInit, ids, project, write } from './helpers.js';

// ------------------------------------------------------------------ budget
const lines = (n, f = (i) => `- note ${i}`) => Array.from({ length: n }, (_, i) => f(i + 1)).join('\n');

test('budget: MEMORY.md over 200 lines reports the first line that is never loaded', () => {
  const mem = project({ 'MEMORY.md': lines(230) });
  const f = ids(check(project({}), { claudeMemoryDir: mem }).findings, 'budget');
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, 'error');
  assert.equal(f[0].line, 201);
  assert.match(f[0].message, /lines 201-230 are never loaded/);
});

test('budget: MEMORY.md exactly 200 lines is fine; 201 is not', () => {
  assert.equal(ids(check(project({}), { claudeMemoryDir: project({ 'MEMORY.md': lines(200) }) }).findings, 'budget').length, 0);
  assert.equal(ids(check(project({}), { claudeMemoryDir: project({ 'MEMORY.md': lines(201) }) }).findings, 'budget').length, 1);
});

test('budget: MEMORY.md byte limit cuts at the right line', () => {
  const mem = project({ 'MEMORY.md': lines(150, () => 'x'.repeat(199)) }); // 150 * 200 = 30000 bytes
  const f = ids(check(project({}), { claudeMemoryDir: mem }).findings, 'budget');
  assert.equal(f.length, 1);
  assert.equal(f[0].line, Math.floor(25 * 1024 / 200) + 1);
  assert.match(f[0].message, /25\.0 KiB limit/);
});

test('budget: topic files have no load limit; CLAUDE.md of 300 lines is only an info recommendation', () => {
  const mem = project({ 'MEMORY.md': '- x', 'topic.md': lines(500) });
  assert.equal(ids(check(project({}), { claudeMemoryDir: mem }).findings, 'budget').length, 0);
  const f = ids(check(project({ 'CLAUDE.md': lines(300) })).findings, 'budget');
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, 'info');
  assert.match(f[0].message, /recommendation, not a load limit/);
});

test('budget: CLAUDE.md over 4 MiB is skipped entirely (error)', () => {
  const dir = project({});
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), `${'a'.repeat(79)}\n`.repeat(55000)); // ~4.4 MB, readable
  const f = ids(check(dir).findings, 'budget').filter((x) => x.severity === 'error');
  assert.equal(f.length, 1);
  assert.match(f[0].message, /whole file is skipped/);
});

test('budget: on-demand subdirectory CLAUDE.md over 40,000 characters is info; root file is not', () => {
  const big = `${'word '.repeat(9000)}`;
  const f = ids(check(project({ 'sub/CLAUDE.md': big, 'CLAUDE.md': big })).findings, 'budget').filter((x) => /on-demand/.test(x.message));
  assert.deepEqual(f.map((x) => x.file), ['sub/CLAUDE.md']);
  assert.equal(f[0].severity, 'info');
});

test('budget: --limit overrides and opt-in limits', () => {
  const dir = project({ '.cursor/rules/a.mdc': `---\nalwaysApply: true\n---\n${lines(30)}`, 'GEMINI.md': lines(30) });
  assert.equal(ids(check(dir).findings, 'budget').length, 0, 'no unverified defaults');
  const f = ids(check(dir, { limits: { 'cursor.rule.lines': 20, 'file.lines': 25 } }).findings, 'budget');
  assert.equal(f.length, 3);
  assert.ok(f.every((x) => x.severity === 'warn'));
  assert.throws(() => check(dir, { limits: { 'nope.limit': 1 } }), /unknown limit/);
});

test('budget: Codex chain over 32 KiB, per documented default; later files are not loaded', () => {
  const chunk = (n) => `${'y'.repeat(99)}\n`.repeat(n);
  const dir = project({ 'AGENTS.md': chunk(330), 'a/AGENTS.md': chunk(20), 'b/AGENTS.md': chunk(20) });
  const f = ids(check(dir).findings, 'budget');
  const byFile = Object.fromEntries(f.map((x) => [x.file, x]));
  assert.equal(byFile['AGENTS.md'].severity, 'warn');
  assert.equal(byFile['AGENTS.md'].line, Math.floor(32768 / 100) + 1);
  assert.match(byFile['AGENTS.md'].message, /Codex truncates it at 32\.0 KiB/);
  assert.equal(byFile['a/AGENTS.md'].severity, 'error');
  assert.equal(byFile['b/AGENTS.md'].severity, 'error');
  assert.match(byFile['a/AGENTS.md'].message, /reads none of this file/);
});

test('budget: Codex chain under the limit is clean; sibling dirs do not add up', () => {
  const chunk = (n) => `${'y'.repeat(99)}\n`.repeat(n);
  const dir = project({ 'AGENTS.md': chunk(100), 'a/AGENTS.md': chunk(150), 'b/AGENTS.md': chunk(150) });
  assert.equal(ids(check(dir).findings, 'budget').length, 0);
});

test('budget: project_doc_max_bytes in config.toml and --limit take precedence over the default', () => {
  const chunk = (n) => `${'y'.repeat(99)}\n`.repeat(n);
  const home = project({ '.codex/config.toml': 'model = "x"\nproject_doc_max_bytes = 4096\n' });
  const dir = project({ 'AGENTS.md': chunk(50) });
  const f = ids(check(dir, { home, env: { CODEX_HOME: path.join(home, '.codex') } }).findings, 'budget');
  assert.equal(f.length, 1);
  assert.match(f[0].message, /config\.toml project_doc_max_bytes/);
  const g = ids(check(dir, { home, env: { CODEX_HOME: path.join(home, '.codex') }, limits: { 'codex.agents.bytes': 100000 } }).findings, 'budget');
  assert.equal(g.length, 0);
});

test('budget: the global ~/.codex/AGENTS.md does NOT count toward project_doc_max_bytes (M5)', () => {
  const chunk = (n) => `${'y'.repeat(99)}\n`.repeat(n);
  const home = project({ '.codex/AGENTS.md': chunk(600) }); // ~60 KB global file
  const dir = project({ 'AGENTS.md': chunk(100) });
  const f = ids(check(dir, { user: true, home }).findings, 'budget');
  assert.deepEqual(f, []);
  // and a small global file does not move the cut line of an oversized project file
  const home2 = project({ '.codex/AGENTS.md': chunk(5) });
  const big = project({ 'AGENTS.md': chunk(340) });
  const g = ids(check(big, { user: true, home: home2 }).findings, 'budget');
  assert.equal(g.length, 1);
  assert.equal(g[0].line, Math.floor(32768 / 100) + 1);
});

test('budget: separators are not counted (M5): files totalling exactly the limit are clean', () => {
  const a = `${'y'.repeat(99)}\n`.repeat(160); // 16000
  const b = `${'z'.repeat(99)}\n`.repeat(167); // 16700 -> 32700 <= 32768, but +2 per file must not matter either way
  assert.equal(ids(check(project({ 'AGENTS.md': a, 'sub/AGENTS.md': b })).findings, 'budget').length, 0);
  const exact = `${'y'.repeat(31)}\n`.repeat(1024); // exactly 32768 bytes
  assert.equal(ids(check(project({ 'AGENTS.md': exact })).findings, 'budget').length, 0);
});

test('agents-not-loaded: AGENTS.override.md shadows AGENTS.md for Codex', () => {
  const dir = project({ 'AGENTS.md': 'a', 'AGENTS.override.md': 'b' });
  const f = ids(check(dir).findings, 'agents-not-loaded');
  assert.equal(f.length, 1);
  assert.equal(f[0].file, 'AGENTS.md');
  assert.equal(f[0].severity, 'warn');
});

test('lineAtByteLimit', () => {
  const src = { lines: ['aaaa', 'bbbb', 'cccc'] };
  assert.equal(lineAtByteLimit(src, 100), null);
  assert.equal(lineAtByteLimit(src, 9), 2);
  assert.equal(lineAtByteLimit(src, 4), 1);
});

// ------------------------------------------------------------------ duplicates
test('duplicate: identical and near-identical lines across files are info; one finding per cluster', () => {
  const l = 'Always run the full test suite before opening a pull request.';
  const dir = project({ 'CLAUDE.md': `# A\n- ${l}\n`, 'AGENTS.md': `${l}\n`, '.cursor/rules/x.mdc': `---\nalwaysApply: true\n---\n* **${l.toUpperCase()}**\n` });
  const f = ids(check(dir).findings, 'duplicate');
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, 'info');
  assert.equal(f[0].related.length, 2);
  const near = ids(check(project({ 'CLAUDE.md': 'Run the full test suite before you open a pull request today.', 'AGENTS.md': 'Run the full test suite before you open a pull request.' })).findings, 'duplicate');
  assert.equal(near.length, 1);
});

test('duplicate FP guards: same file, short lines, headings, code, opposite meanings, different content', () => {
  const l = 'Always run the full test suite before opening a pull request.';
  assert.equal(ids(check(project({ 'CLAUDE.md': `${l}\n${l}\n` })).findings, 'duplicate').length, 0);
  assert.equal(ids(check(project({ 'CLAUDE.md': 'Run tests.\n', 'AGENTS.md': 'Run tests.\n' })).findings, 'duplicate').length, 0);
  assert.equal(ids(check(project({ 'CLAUDE.md': `## ${l}\n`, 'AGENTS.md': `## ${l}\n` })).findings, 'duplicate').length, 0);
  assert.equal(ids(check(project({ 'CLAUDE.md': `\`\`\`\n${l}\n\`\`\`\n`, 'AGENTS.md': `\`\`\`\n${l}\n\`\`\`\n` })).findings, 'duplicate').length, 0);
  assert.equal(ids(check(project({ 'CLAUDE.md': 'Use pnpm for installs, never npm, in this repository please.', 'AGENTS.md': 'Use npm for installs, never pnpm, in this repository please.' })).findings, 'duplicate').length, 0);
  assert.equal(ids(check(project({ 'CLAUDE.md': 'The billing service retries failed webhooks three times.', 'AGENTS.md': 'The search service reindexes documents every night at two.' })).findings, 'duplicate').length, 0);
});

test('duplicate: a CLAUDE.md that imports AGENTS.md is not a duplicate of it; symlinks are one file', () => {
  const dir = project({ 'AGENTS.md': 'Always run the full test suite before opening a pull request.\n', 'CLAUDE.md': '@AGENTS.md\n' });
  assert.equal(ids(check(dir).findings, 'duplicate').length, 0);
  const d2 = project({ 'AGENTS.md': 'Always run the full test suite before opening a pull request.\n' });
  fs.symlinkSync('AGENTS.md', path.join(d2, 'CLAUDE.md'));
  assert.equal(ids(check(d2).findings, 'duplicate').length, 0);
});

test('duplicate threshold is configurable', () => {
  const files = { 'CLAUDE.md': 'Run the full test suite before you open a pull request today now.', 'AGENTS.md': 'Run the full test suite before you open a pull request.' };
  assert.equal(ids(check(project(files), { config: { duplicateThreshold: 0.99 } }).findings, 'duplicate').length, 0);
});

// ------------------------------------------------------------------ secrets
// Fixtures are assembled at runtime so this repo never contains a real-looking credential.
const J = (...p) => p.join('');
const SECRETS = [
  ['AWS key', J('AKIA', 'QYLPMN5HHHFPZAM2')],
  ['GitHub token', J('ghp', '_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8')],
  ['GitHub fine-grained', J('github_pat', '_', '11ABCDEFG0aBcDeFgHiJkL_mNoPqRsTuVwXyZ0123456789aBcDeFgHiJkL')],
  ['Slack token', J('xoxb', '-', '123456789012-abcdefABCDEF1234')],
  ['Stripe key', J('sk_live', '_', '4eC39HqLyjWDarjtT1zdp7dc')],
  ['Anthropic key', J('sk-ant', '-', 'api03-Zk3Qv9XpLm2Ww8Tt5Rr1Yy7Uu4Ii6Oo0Pp')],
  ['OpenAI-style key', J('sk', '-', 'Zk3Qv9XpLm2Ww8Tt5Rr1Yy7Uu4Ii6Oo0Pp9Aa8Ss')],
  ['Google key', J('AIza', 'SyD-9tSrke72PouQMnMX-a7eZSW0jkFMBWY')],
  ['private key', J('-----BEGIN RSA ', 'PRIVATE KEY-----')],
  ['JWT', J('eyJhbGciOi', 'JIUzI1NiJ9', '.', 'eyJzdWIiOiIx', 'MjM0NTY3ODkw', '.', 'dBjftJeZ4CVPmB92K27uhbUJU1p1r')],
  ['URL password', 'postgres://admin:s3cr3tPassw0rd@db.internal:5432/app'],
  ['assignment', 'API_KEY = "q8Zt3LmX9vB2nR7cK4wY1pD6sF0hJ5gA"'],
];
for (const [name, secret] of SECRETS) {
  test(`secret-like TP: ${name} (masked in output)`, () => {
    const weak = ['JWT', 'URL password', 'assignment'].includes(name);
    const f = ids(check(project({ 'CLAUDE.md': `# Notes\n\nCredentials: ${secret}\n` })).findings, 'secret-like');
    assert.equal(f.length, 1, JSON.stringify(f));
    assert.equal(f[0].line, 3);
    assert.equal(f[0].severity, weak ? 'warn' : 'error');
    assert.ok(!f[0].message.includes(secret), 'must not echo the secret');
    assert.ok(!JSON.stringify(f[0]).includes(secret.slice(8)), 'only a short prefix may appear');
  });
}

const NOT_SECRETS = [
  ['AWS docs example', 'AKIAIOSFODNN7EXAMPLE'],
  ['placeholder key', 'sk-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'],
  ['env reference', 'API_KEY=$MY_API_KEY and token: process.env.GITHUB_TOKEN'],
  ['your-key placeholder', 'api_key = "your-api-key-goes-here-1234567890"'],
  ['angle placeholder', 'token: <paste-token-here-1234567890abcdef>'],
  ['plain words', 'The password policy requires rotation and the token bucket refills hourly.'],
  ['url without password', 'postgres://admin@db.internal:5432/app and https://user:password@example.com'],
  ['short value', 'password = hunter2'],
  ['low-entropy long value', 'secret = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"'],
  ['word-only value', 'api_key = "environment-variable-reference-name"'],
  ['git sha', 'Commit 3f786850e387550fdab836ed7e6dc881de23001b fixed it.'],
];
for (const [name, text] of NOT_SECRETS) {
  test(`secret-like FP guard: ${name}`, () => {
    assert.deepEqual(ids(check(project({ 'CLAUDE.md': text })).findings, 'secret-like').map((f) => f.message), []);
  });
}

test('secret-like also scans user-scope memory and masks', () => {
  const home = project({ '.claude/CLAUDE.md': `token ${SECRETS[1][1]}` });
  const f = ids(check(project({ 'CLAUDE.md': 'ok' }), { user: true, home }).findings, 'secret-like');
  assert.equal(f.length, 1);
  assert.equal(f[0].file, '~/.claude/CLAUDE.md');
  assert.equal(mask('abcdefghijkl'), 'abcd****');
  assert.equal(mask('abc'), '****');
});

// ------------------------------------------------------------------ git: stale-reference / stale-age
test('stale-reference: renamed file points at the new path with commit and date', () => {
  const dir = project({ 'src/old/auth.ts': 'export const a = 1;\nexport const b = 2;\nexport const c = 3;\n', 'CLAUDE.md': 'Auth is in `src/old/auth.ts`.\n' });
  gitInit(dir);
  commit(dir, 'init', '2026-01-01T00:00:00Z');
  fs.mkdirSync(path.join(dir, 'src/new'));
  fs.renameSync(path.join(dir, 'src/old/auth.ts'), path.join(dir, 'src/new/login.ts'));
  commit(dir, 'rename', '2026-02-02T00:00:00Z');
  const { findings } = check(dir);
  const f = ids(findings, 'stale-reference');
  assert.equal(f.length, 1);
  assert.match(f[0].message, /renamed to `src\/new\/login\.ts` in [0-9a-f]{7} \(2026-02-02\)/);
  assert.match(f[0].fix, /src\/new\/login\.ts/);
  assert.equal(ids(findings, 'missing-path').length, 0, 'stale-reference replaces missing-path');
});

test('stale-reference: deleted file, renamed twice, and moved directories', () => {
  const dir = project({
    'src/gone.ts': 'g\n'.repeat(10), 'src/a.ts': 'one\ntwo\nthree\nfour\n', 'lib/x/one.ts': 'a\nb\nc\nd\n', 'lib/x/two.ts': 'e\nf\ng\nh\n',
    'CLAUDE.md': 'Gone: `src/gone.ts`. Twice: `src/a.ts`. Dir: `lib/x/`. File: `lib/x/one.ts`.\n',
  });
  gitInit(dir);
  commit(dir, 'init', '2026-01-01T00:00:00Z');
  fs.rmSync(path.join(dir, 'src/gone.ts'));
  commit(dir, 'delete', '2026-02-01T00:00:00Z');
  fs.renameSync(path.join(dir, 'src/a.ts'), path.join(dir, 'src/b.ts'));
  commit(dir, 'r1', '2026-03-01T00:00:00Z');
  fs.renameSync(path.join(dir, 'src/b.ts'), path.join(dir, 'src/c.ts'));
  commit(dir, 'r2', '2026-04-01T00:00:00Z');
  fs.mkdirSync(path.join(dir, 'lib/y'));
  fs.renameSync(path.join(dir, 'lib/x/one.ts'), path.join(dir, 'lib/y/one.ts'));
  fs.renameSync(path.join(dir, 'lib/x/two.ts'), path.join(dir, 'lib/y/two.ts'));
  fs.rmdirSync(path.join(dir, 'lib/x'));
  commit(dir, 'move dir', '2026-05-01T00:00:00Z');
  const f = ids(check(dir).findings, 'stale-reference');
  const msg = Object.fromEntries(f.map((x) => [x.message.match(/`([^`]+)`/)[1], x.message]));
  assert.match(msg['src/gone.ts'], /was deleted in/);
  assert.match(msg['src/a.ts'], /renamed to `src\/c\.ts`/);
  assert.match(msg['lib/x/'], /renamed to `lib\/y\/`/);
  assert.match(msg['lib/x/one.ts'], /renamed to `lib\/y\/one\.ts`/);
});

test('stale-reference: never-existed paths stay missing-path; recreated paths are fine', () => {
  const dir = project({ 'src/a.ts': 'x\n', 'CLAUDE.md': 'See `src/never.ts` and `src/a.ts`.\n' });
  gitInit(dir);
  commit(dir, 'init', '2026-01-01T00:00:00Z');
  fs.rmSync(path.join(dir, 'src/a.ts'));
  commit(dir, 'del', '2026-02-01T00:00:00Z');
  write(dir, { 'src/a.ts': 'back\n' });
  commit(dir, 'back', '2026-03-01T00:00:00Z');
  const { findings } = check(dir);
  assert.equal(ids(findings, 'stale-reference').length, 0);
  assert.equal(ids(findings, 'missing-path').length, 1);
});

test('git checks degrade gracefully outside a git repo', () => {
  const dir = project({ 'CLAUDE.md': 'See `src/never.ts`.\n', 'src/a.ts': '' });
  const { findings, d } = check(dir);
  assert.equal(d.git.available, false);
  assert.equal(ids(findings, 'missing-path').length, 1);
  assert.equal(ids(findings, 'stale-age').length, 0);
});

test('stale-age: old memory + many commits on referenced files is info; recent or quiet is not', () => {
  const old = new Date(Date.now() - 200 * 86400e3).toISOString();
  const dir = project({ 'src/app.ts': '0\n', 'CLAUDE.md': 'App is `src/app.ts`.\n' });
  gitInit(dir);
  commit(dir, 'init', old);
  for (let i = 1; i <= 11; i++) {
    write(dir, { 'src/app.ts': `${i}\n` });
    commit(dir, `change ${i}`, new Date(Date.now() - (190 - i) * 86400e3).toISOString());
  }
  const f = ids(check(dir).findings, 'stale-age');
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, 'info');
  assert.match(f[0].message, /11 commits have touched the 1 paths it references since/);
  assert.equal(ids(check(dir, { config: { staleCommits: 12 } }).findings, 'stale-age').length, 0);
  assert.equal(ids(check(dir, { config: { staleDays: 500 } }).findings, 'stale-age').length, 0);
});

test('stale-age: a freshly edited memory file is not stale', () => {
  const old = new Date(Date.now() - 200 * 86400e3).toISOString();
  const dir = project({ 'src/app.ts': '0\n', 'CLAUDE.md': 'App is `src/app.ts`.\n' });
  gitInit(dir);
  commit(dir, 'init', old);
  for (let i = 1; i <= 11; i++) {
    write(dir, { 'src/app.ts': `${i}\n` });
    commit(dir, `change ${i}`, new Date(Date.now() - (190 - i) * 86400e3).toISOString());
  }
  write(dir, { 'CLAUDE.md': 'App is `src/app.ts`. Updated.\n' });
  commit(dir, 'update memory');
  assert.equal(ids(check(dir).findings, 'stale-age').length, 0);
});

test('stale-age uses file mtime for untracked files (auto-memory)', () => {
  const dir = project({ 'src/app.ts': '0\n' });
  gitInit(dir);
  commit(dir, 'init', new Date(Date.now() - 300 * 86400e3).toISOString());
  for (let i = 1; i <= 10; i++) {
    write(dir, { 'src/app.ts': `${i}\n` });
    commit(dir, `change ${i}`, new Date(Date.now() - (100 - i) * 86400e3).toISOString());
  }
  const mem = project({ 'MEMORY.md': '- app is `src/app.ts`' });
  const old = new Date(Date.now() - 200 * 86400e3);
  fs.utimesSync(path.join(mem, 'MEMORY.md'), old, old);
  const f = ids(check(dir, { claudeMemoryDir: mem }).findings, 'stale-age');
  assert.equal(f.length, 1);
  assert.match(f[0].message, /file mtime/);
});
