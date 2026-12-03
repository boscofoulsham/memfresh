// Regression tests for independent review round 3 (REVIEW-3.md), the --ci gate and suppression.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { WORKFLOW } from '../src/init.js';
import { ignoreDirectives, parseFrontmatter } from '../src/text.js';
import { check, commit, git, gitInit, ids, project, run, tmp, write } from './helpers.js';

const bad = (f) => f.filter((x) => x.severity !== 'info').map((x) => `${x.severity} ${x.id} ${x.message}`);
const repo = (files) => {
  const d = project(files);
  gitInit(d);
  commit(d, 'init');
  return d;
};

// ------------------------------------------------------------------ M1
test('M1: source folders named build/out/target below the root are real files (git decides, not a name list)', () => {
  const d = repo({
    'packages/astro/src/core/build/index.ts': '', 'packages/astro/src/core/build/plugins/plugin-pages.ts': '',
    '.claude/rules/build.md': '---\npaths:\n  - "packages/astro/src/core/build/**/*.ts"\n---\n- Keep `plugin-pages.ts` free of Node-only imports.\n',
  });
  assert.deepEqual(bad(check(d).findings), []);
  // outside git too (no manifest beside `build/`)
  const plain = project({ 'src/core/build/a.ts': '', 'CLAUDE.md': 'See `src/core/build/a.ts`.\n' });
  assert.deepEqual(bad(check(plain).findings), []);
});

test('M1: gitignored output directories are still skipped, and a CLAUDE.md inside a nested build/ is discovered', () => {
  const d = repo({
    '.gitignore': 'packages/*/dist/\n', 'packages/a/dist/CLAUDE.md': '# generated\n', 'packages/a/src/build/CLAUDE.md': '# real nested rules\n', 'packages/a/package.json': '{}',
  });
  const shown = check(d).d.sources.map((s) => s.display);
  assert.ok(shown.includes('packages/a/src/build/CLAUDE.md'));
  assert.ok(!shown.includes('packages/a/dist/CLAUDE.md'));
  // .gitignore decides, whatever the directory is called
  const g = repo({ '.gitignore': 'generated/\nsrc/out/\n', 'generated/CLAUDE.md': '# x\n', 'src/out/AGENTS.md': '# y\n', 'CLAUDE.md': '# root\n' });
  assert.deepEqual(check(g).d.sources.map((s) => s.display), ['CLAUDE.md']);
});

// ------------------------------------------------------------------ M2
test('M2: _test.go, _spec.rb and -test.ts style suffixes are conventions, not files', () => {
  const d = repo({
    'go.mod': '', 'internal/store/store.go': '', 'internal/store/store_test.go': '',
    'AGENTS.md': '- Tests live next to the code in `_test.go` files.\n- Ruby specs end in `_spec.rb` and JS ones in `-test.ts`.\n',
  });
  assert.deepEqual(ids(check(d).findings, 'missing-path'), []);
});

// ------------------------------------------------------------------ M3
test('M3: "there is no X", "without X", "doesn\'t have X" do not claim X exists', () => {
  const d = repo({
    'deno.json': '{}',
    'CLAUDE.md': [
      '- There is no `package.json` and no node_modules; dependencies are import-mapped in `deno.json`.',
      '- The project runs without `webpack.config.js`.',
      "- This app doesn't have a `Dockerfile.dev`.",
      '- We do not use `tsconfig.base.json` here.',
      '',
    ].join('\n'),
  });
  assert.deepEqual(ids(check(d).findings, 'missing-path'), []);
});

test('M3: a plain mention of a missing file is still reported', () => {
  const d = repo({ 'CLAUDE.md': 'Config lives in `config/settings.yml`.\n', 'a.txt': '' });
  assert.equal(ids(check(d).findings, 'missing-path').length, 1);
});

// ------------------------------------------------------------------ M4
test('M4: YAML flow lists keep braces and quotes together', () => {
  const fm = parseFrontmatter(['---', 'paths: ["src/**/*.{ts,tsx}", \'lib/**/*.ts\']', '---', 'x']);
  assert.deepEqual(fm.data.paths, ['src/**/*.{ts,tsx}', 'lib/**/*.ts']);
  const d = repo({ 'src/a.ts': '', 'src/b.tsx': '', '.claude/rules/ts.md': '---\npaths: ["src/**/*.{ts,tsx}"]\n---\n- Prefer named exports.\n' });
  assert.deepEqual(bad(check(d).findings), []);
});

