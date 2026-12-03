// Regression tests for independent review round 5 (REVIEW-5.md).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { commandsInCode } from '../src/refs.js';
import { check, commit, git, gitInit, ids, project, run, tmp, write } from './helpers.js';

const bad = (f) => f.filter((x) => x.severity !== 'info').map((x) => `${x.severity} ${x.id} ${x.message}`);
const all = (f) => f.map((x) => `${x.severity} ${x.id} ${x.message}`);
const repo = (files) => {
  const d = project(files);
  gitInit(d);
  commit(d, 'init');
  return d;
};
const pkg = (scripts) => JSON.stringify({ scripts }, null, 2);

// ------------------------------------------------------------------ H1
test('H1: pnpm test:unit, yarn test:e2e and pnpm test-ci are checked by their own names', () => {
  assert.deepEqual(commandsInCode('pnpm test:unit').map((c) => c.name), ['test:unit']);
  assert.deepEqual(commandsInCode('yarn test:e2e').map((c) => c.name), ['test:e2e']);
  assert.deepEqual(commandsInCode('pnpm test-ci').map((c) => c.name), ['test-ci']);
  assert.deepEqual(commandsInCode('yarn test:integration:modules').map((c) => c.name), ['test:integration:modules']);
  for (const plain of ['pnpm test', 'yarn test', 'npm test', 'pnpm t', 'yarn t']) assert.deepEqual(commandsInCode(plain).map((c) => c.name), ['test'], plain);
  assert.deepEqual(commandsInCode('pnpm test --run').map((c) => c.name), ['test']);
});

test('H1: no false error when package.json has test:unit and test:e2e but no plain test', () => {
  const scripts = pkg({ 'test:unit': 'vitest run', 'test:e2e': 'playwright test', 'test-ci': 'vitest run --coverage' });
  const d = repo({ 'package.json': scripts, 'pnpm-lock.yaml': '', 'CLAUDE.md': '- Unit tests: `pnpm test:unit`.\n- E2E: `pnpm test:e2e`.\n- CI: `pnpm test-ci`.\n' });
  assert.deepEqual(all(check(d).findings), []);
  assert.equal(run(['--root', d, '--no-user', '--ci']).code, 0);
  const y = repo({ 'package.json': scripts, 'yarn.lock': '', 'CLAUDE.md': '- E2E: `yarn test:e2e`, unit: `yarn test:unit`.\n' });
  assert.deepEqual(all(check(y).findings), []);
});

test('H1: a missing test:* script is reported even when a plain test script exists', () => {
  const d = repo({
    'package.json': pkg({ test: 'vitest run', 'test:unit': 'vitest run' }),
    'pnpm-lock.yaml': '',
    'CLAUDE.md': '- Integration: `pnpm test:integration`.\n- Modules: `yarn test:integration:modules`.\n- Also `pnpm test:unit` and `pnpm test`.\n',
  });
  const f = ids(check(d).findings, 'missing-script');
  assert.deepEqual(f.map((x) => x.line), [1, 2]);
  assert.ok(f.every((x) => x.severity === 'error'));
  assert.match(f[0].message, /`pnpm test:integration`/);
  assert.match(f[1].message, /`yarn test:integration:modules`/);
  assert.equal(run(['--root', d, '--no-user', '--ci']).code, 1);
});

