import assert from 'node:assert/strict';
import test from 'node:test';
import { check, ids, project } from './helpers.js';

const contra = (files, o) => ids(check(project(files), o).findings, 'contradiction');
const two = (a, b, extra = {}) => contra({ 'CLAUDE.md': a, 'AGENTS.md': b, ...extra });

// [name, CLAUDE.md, AGENTS.md, expected substring in message]
const CONFLICTS = [
  ['package manager: npm vs pnpm', 'Install with `npm install`.', 'Install with `pnpm install`.', 'package manager'],
  ['package manager: prose vs command', 'Always use yarn for packages.', 'Run `bun install` first.', 'package manager'],
  ['package manager: fenced commands', '```\nnpm ci\n```', '```\npnpm install --frozen-lockfile\n```', 'package manager'],
  ['test runner: jest vs vitest', 'Run tests with `npx jest`.', 'Run tests with `npx vitest run`.', 'test runner'],
  ['test runner: prose', 'Tests use jest.', 'We use vitest for tests.', 'test runner'],
  ['test runner: node:test vs mocha', 'Run `node --test`.', 'Run `npx mocha`.', 'test runner'],
  ['test runner: pytest vs unittest', 'Run `pytest -q`.', 'Run `python -m unittest`.', 'test runner'],
  ['indentation: tabs vs spaces', 'Indent with tabs.', 'Use 2 spaces for indentation.', 'indentation'],
  ['indentation: 2 vs 4', 'Use 2 spaces for indentation.', 'Use 4 spaces for indentation.', 'indentation'],
  ['indentation: never tabs vs tabs', 'Never use tabs for indentation.', 'Use tabs for indentation.', 'indentation'],
  ['indentation: spaces not tabs vs tabs not spaces', 'Indent with spaces, not tabs.', 'Indent with tabs, not spaces.', 'indentation'],
  ['quotes', 'Use single quotes for strings.', 'Use double quotes for strings.', 'quote style'],
  ['quotes: negated', 'Never use double quotes in code.', 'Prefer double quotes for strings.', 'quote style'],
  ['formatter', 'Format with `npx prettier --write .`.', 'Format with `biome format --write .`.', 'formatter'],
  ['node version: exact vs exact', 'Target Node 18.', 'Target Node 20.', 'Node version'],
  ['node version: exact vs min', 'Target Node 18.', 'Requires Node >= 20.', 'Node version'],
  ['node version: Node.js 20+ vs 18', 'We need Node.js 20+.', 'Runs on Node v18.', 'Node version'],
  ['python version', 'Use Python 3.9.', 'Requires Python 3.12.', 'Python version'],
  ['always/never', 'Always use semicolons.', 'Never use semicolons.', 'always/never'],
  ['always/never with do not ever', 'Always commit directly to main.', "Don't ever commit directly to main.", 'always/never'],
];
for (const [name, a, b, expect] of CONFLICTS) {
  test(`contradiction TP: ${name}`, () => {
    const f = two(a, b);
    assert.equal(f.length, 1, JSON.stringify(f.map((x) => x.message)));
    assert.ok(f[0].message.includes(expect), f[0].message);
    assert.equal(f[0].severity, 'warn');
    assert.ok(/CLAUDE\.md:\d/.test(f[0].message) && /AGENTS\.md:\d/.test(f[0].message), 'reports both locations');
    assert.equal(f[0].related.length, 1);
  });
}