// ------------------------------------------------------------------ M5
test('M5: "Node 20 LTS or later", "20.x or newer", "minimum", "requires" are lower bounds', () => {
  for (const line of ['Requires Node.js 20 LTS or later.', 'Use Node 20.x or newer.', 'Minimum Node 20.', 'Needs Node 20.', 'Node 20 LTS (or newer) is required.', 'Node >=20.']) {
    const d = repo({ '.nvmrc': '22\n', 'CLAUDE.md': `- ${line}\n` });
    assert.deepEqual(ids(check(d).findings, 'contradiction'), [], line);
  }
  const d = repo({ '.nvmrc': '22\n', 'CLAUDE.md': '- Use Node 20.\n' });
  assert.equal(ids(check(d).findings, 'contradiction').length, 1, 'an exact older version still conflicts');
  const e = repo({ '.nvmrc': '16\n', 'CLAUDE.md': '- Requires Node 20 or later.\n' });
  assert.equal(ids(check(e).findings, 'contradiction').length, 1, 'a minimum above .nvmrc still conflicts');
});

// ------------------------------------------------------------------ M6
test('M6: rules under per-language or per-area headings are scoped by the heading', () => {
  const a = repo({ 'CLAUDE.md': '# Guide\n\n## Python\n\n- Indent with 4 spaces.\n\n## TypeScript\n\n- Indent with 2 spaces.\n' });
  assert.deepEqual(ids(check(a).findings, 'contradiction'), []);
  const b = repo({ 'backend/x.py': '', 'frontend/y.ts': '', 'CLAUDE.md': '## Backend (`backend/`)\n\n- Ruff: 4-space indentation.\n\n## Frontend (`frontend/`)\n\n### Style\n\n- Prettier: 2-space indentation.\n' });
  assert.deepEqual(ids(check(b).findings, 'contradiction'), []);
});

test('M6: sections that are not scoped still conflict, and so do two rules in one scoped section', () => {
  const a = repo({ 'CLAUDE.md': '## Commands\n\n- Use tabs for indentation.\n\n## Style\n\n- Use 2 spaces for indentation.\n' });
  assert.equal(ids(check(a).findings, 'contradiction').length, 1);
  const b = repo({ 'CLAUDE.md': '## Python\n\n- Use tabs for indentation.\n- Use 4 spaces for indentation.\n\n## TypeScript\n\n- Use 2 spaces for indentation.\n' });
  assert.equal(ids(check(b).findings, 'contradiction').length, 1);
});

// ------------------------------------------------------------------ M7
test('M7: Cursor agent-requested and manual rules are scoped, not general', () => {
  const d = repo({
    '.cursor/rules/python.mdc': '---\ndescription: Python conventions for the lib/ helpers\nglobs:\nalwaysApply: false\n---\n- Indent with 4 spaces.\n- Use double quotes for strings.\n',
    'CLAUDE.md': '- Use 2-space indentation.\n- Use single quotes.\n',
  });
  assert.deepEqual(ids(check(d).findings, 'contradiction'), []);
  const manual = repo({ '.cursor/rules/misc.mdc': '---\nalwaysApply: false\n---\n- Use tabs for indentation.\n', 'CLAUDE.md': '- Use 2 spaces for indentation.\n' });
  assert.deepEqual(ids(check(manual).findings, 'contradiction'), []);
});

test('M7: an always-on Cursor rule still conflicts with general rules', () => {
  const d = repo({ '.cursor/rules/g.mdc': '---\nalwaysApply: true\n---\n- Use tabs for indentation.\n', 'CLAUDE.md': '- Use 2 spaces for indentation.\n' });
  assert.equal(ids(check(d).findings, 'contradiction').length, 1);
});

// ------------------------------------------------------------------ L1
test('L1: a Makefile with $(VAR): rules is still checked for make targets', () => {
  const d = repo({
    Makefile: 'LOCALBIN ?= $(shell pwd)/bin\n$(LOCALBIN):\n\tmkdir -p $(LOCALBIN)\n\n.PHONY: build\nbuild:\n\tgo build ./...\n',
    'CLAUDE.md': '- Build the bundle with `make bundle`, or `make build`.\n',
  });
  const f = ids(check(d).findings, 'missing-script');
  assert.equal(f.length, 1);
  assert.match(f[0].message, /no target "bundle"/);
});