test('H1: pnpm test-foo with no such script is looked up by that name; a plain missing test still is an error', () => {
  const d = repo({ 'package.json': pkg({ build: 'tsc' }), 'CLAUDE.md': '- Run `pnpm test-foo` and then `npm test`.\n' });
  const f = ids(check(d).findings, 'missing-script');
  assert.equal(f.length, 2);
  assert.match(f[1].message, /`pnpm test-foo`/);
  assert.equal(f[1].severity, 'info', 'a hyphenated name might be a dependency binary');
  assert.match(f[0].message, /`npm run test`/);
  assert.equal(f[0].severity, 'error');
  // with a plain test script the same line only reports test-foo
  const e = repo({ 'package.json': pkg({ test: 'vitest' }), 'CLAUDE.md': '- Run `pnpm test-foo` and then `npm test`.\n' });
  assert.deepEqual(ids(check(e).findings, 'missing-script').map((x) => x.message.match(/`([^`]+)`/)[1]), ['pnpm test-foo']);
});

// ------------------------------------------------------------------ M1
const warns = (files, id = 'contradiction') => ids(check(project(files)).findings, id).filter((f) => f.severity === 'warn');

test('M1: "tabs" in a formatter or style list is an indentation claim', () => {
  assert.equal(warns({ 'CLAUDE.md': '- Formatting is Prettier: tabs, single quotes.\n', 'AGENTS.md': '- Use 2-space indentation in every file.\n' }).length, 1);
  assert.equal(warns({ 'CLAUDE.md': '- gofmt (tabs) is non-negotiable.\n', 'AGENTS.md': '- Use 4 spaces for indentation.\n' }).length, 1);
  // not an indentation claim without a formatter or indentation word, or when it is browser tabs
  assert.equal(warns({ 'CLAUDE.md': '- Close the browser tabs when you are done.\n', 'AGENTS.md': '- Use 2-space indentation in every file.\n' }).length, 0);
  assert.equal(warns({ 'CLAUDE.md': '- Prettier: tabs, single quotes.\n', 'AGENTS.md': '- Prettier: tabs.\n' }).length, 0);
});

test('M1: .prettierrc useTabs, biome indentStyle and .editorconfig indent_style are evidence', () => {
  const rule = { 'CLAUDE.md': '- Use 2-space indentation in every file.\n' };
  const f = ids(check(project({ ...rule, '.prettierrc': '{ "useTabs": true }\n' })).findings, 'contradiction');
  assert.equal(f.length, 1);
  assert.match(f[0].message, /\.prettierrc sets tabs/);
  assert.equal(ids(check(project({ ...rule, '.prettierrc.yaml': 'useTabs: true\n' })).findings, 'contradiction').length, 1);
  assert.equal(ids(check(project({ ...rule, 'biome.json': '{ "formatter": { "indentStyle": "tab" } }\n' })).findings, 'contradiction').length, 1);
  assert.equal(ids(check(project({ ...rule, '.editorconfig': 'root = true\n\n[*]\nindent_style = tab\n' })).findings, 'contradiction').length, 1);
  assert.equal(ids(check(project({ 'CLAUDE.md': '- Indent with tabs.\n', '.editorconfig': '[*]\nindent_style = space\nindent_size = 2\n' })).findings, 'contradiction').length, 1);
  // agreeing evidence, other sections, scoped rules and user scope are not conflicts
  assert.equal(ids(check(project({ ...rule, '.prettierrc': '{ "useTabs": false }\n' })).findings, 'contradiction').length, 0);
  assert.equal(ids(check(project({ ...rule, '.editorconfig': '[*]\nindent_style = space\n[Makefile]\nindent_style = tab\n' })).findings, 'contradiction').length, 0);
  assert.equal(ids(check(project({ ...rule, '.editorconfig': '[*.go]\nindent_style = tab\n' })).findings, 'contradiction').length, 0);
  assert.equal(ids(check(project({ 'CLAUDE.md': '- YAML files use 2 spaces for indentation.\n', '.prettierrc': '{ "useTabs": true }\n' })).findings, 'contradiction').length, 0);
});

test('M1: "Unit tests use Vitest" conflicts with a general "Tests use Jest"', () => {
  assert.equal(warns({ 'CLAUDE.md': '- Unit tests use Vitest.\n', 'AGENTS.md': '- Tests use Jest.\n' }).length, 1);
  // other kinds of tests and other parts of the project stay separate
  assert.equal(warns({ 'CLAUDE.md': '- Integration tests use Vitest.\n', 'AGENTS.md': '- Tests use Jest.\n' }).length, 0);
  assert.equal(warns({ 'CLAUDE.md': '- Frontend unit tests use Vitest.\n', 'AGENTS.md': '- Tests use Jest.\n' }).length, 0);
});

test('M1: a runner named right after the test command is a claim', () => {
  assert.equal(warns({ 'CLAUDE.md': '- `npm test` - Vitest unit tests (router tests call procedures directly).\n', 'AGENTS.md': '- Tests use Jest; mock Prisma with `jest-mock-extended`.\n' }).length, 1);
  assert.equal(warns({ 'CLAUDE.md': '- Run the tests with `npm test` (Vitest).\n', 'AGENTS.md': '- Tests use Jest.\n' }).length, 1);
  assert.equal(warns({ 'CLAUDE.md': '- Unit tests: `yarn test` (Jest, via Turbo).\n', 'AGENTS.md': '- Tests use Jest.\n' }).length, 0);
});

test('M1: the verb "touch" in prose is not a create command, the shell command is', () => {
  const files = { 'plugins/modules/user_quota.py': 'x\n'.repeat(4), 'CLAUDE.md': '' };
  const mk = (line) => {
    const d = repo({ ...files, 'plugins/modules/quota.py': 'q\n'.repeat(5) });
    git(d, ['mv', 'plugins/modules/quota.py', 'plugins/modules/renamed_quota.py']);
    commit(d, 'rename');
    fs.writeFileSync(path.join(d, 'CLAUDE.md'), line);
    return check(d).findings;
  };
  assert.equal(ids(mk('- Quota handling (the module most people touch): `plugins/modules/quota.py`.\n'), 'stale-reference').length, 1);
  assert.equal(ids(mk('- Run touch plugins/modules/quota.py to create it.\n'), 'stale-reference').length, 0);
  assert.equal(ids(mk('- To start: touch `plugins/modules/quota.py`.\n'), 'stale-reference').length, 0);
});

test('M1: "Always use Gson for JSON parsing" conflicts with "Never use Gson"', () => {
  assert.equal(warns({ 'CLAUDE.md': '- Never use Gson; use kotlinx.serialization.\n', 'AGENTS.md': '- Always use Gson for JSON parsing.\n' }).length, 1);
  // "for JSON files" does name a file kind, so it stays scoped
  assert.equal(warns({ 'CLAUDE.md': '- Never use Gson.\n', 'AGENTS.md': '- Always use Gson for JSON files.\n' }).length, 0);
});

// ------------------------------------------------------------------ L1
/** src/middleware/cors.ts deleted; CLAUDE.md holds `note`. */
function deleted(note) {
  const d = repo({ 'src/middleware/cors.ts': 'export const cors = 1;\n'.repeat(4), 'src/middleware/auth.ts': 'a\n' });
  git(d, ['rm', '-q', 'src/middleware/cors.ts']);
  commit(d, 'drop cors');
  fs.writeFileSync(path.join(d, 'CLAUDE.md'), note);
  commit(d, 'notes');
  return d;
}

test('L1: dropped / retired / older / in favour of notes are history, not live references', () => {
  for (const note of [
    '- We dropped our own CORS middleware (`src/middleware/cors.ts`) in favour of `hono/cors`.\n',
    '- `src/middleware/cors.ts` has been retired.\n',
    '- Older issues and PRs still mention `src/middleware/cors.ts`; read them as `hono/cors`.\n',
    '- CORS is now `hono/cors`; `src/middleware/cors.ts` is gone.\n',
    '- `src/middleware/cors.ts` was deleted and replaced.\n',
    '- `src/middleware/cors.ts` became `hono/cors`.\n',
  ]) assert.deepEqual(bad(check(deleted(note)).findings), [], note);
  assert.equal(bad(check(deleted('- CORS lives in `src/middleware/cors.ts`.\n')).findings).length, 1, 'a plain present-tense reference still warns');
});

test('L1: date placeholders such as YYYYMMDDA-name.ts are not paths', () => {
  const d = repo({ 'src/index.ts': 'x\n', 'CLAUDE.md': '- New migrations are named `YYYYMMDDA-description.ts`, `YYYYMMDDHHMMSS-add-users.ts` or `YYYYMMDD-name.ts`.\n- Keep `src/YYYYMMDD/x.ts` out.\n' });
  assert.deepEqual(all(check(d).findings), []);
  assert.equal(ids(check(repo({ 'src/index.ts': 'x\n', 'CLAUDE.md': '- Migrations live in `src/migrations/up.ts`.\n' })).findings, 'missing-path').length, 1);
});

// ------------------------------------------------------------------ L2
test('L2: a year is history only after a time preposition', () => {
  const plain = deleted('- Since the 2024 rewrite, auth lives in `src/middleware/cors.ts`.\n');
  assert.equal(bad(check(plain).findings).length, 1);
  assert.deepEqual(bad(check(deleted('- In 2024 we removed `src/middleware/cors.ts` from the build.\n')).findings), []);
  assert.deepEqual(bad(check(deleted('- `src/middleware/cors.ts` existed until 2024.\n')).findings), []);
});

// ------------------------------------------------------------------ L3
test('L3: the global Codex AGENTS.md is read by Codex only', () => {
  const home = tmp('memfresh-home-');
  write(home, { '.codex/AGENTS.md': '- global\n' });
  const d = project({ 'CLAUDE.md': '# p\n' });
  const r = run(['list', '--root', d, '--json'], { env: { HOME: home } });
  const rows = JSON.parse(r.stdout).files;
  const g = rows.find((x) => x.path.endsWith('.codex/AGENTS.md'));
  assert.deepEqual(g.tools, ['Codex']);
  const project1 = project({ 'AGENTS.md': '- x\n' });
  const p = JSON.parse(run(['list', '--root', project1, '--json'], { env: { HOME: home } }).stdout).files.find((x) => x.path === 'AGENTS.md');
  assert.deepEqual(p.tools, ['Codex', 'Claude Code (only if no CLAUDE.md)']);
});

// ------------------------------------------------------------------ L4
test('L4: a line that names both the old and the new path produces no finding at all', () => {
  const d = repo({ 'src/server.ts': 'export const s = 1;\n'.repeat(5), 'a.txt': '' });
  fs.mkdirSync(path.join(d, 'src/app'), { recursive: true });
  git(d, ['mv', 'src/server.ts', 'src/app/index.ts']);
  commit(d, 'rename');
  for (const note of ['- Entry point is `src/app/index.ts` (renamed from `src/server.ts`).\n', '- `src/server.ts` was renamed to `src/app/index.ts`.\n']) {
    fs.writeFileSync(path.join(d, 'CLAUDE.md'), note);
    commit(d, 'notes');
    assert.deepEqual(all(check(d).findings), [], note);
  }
});

// ------------------------------------------------------------------ L6
test('L6: compatible Node claims from one line are shown together, not as a conflict', () => {
  const d = project({ 'AGENTS.md': '- Use Node 18 or newer; CI runs Node 20.\n', 'CLAUDE.md': '- Use Node 16 locally.\n' });
  const f = ids(check(d).findings, 'contradiction');
  assert.equal(f.length, 1);
  assert.match(f[0].message, /node >=18 \/ node 20 \(AGENTS\.md:1\) vs node 16 \(CLAUDE\.md:1\)/);
  assert.deepEqual(f[0].related.map((r) => `${r.file}:${r.line}`), ['CLAUDE.md:1'], 'the finding sits on AGENTS.md:1; its other claim is not repeated');
});