const CONSISTENT = [
  ['same package manager', 'Install with `pnpm install`.', 'Run `pnpm test`.'],
  ['negation agrees', 'Never use npm, use pnpm.', 'Install with `pnpm install`.'],
  ['instead-of agrees', 'Use pnpm instead of npm.', 'Run `pnpm install`.'],
  ['negated backticked command', 'Use pnpm 9. Avoid `npm install` in this repo.', 'Run `pnpm install`.'],
  ['npm publish is not a PM claim', 'Install with `pnpm install`.', 'Publish with `npm publish`.'],
  ['global npm install', 'Install with `pnpm install`.', 'Then `npm install -g typescript`.'],
  ['npx is not npm', 'Install with `pnpm install`.', 'Run `npx tsc`.'],
  ['one line mentioning two PMs', 'Both `npm install` and `pnpm install` work.', 'Run `pnpm install`.'],
  ['migration line is skipped', 'We migrated from jest to vitest.', 'Run `npx jest`.'],
  ['js vs python runners', 'Run `npx jest`.', 'Run `pytest`.'],
  ['two runners on one line', 'Run `npx jest` for api and `npx vitest` for web.', 'Run `npx jest`.'],
  ['same indentation', 'Use 2 spaces for indentation.', 'Indent with 2 spaces.'],
  ['unnumbered spaces vs numbered', 'Indent with spaces.', 'Use 4 spaces for indentation.'],
  ['spaces without indent context', 'Add 4 spaces of padding in the logo.', 'Use 2 spaces for indentation.'],
  ['quotes in different languages', 'Use single quotes in JavaScript.', 'Use double quotes in Python.'],
  ['quotes for json', 'Use double quotes in JSON files.', 'Use single quotes for strings.'],
  ['node min vs exact compatible', 'Requires Node >= 18.', 'Target Node 20.'],
  ['node versions in one line', 'Supports Node 18, Node 20 and Node 22.', 'Target Node 22.'],
  ['node dropped', 'We dropped Node 16.', 'Target Node 20.'],
  ['node ci matrix', 'The CI matrix runs Node 18.', 'Target Node 22.'],
  ['python min vs exact compatible', 'Python >= 3.9.', 'Use Python 3.12.'],
  ['always vs never different topics', 'Always run the linter.', 'Never run the formatter.'],
  ['always/never with different tails', 'Always run tests when changing src.', 'Never run tests when changing docs.'],
  ['"not always" is not always', 'Tests are not always needed for typos.', 'Never skip tests for typos.'],
  ['scope words differ', 'Use jest for the backend tests.', 'Use vitest for the frontend tests.'],
  ['path scope differs', 'In `packages/api` use tabs for indentation.', 'In `packages/web` use 2 spaces for indentation.'],
  ['formatter agree', 'Run `npx prettier --check .`.', 'Format with prettier.'],
];
for (const [name, a, b] of CONSISTENT) {
  test(`contradiction FP guard: ${name}`, () => {
    assert.deepEqual(two(a, b).map((f) => f.message), []);
  });
}

test('contradiction within one file is reported with both lines', () => {
  const f = contra({ 'CLAUDE.md': 'Use `npm install`.\n\nLater, use `pnpm install`.' });
  assert.equal(f.length, 1);
  assert.equal(f[0].line, 1);
  assert.equal(f[0].related[0].line, 3);
});

test('claim line numbers survive frontmatter', () => {
  const f = contra({ '.cursor/rules/a.mdc': '---\ndescription: x\nalwaysApply: true\n---\nUse 2 spaces for indentation.', 'AGENTS.md': 'Use 4 spaces for indentation.' });
  assert.equal(f.length, 1);
  assert.equal(f[0].file, '.cursor/rules/a.mdc');
  assert.equal(f[0].line, 5);
});

test('nested directory configs are not compared with the root ones', () => {
  const f = contra({ 'CLAUDE.md': 'Use 2 spaces for indentation.', 'legacy/CLAUDE.md': 'Use 4 spaces for indentation.' });
  assert.equal(f.length, 0);
  const g = contra({ 'legacy/CLAUDE.md': 'Use 2 spaces for indentation.', 'legacy/AGENTS.md': 'Use 4 spaces for indentation.' });
  assert.equal(g.length, 1);
});

test('rules scoped by globs only conflict with rules of the same scope', () => {
  const rule = (g, body) => `---\nglobs: ${g}\n---\n${body}`;
  const f1 = contra({ '.cursor/rules/a.mdc': rule('"**/*.py"', 'Use 4 spaces for indentation.'), '.cursor/rules/b.mdc': rule('"**/*.ts"', 'Use 2 spaces for indentation.'), 'src/x.ts': '', 'x.py': '' });
  assert.equal(f1.length, 0);
  const f2 = contra({ '.cursor/rules/a.mdc': rule('"**/*.ts"', 'Use 4 spaces for indentation.'), '.cursor/rules/b.mdc': rule('"**/*.ts"', 'Use 2 spaces for indentation.'), 'src/x.ts': '' });
  assert.equal(f2.length, 1);
});