// ------------------------------------------------------------------ L2
test('L2: compound lines are judged clause by clause', () => {
  const a = repo({
    'package.json': '{"devDependencies":{"vitest":"2"}}', 'app/utils.test.ts': '',
    'CLAUDE.md': '- Unit tests use Vitest; they sit next to the code: `app/utils.test.ts`.\n',
    '.cursor/rules/general.mdc': '---\nalwaysApply: true\n---\n- Write unit tests with Jest.\n',
  });
  assert.equal(ids(check(a).findings, 'contradiction').length, 1);
  const b = repo({
    'CLAUDE.md': '- Always use constructor injection; never use field injection with `@Autowired`.\n',
    '.claude/rules/java.md': '# Java\n\n- Never use constructor injection.\n',
  });
  assert.equal(ids(check(b).findings, 'contradiction').length, 1);
});

// ------------------------------------------------------------------ L3
test('L3: extension-less naming globs are not reported', () => {
  const d = repo({ 'src/PetClinicIntegrationTests.java': '', 'CLAUDE.md': '- Full-stack tests are `*IntegrationTests` with Testcontainers.\n' });
  assert.deepEqual(ids(check(d).findings, 'missing-path'), []);
});

// ------------------------------------------------------------------ L4
test('L4: gitignored directories and in-repo worktrees are not scanned', () => {
  const d = repo({ '.gitignore': '.worktrees/\n', 'CLAUDE.md': '# Rules\n\n- Prefer small functions.\n', 'src/a.js': '' });
  git(d, ['worktree', 'add', '-q', '.worktrees/feature-auth', '-b', 'feature-auth']);
  const r = check(d);
  assert.deepEqual(r.d.sources.map((s) => s.display), ['CLAUDE.md']);
  assert.deepEqual(ids(r.findings, 'duplicate'), []);
});

// ------------------------------------------------------------------ L5
test('L5: a corrupt snapshot manifest names the snapshot and how to recover', () => {
  const d = repo({ 'CLAUDE.md': '# x\n' });
  assert.equal(run(['snapshot', '--root', d]).code, 0);
  const snaps = path.join(d, '.memfresh', 'snapshots');
  const name = fs.readdirSync(snaps)[0];
  fs.writeFileSync(path.join(snaps, name, 'manifest.json'), '{oops');
  const r = run(['diff', '--root', d, '--since', 'latest']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, new RegExp(`snapshot ${name} has an unreadable manifest\\.json`));
  assert.doesNotMatch(r.stderr, /unexpected error/);
});

// ------------------------------------------------------------------ L6
test('L6: a file over the 4 MiB Claude limit is reported once and not scanned line by line', () => {
  const d = project({ 'CLAUDE.md': `${'- Use 2 spaces for indentation.\n'.repeat(140000)}` });
  const t = Date.now();
  const r = check(d);
  assert.ok(Date.now() - t < 20000, 'finishes quickly');
  assert.ok(ids(r.findings, 'budget').some((f) => /4\.0 MiB|whole file is skipped/.test(f.message)));
});

// ------------------------------------------------------------------ L7
test('L7a: tiny files are shown in bytes, not 0.0 KiB', () => {
  const big = `${'y'.repeat(99)}\n`.repeat(330);
  const d = repo({ 'AGENTS.md': big, 'sub/AGENTS.md': '# s\n' });
  const f = ids(check(d).findings, 'budget').find((x) => x.file === 'sub/AGENTS.md');
  assert.match(f.message, /^4 bytes file is past/);
});

test('L7b: a config that is not an object says so', () => {
  const d = repo({ 'CLAUDE.md': '# x\n', '.memfresh.json': '[1,2]' });
  const r = run(['--root', d, '--no-user']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /config must be a JSON object/);
});

test('L7c: CLAUDE.md symlinked to AGENTS.md is listed with the alias and read by Claude Code', () => {
  const d = project({ 'AGENTS.md': '# x\n' });
  fs.symlinkSync('AGENTS.md', path.join(d, 'CLAUDE.md'));
  const r = run(['list', '--root', d, '--no-user', '--json']);
  const row = JSON.parse(r.stdout).files.find((f) => f.path === 'AGENTS.md');
  assert.deepEqual(row.aliases, ['CLAUDE.md']);
  assert.ok(row.tools.includes('Claude Code (via the CLAUDE.md symlink)'));
  assert.match(run(['list', '--root', d, '--no-user']).stdout, /AGENTS\.md \(also CLAUDE\.md\)/);
});

// ------------------------------------------------------------------ gate
test('gate: --ci and the generated workflow fail on errors only by default', () => {
  assert.match(WORKFLOW, /check --ci --no-user --fail-on error/);
  assert.doesNotMatch(WORKFLOW, /--fail-on warn\n/);
  const warnOnly = repo({ 'CLAUDE.md': '- Use tabs for indentation.\n', 'AGENTS.md': '- Use 2 spaces for indentation.\n', 'src/a.js': '' });
  assert.equal(run(['--root', warnOnly, '--no-user', '--ci']).code, 0);
  assert.equal(run(['--root', warnOnly, '--no-user', '--ci', '--fail-on', 'warn']).code, 1);
});

