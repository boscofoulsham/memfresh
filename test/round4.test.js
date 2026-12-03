// Regression tests for independent review round 4 (REVIEW-4.md).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { check, commit, git, gitInit, ids, project, run } from './helpers.js';

const bad = (f) => f.filter((x) => x.severity !== 'info').map((x) => `${x.severity} ${x.id} ${x.message}`);
const repo = (files) => {
  const d = project(files);
  gitInit(d);
  commit(d, 'init');
  return d;
};
/** A repo where src/old.ts was renamed to src/lib/new.ts (or deleted when `to` is null). */
function renamed(note, to = 'src/lib/new.ts') {
  const d = repo({ 'src/old.ts': 'export const a = 1;\n'.repeat(5), 'a.txt': '' });
  if (to) {
    fs.mkdirSync(path.join(d, path.dirname(to)), { recursive: true });
    git(d, ['mv', 'src/old.ts', to]);
  } else git(d, ['rm', '-q', 'src/old.ts']);
  commit(d, 'rename');
  fs.writeFileSync(path.join(d, 'CLAUDE.md'), note);
  commit(d, 'notes');
  return d;
}

// ------------------------------------------------------------------ H1
const HISTORY_NOTES = [
  '- The filter is `src/lib/new.ts` (renamed from `src/old.ts` in April).\n',
  '- We moved `src/old.ts` to `src/lib/new.ts` in 2024.\n',
  '- `src/old.ts` was renamed to `src/lib/new.ts`.\n',
  '- Formerly `src/old.ts`.\n',
  '- Previously at `src/old.ts`.\n',
  '- It used to live in `src/old.ts`; it is now `src/lib/new.ts`.\n',
  '- `src/lib/new.ts` was `src/old.ts` before 2024-05.\n',
  '- The old single `src/old.ts` was split into these two.\n',
  '- (was in `src/old.ts` before the plugin split)\n',
  '- Moved from `src/old.ts`.\n',
];
test('H1: notes about a rename or deletion produce nothing above info, and never an error', () => {
  for (const note of HISTORY_NOTES) {
    const d = renamed(note);
    assert.deepEqual(bad(check(d).findings), [], note);
    assert.equal(run(['--root', d, '--no-user', '--ci']).code, 0, note);
    assert.equal(run(['--root', d, '--no-user', '--ci', '--fail-on', 'warn']).code, 0, note);
  }
  for (const note of HISTORY_NOTES.filter((n) => !n.includes('lib/new'))) {
    const d = renamed(note, null); // deleted, with no replacement named
    assert.deepEqual(bad(check(d).findings), [], note);
  }
});

test('H1: a plain present-tense reference to a renamed file is a warning, with the new path', () => {
  const d = renamed('- The entry point is `src/old.ts`.\n');
  const f = ids(check(d).findings, 'stale-reference');
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, 'warn');
  assert.match(f[0].message, /renamed to `src\/lib\/new\.ts`/);
  assert.equal(run(['--root', d, '--no-user', '--ci']).code, 0, 'the default gate fails on errors only');
  assert.equal(run(['--root', d, '--no-user', '--ci', '--fail-on', 'warn']).code, 1);
});

test('H1: the README severity policy matches the code', () => {
  const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.match(readme, /\| `stale-reference` \| warn/);
  assert.doesNotMatch(readme, /and a path that git history shows was deleted or renamed\./);
});

// ------------------------------------------------------------------ M1
test('M1: a repo converted to a monorepo with git mv does not turn "every package has src/index.ts" into an error', () => {
  const d = repo({ 'package.json': '{"name":"x"}', 'src/index.ts': 'export const a = 1;\n' });
  fs.mkdirSync(path.join(d, 'packages/core'), { recursive: true });
  fs.mkdirSync(path.join(d, 'packages/web/src'), { recursive: true });
  git(d, ['mv', 'src', 'packages/core/src']);
  git(d, ['mv', 'package.json', 'packages/core/package.json']);
  fs.writeFileSync(path.join(d, 'packages/web/src/index.ts'), 'export const w = 1;\n');
  fs.writeFileSync(path.join(d, 'package.json'), '{"private":true,"workspaces":["packages/*"]}');
  commit(d, 'monorepo');
  fs.writeFileSync(path.join(d, 'CLAUDE.md'), '- Every package exports its public API from `src/index.ts`; import from the package name.\n');
  commit(d, 'notes');
  const f = check(d).findings.filter((x) => x.id === 'stale-reference' || x.id === 'missing-path');
  assert.ok(f.every((x) => x.severity === 'info'), JSON.stringify(f));
  assert.equal(run(['--root', d, '--no-user', '--ci', '--fail-on', 'warn']).code, 0);
});