test('package manager vs lockfile and packageManager field', () => {
  const f = contra({ 'CLAUDE.md': 'Install with `npm install`.', 'pnpm-lock.yaml': '' });
  assert.equal(f.length, 1);
  assert.match(f[0].message, /pnpm-lock\.yaml/);
  assert.equal(contra({ 'CLAUDE.md': 'Install with `pnpm install`.', 'pnpm-lock.yaml': '' }).length, 0);
  assert.equal(contra({ 'CLAUDE.md': 'Install with `npm install`.', 'pnpm-lock.yaml': '', 'package-lock.json': '' }).length, 0, 'ambiguous lockfiles: no verdict');
  const g = contra({ 'CLAUDE.md': 'Install with `yarn install`.', 'package.json': '{"packageManager":"pnpm@9.1.0"}' });
  assert.equal(g.length, 1);
  assert.match(g[0].message, /packageManager says pnpm/);
});

test('node version vs .nvmrc, engines and .tool-versions', () => {
  assert.equal(contra({ 'CLAUDE.md': 'Target Node 18.', '.nvmrc': 'v20.11.0\n' }).length, 1);
  assert.equal(contra({ 'CLAUDE.md': 'Target Node 20.', '.nvmrc': 'v20.11.0\n' }).length, 0);
  assert.equal(contra({ 'CLAUDE.md': 'Target Node 18.', 'package.json': '{"engines":{"node":">=20"}}' }).length, 1);
  assert.equal(contra({ 'CLAUDE.md': 'Target Node 20.', 'package.json': '{"engines":{"node":">=18"}}' }).length, 0);
  assert.equal(contra({ 'CLAUDE.md': 'Target Node 18.', 'package.json': '{"engines":{"node":"^20.1.0"}}' }).length, 1);
  assert.equal(contra({ 'CLAUDE.md': 'Target Node 18.', 'package.json': '{"engines":{"node":">=18 <22"}}' }).length, 0, 'complex ranges are not judged');
  assert.equal(contra({ 'CLAUDE.md': 'Target Node 18.', '.nvmrc': 'lts/*' }).length, 0);
  assert.equal(contra({ 'CLAUDE.md': 'Target Node 18.', '.tool-versions': 'nodejs 20.1.0\n' }).length, 1);
});

test('python version vs pyproject, .python-version', () => {
  assert.equal(contra({ 'CLAUDE.md': 'Use Python 3.9.', 'pyproject.toml': '[project]\nrequires-python = ">=3.10"\n' }).length, 1);
  assert.equal(contra({ 'CLAUDE.md': 'Use Python 3.12.', 'pyproject.toml': '[project]\nrequires-python = ">=3.10"\n' }).length, 0);
  assert.equal(contra({ 'CLAUDE.md': 'Use Python 3.9.', '.python-version': '3.12.1\n' }).length, 1);
});

test('formatter vs configured tool', () => {
  assert.equal(contra({ 'CLAUDE.md': 'Run `npx prettier --write .`.', 'biome.json': '{}' }).length, 1);
  assert.equal(contra({ 'CLAUDE.md': 'Run `npx prettier --write .`.', 'biome.json': '{}', '.prettierrc': '{}' }).length, 0);
  assert.equal(contra({ 'CLAUDE.md': 'Run `npx biome check .`.', 'package.json': '{"devDependencies":{"prettier":"3"}}' }).length, 1);
});

test('user scope vs project is downgraded to info', () => {
  const home = project({ '.claude/CLAUDE.md': 'Use 4 spaces for indentation.' });
  const dir = project({ 'CLAUDE.md': 'Use 2 spaces for indentation.' });
  const f = ids(check(dir, { user: true, home }).findings, 'contradiction');
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, 'info');
  assert.match(f[0].message, /user scope vs project/);
});

test('contradictions in fenced prose are ignored for prose detectors', () => {
  assert.equal(two('```\nUse 2 spaces for indentation.\n```', 'Use 4 spaces for indentation.').length, 0);
});