test('gate: heuristic checks never reach error severity, history-based ones included', () => {
  const d = project({ 'src/old.js': 'x\n', 'CLAUDE.md': 'See `src/old.js` for the entry point.\n' });
  gitInit(d);
  commit(d, 'one');
  fs.renameSync(path.join(d, 'src/old.js'), path.join(d, 'src/new.js'));
  commit(d, 'rename');
  const f = ids(check(d).findings, 'stale-reference');
  assert.equal(f[0].severity, 'warn');
  assert.equal(run(['--root', d, '--no-user', '--ci']).code, 0);
  assert.equal(run(['--root', d, '--no-user', '--ci', '--fail-on', 'warn']).code, 1);
  const h = repo({ 'CLAUDE.md': '- Use tabs for indentation.\n- Use Node 18.\n- See `nowhere/x.ts`.\n', 'AGENTS.md': '- Use 2 spaces for indentation.\n', '.nvmrc': '22\n', 'a.txt': '' });
  for (const x of check(h).findings) assert.notEqual(x.severity, 'error', x.message);
});

// ------------------------------------------------------------------ suppression
test('suppress: <!-- memfresh-ignore --> works on the line, and on the line above when it stands alone', () => {
  const files = (body) => ({ 'CLAUDE.md': body, 'AGENTS.md': '- Use 2 spaces for indentation.\n' });
  const base = ids(check(repo(files('- Use tabs for indentation.\n'))).findings, 'contradiction');
  assert.ok(base.length >= 1);
  assert.deepEqual(ids(check(repo(files('- Use tabs for indentation. <!-- memfresh-ignore contradiction -->\n'))).findings, 'contradiction'), []);
  assert.deepEqual(ids(check(repo(files('<!-- memfresh-ignore contradiction -->\n- Use tabs for indentation.\n'))).findings, 'contradiction'), []);
  // a different id does not suppress
  assert.ok(ids(check(repo(files('- Use tabs for indentation. <!-- memfresh-ignore duplicate -->\n'))).findings, 'contradiction').length >= 1);
});

test('suppress: <!-- memfresh-ignore-file --> silences a whole file, optionally for chosen checks', () => {
  assert.equal(ignoreDirectives(['<!-- memfresh-ignore-file -->']).fileIds, null);
  assert.deepEqual([...ignoreDirectives(['<!-- memfresh-ignore-file missing-path, duplicate -->']).fileIds], ['missing-path', 'duplicate']);
  assert.equal(ignoreDirectives(['x']).fileIds, undefined);
  const body = '<!-- memfresh-ignore-file -->\nSee `src/gone/a.ts` and `src/gone/b.ts`.\n- Use tabs for indentation.\n';
  const d = repo({ 'CLAUDE.md': body, 'AGENTS.md': '- Use 2 spaces for indentation.\n', 'src/x.js': '' });
  assert.deepEqual(bad(check(d).findings), []);
  const some = repo({ 'CLAUDE.md': body.replace('ignore-file', 'ignore-file missing-path'), 'AGENTS.md': '- Use 2 spaces for indentation.\n', 'src/x.js': '' });
  const left = check(some).findings.filter((f) => f.severity !== 'info');
  assert.ok(left.length >= 1 && left.every((f) => f.id !== 'missing-path'));
});

test('suppress: config ignores by check id and by path substring or glob', () => {
  const files = { 'CLAUDE.md': 'See `src/gone/a.ts`.\n', 'docs/CLAUDE.md': 'See `src/gone/b.ts`.\n', 'src/x.js': '' };
  const count = (ignore) => ids(check(repo(files), { config: { ignore } }).findings, 'missing-path').length;
  assert.equal(count([]), 2);
  assert.equal(count(['missing-path']), 0);
  assert.equal(count(['missing-path:docs/']), 1);
  assert.equal(count(['missing-path:docs/**']), 1);
  assert.equal(count(['missing-path:**/CLAUDE.md']), 0);
  assert.equal(count(['missing-path:CLAUDE.md']), 0);
  assert.equal(count(['*:docs/*']), 1);
  assert.equal(count(['duplicate']), 2);
});

test('suppress: the README documents all of it', () => {
  const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  for (const s of ['memfresh-ignore-file', 'memfresh-ignore-next-line', 'stands alone', 'path glob', '--fail-on error']) assert.ok(readme.includes(s), s);
  void execFileSync; void tmp; void write;
});