// ------------------------------------------------------------------ L1
test('L1: a historical mention by bare file name is not a missing file', () => {
  const d = repo({ 'pkg/gen/generateClient.ts': 'x\n' });
  git(d, ['mv', 'pkg/gen/generateClient.ts', 'pkg/gen/generator.ts']);
  commit(d, 'r');
  fs.writeFileSync(path.join(d, 'AGENTS.md'), '- Codegen: `pkg/gen/generator.ts` (renamed from `generateClient.ts` in v5.11).\n- Split out of the single `progress.py` in 2023.\n');
  commit(d, 'd');
  assert.deepEqual(bad(check(d).findings), []);
  const e = repo({ 'src/a.ts': '', 'AGENTS.md': '- See `missing-thing.ts`.\n' });
  assert.equal(ids(check(e).findings, 'missing-path')[0].severity, 'warn', 'a present-tense mention is still a warning');
});

// ------------------------------------------------------------------ L2
test('L2: a directory covered by a directory-only .gitignore pattern (public/) is not missing', () => {
  const d = repo({ 'content/a.md': '', '.gitignore': 'public/\n_site/\n', 'AGENTS.md': '- `hugo` builds the site into `public/`, Jekyll into `_site/`.\n- Docs live in `src/gone-dir/` too.\n' });
  const f = ids(check(d).findings, 'missing-path');
  assert.deepEqual(f.map((x) => x.message.match(/`([^`]+)`/)[1]), ['src/gone-dir/']);
});

// ------------------------------------------------------------------ L3
const DUP = { 'AGENTS.md': '- Use 2 spaces for indentation.\n', 'src/a.ts': '' };
test('L3a: a scoped directive silences only its own check ids, and its own text is not a guard word', () => {
  const d = repo({ ...DUP, 'CLAUDE.md': '- `src/missing.ts` <!-- memfresh-ignore duplicate -->\n' });
  assert.equal(ids(check(d).findings, 'missing-path').length, 1);
  const e = repo({ ...DUP, 'CLAUDE.md': '- `src/missing.ts` <!-- memfresh-ignore missing-path -->\n' });
  assert.deepEqual(ids(check(e).findings, 'missing-path'), []);
  const f = repo({ ...DUP, 'CLAUDE.md': '<!-- memfresh-ignore duplicate -->\n- `src/missing.ts`\n' });
  assert.equal(ids(check(f).findings, 'missing-path').length, 1);
});

test('L3b: a directive inside a code fence is an example, not an instruction', () => {
  const d = repo({ ...DUP, 'CLAUDE.md': '- `src/missing-n.ts`\n\n```md\n<!-- memfresh-ignore-file -->\n```\n' });
  assert.equal(ids(check(d).findings, 'missing-path').length, 1);
});

test('L3c: unknown check ids in a directive are reported as a note', () => {
  const d = repo({ ...DUP, 'CLAUDE.md': '- `src/missing.ts` <!-- memfresh-ignore missing_path -->\n' });
  const r = run(['--root', d, '--no-user']);
  assert.match(r.stdout, /note: CLAUDE\.md: memfresh-ignore names unknown check id "missing_path"/);
  assert.equal(ids(check(d).findings, 'missing-path').length, 1);
});

// ------------------------------------------------------------------ L4
test('L4: a config path rule applies to either location of a two-location finding', () => {
  const files = { 'CLAUDE.md': '- Use 2-space indentation.\n', 'AGENTS.md': '- Indent with 4 spaces.\n' };
  const base = repo(files);
  assert.equal(ids(check(base).findings, 'contradiction').length, 1);
  for (const rule of ['contradiction:**/CLAUDE.md', 'contradiction:AGENTS.md', 'contradiction:CLAUDE']) {
    assert.deepEqual(ids(check(base, { config: { ignore: [rule] } }).findings, 'contradiction'), [], rule);
  }
});

test('L4: unknown check ids in the config ignore list are an error that lists the valid ids', () => {
  const d = repo({ 'CLAUDE.md': '# x\n' });
  fs.writeFileSync(path.join(d, '.memfresh.json'), '{"ignore":["missing_path"]}');
  const r = run(['--root', d, '--no-user']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /unknown check id "missing_path"/);
  assert.match(r.stderr, /missing-path/);
  fs.writeFileSync(path.join(d, '.memfresh.json'), '{"ignore":["*:docs/**","duplicate","missing-path:x/"]}');
  assert.equal(run(['--root', d, '--no-user']).code, 0);
});

// ------------------------------------------------------------------ L5
const contradicts = (a, b, extra = {}) => ids(check(repo({ 'CLAUDE.md': a, 'AGENTS.md': b, ...extra })).findings, 'contradiction').length;
test('L5: number words ("Two-space indentation", "two spaces") are parsed', () => {
  assert.equal(contradicts('- Two-space indentation.\n', '- Indent with 4 spaces.\n'), 1);
  assert.equal(contradicts('- Indent with two spaces.\n', '- Use four spaces for indentation.\n'), 1);
  assert.equal(contradicts('- Indent with two spaces.\n', '- Use 2 spaces for indentation.\n'), 0);
});

test('L5: Karma and Jasmine count as one runner, including in table rows', () => {
  assert.equal(contradicts('| Unit tests (Karma + Jasmine) | `npm test` |\n| --- | --- |\n', '- Write unit tests with Jest and run them with `npx jest`.\n'), 1);
  assert.equal(contradicts('- Unit tests run with Karma and Jasmine: `npm test`.\n', '- Unit tests use Karma.\n'), 0);
  assert.equal(contradicts('| Command | What |\n| --- | --- |\n| `npm test` | runs everything |\n', '- Use Jest for tests.\n'), 0);
});

test('L5: a backticked path that only says where a version comes from does not scope the claim', () => {
  const libs = { 'libs/core/pyproject.toml': '[project]\nrequires-python = ">=3.9"\n' };
  assert.equal(ids(check(repo({ 'AGENTS.md': '- Python 3.9+ (`requires-python` in `libs/core/pyproject.toml`).\n- Target Python 3.8.\n', ...libs })).findings, 'contradiction').length, 1);
});

test('L5: "Always X for screens" meets "Never X", but different scopes do not clash', () => {
  assert.equal(contradicts('- Always use default exports for screens.\n', '- Never use default exports.\n'), 1);
  assert.equal(contradicts('- Never use tabs for alignment.\n', '- Always use tabs for indentation.\n'), 0);
});

// ------------------------------------------------------------------ L6
test('L6: non-ASCII path names are checked', () => {
  const d = repo({ 'src/a.ts': '', 'CLAUDE.md': '- See `src/ü-missing.ts` and `src/b-missing.ts` and `src/日本語/x.ts`.\n' });
  const names = ids(check(d).findings, 'missing-path').map((f) => f.message.match(/`([^`]+)`/)[1]).sort();
  assert.deepEqual(names, ['src/b-missing.ts', 'src/ü-missing.ts', 'src/日本語/x.ts']);
  const e = repo({ 'src/ü-here.ts': '', 'CLAUDE.md': '- See `src/ü-here.ts`.\n' });
  assert.deepEqual(ids(check(e).findings, 'missing-path'), []);
});

// ------------------------------------------------------------------ L7
test('L7: a bare "No X" suppresses a missing-path claim, and a plain mention does not', () => {
  const a = repo({ 'src/a.ts': '', 'CLAUDE.md': '- No `src/Makefile.local`; use the npm scripts.\n' });
  assert.deepEqual(ids(check(a).findings, 'missing-path'), []);
  const b = repo({ 'src/a.ts': '', 'CLAUDE.md': '- Use `src/Makefile.local` for builds.\n' });
  assert.equal(ids(check(b).findings, 'missing-path').length, 1);
});

// ------------------------------------------------------------------ L8
test('L8: a 3.9 MB instruction file is scanned in a few seconds, not tens', () => {
  const lines = Array.from({ length: 42000 }, (_, i) => `- Rule ${i}: keep module_${i} in \`src/mod${i}.ts\` under 300 lines.`).join('\n');
  const d = project({ 'CLAUDE.md': `${lines}\n`, 'src/a.ts': '' });
  assert.ok(fs.statSync(path.join(d, 'CLAUDE.md')).size < 4 * 1024 * 1024);
  const t = Date.now();
  check(d);
  assert.ok(Date.now() - t < 20000, `took ${Date.now() - t} ms`);
});

test('L5: the verb "go" in a heading does not make a section a Go rule', () => {
  const claude = '# Nuxt app\n\n## Where things go\n\n- Pages live in `pages/`.\n\n## Style\n\n- Two-space indentation, single quotes.\n';
  assert.equal(contradicts(claude, '- Indent with 4 spaces.\n'), 1);
  assert.equal(contradicts('## Go\n\n- Use tabs for indentation.\n\n## Python\n\n- x\n', '- Indent with 4 spaces.\n'), 0, 'a real Go section stays scoped');
});
