import assert from 'node:assert/strict';
import test from 'node:test';
import { commandsInCode, parseJustRecipes, parseMakeTargets } from '../src/refs.js';
import { check, ids, project } from './helpers.js';

const PJ = JSON.stringify({ scripts: { build: 'x', test: 'y', 'lint:fix': 'z', dev: 'd' } });
const scripts = (md, files = {}) => ids(check(project({ 'package.json': PJ, ...files, 'CLAUDE.md': md })).findings, 'missing-script');

const TP = [
  ['npm run in span', 'Run `npm run deploy` now.', 'deploy'],
  ['npm run in prose', 'Before pushing, npm run release-check.', 'release-check'],
  ['pnpm run', 'Use `pnpm run lint` to lint.', 'lint'],
  ['yarn run', 'Use `yarn run storybook`.', 'storybook'],
  ['bun run', 'Use `bun run serve`.', 'serve'],
  ['bare pnpm script', 'Use `pnpm typecheck`.', 'typecheck'],
  ['bare yarn script', 'Use `yarn typecheck`.', 'typecheck'],
  ['fenced block', '```bash\nnpm run migrate\n```', 'migrate'],
  ['after && in span', 'Run `npm run build && npm run publish-docs`.', 'publish-docs'],
  ['with $ prompt', '```sh\n$ npm run seed\n```', 'seed'],
  ['npm run with a script flag', 'Run `npm run --silent smoke`.', 'smoke'],
  ['env prefix', 'Run `CI=1 npm run e2e`.', 'e2e'],
];
const SOFT = new Set(['yarn run', 'bare pnpm script', 'bare yarn script']); // may be a dependency binary: info only
for (const [name, md, script] of TP) {
  test(`missing-script TP: ${name}`, () => {
    const f = scripts(md);
    assert.equal(f.length, 1, JSON.stringify(f));
    assert.ok(f[0].message.includes(script));
    assert.equal(f[0].severity, SOFT.has(name) ? 'info' : 'error');
  });
}

test('missing-script: npm test without a test script is flagged', () => {
  const f = ids(check(project({ 'package.json': '{"scripts":{"build":"x"}}', 'CLAUDE.md': 'Run `npm test`.' })).findings, 'missing-script');
  assert.equal(f.length, 1);
});

test('missing-script suggests similar scripts', () => {
  const f = scripts('Run `npm run lint`.');
  assert.match(f[0].fix, /lint:fix/);
});

const FP = [
  ['existing script', 'Run `npm run build` and `npm test`.'],
  ['colon script', 'Run `npm run lint:fix`.'],
  ['pnpm builtins', 'Use `pnpm install`, `pnpm add x`, `pnpm dlx y`, `pnpm exec z`, `pnpm store prune`.'],
  ['yarn builtins', 'Use `yarn install`, `yarn add x`, `yarn workspace a build`, `yarn dlx y`.'],
  ['npm builtins', 'Use `npm install`, `npm ci`, `npm publish`, `npm view x`.'],
  ['bare npm start', 'Use `npm start` for the server.'],
  ['bun builtin test and install', 'Use `bun test` and `bun install` and `bun x tool`.'],
  ['bun run file', 'Use `bun run src/index.ts`.'],
  ['workspace flag', 'Use `npm run build -w packages/a` or `pnpm -r run build` or `npm run -w a other`.'],
  ['placeholder', 'Use `npm run <script>` and `npm run name` and `npm run $TASK`.'],
  ['e.g. line', 'e.g. `npm run whatever`.'],
  ['negation', 'Never use `npm run publish-everything`.'],
  ['prose npm without run', 'We use npm to manage packages and run things.'],
  ['glob script', 'Use `npm run build:*`.'],
  ['global install', 'Use `npm install -g typescript`.'],
  ['make in prose', 'Please make sure the build passes and make changes small.'],
  ['just in prose', 'Just run the tests; just keep it simple.'],
];
for (const [name, md] of FP) {
  test(`missing-script FP guard: ${name}`, () => {
    assert.deepEqual(scripts(md).map((f) => f.message), []);
  });
}

test('missing-script: no package.json anywhere means nothing to verify', () => {
  const f = ids(check(project({ 'CLAUDE.md': 'Run `npm run whatever`.' })).findings, 'missing-script');
  assert.equal(f.length, 0);
});

test('missing-script is workspace-aware: nearest package.json, cd, and workspace roots', () => {
  const files = {
    'package.json': '{"workspaces":["packages/*"],"scripts":{"build":"x"}}',
    'packages/api/package.json': '{"scripts":{"serve":"s"}}',
    'packages/web/package.json': '{"scripts":{"storybook":"s"}}',
    'packages/api/CLAUDE.md': 'Run `npm run serve`. Also `npm run nope`.',
    'CLAUDE.md': 'Run `cd packages/api && npm run serve`. And `npm run storybook`. And `npm run absent`.',
  };
  const f = ids(check(project(files)).findings, 'missing-script');
  assert.deepEqual(f.map((x) => `${x.file}: ${x.message.match(/run (\S+)`/)[1]}`).sort(), ['CLAUDE.md: absent', 'packages/api/CLAUDE.md: nope']);
});

test('make targets', () => {
  const mk = 'VAR := 1\n.PHONY: ci\nbuild: deps\n\tgo build\ndeps test:\n\tgo test\n%.o: %.c\n\tcc\n';
  const f = (md, files = { Makefile: mk }) => ids(check(project({ ...files, 'CLAUDE.md': md })).findings, 'missing-script').map((x) => x.message);
  assert.deepEqual(f('Run `make build`, `make test`, `make deps` and `make ci`.'), []);
  assert.equal(f('Run `make release`.').length, 1);
  assert.deepEqual(f('Run `make -C sub release` and `make -f other.mk x`.'), []);
  assert.deepEqual(f('Run `make release`.', { Makefile: `${mk}include more.mk\n` }), []);
  assert.match(f('Run `make release`.', { 'src/a.ts': '' })[0], /no Makefile/);
  assert.deepEqual(f('Run `make`.'), []);
  assert.deepEqual(f('Run `make FOO=1`.'), []);
});

test('just recipes', () => {
  const jf = 'set shell := ["bash", "-c"]\nalias b := build\nbuild:\n  cargo build\n@test arg="x":\n  cargo test\n';
  const f = (md, files = { justfile: jf }) => ids(check(project({ ...files, 'CLAUDE.md': md })).findings, 'missing-script').map((x) => x.message);
  assert.deepEqual(f('Run `just build`, `just test` and `just b`.'), []);
  assert.equal(f('Run `just deploy`.').length, 1);
  assert.deepEqual(f('Run `just --list`.'), []);
  assert.match(f('Run `just deploy`.', { 'a.txt': '' })[0], /no justfile/);
  assert.deepEqual(f('Run `just deploy`.', { justfile: `import 'x.just'\n${jf}` }), []);
});

test('parsers: make and just', () => {
  const m = parseMakeTargets('a b: c\n\tcmd\nX = y\n-include z\n');
  assert.deepEqual([...m.targets].sort(), ['a', 'b']);
  assert.equal(m.hasInclude, true);
  assert.deepEqual([...parseJustRecipes('x:\n  y\nmod foo\n').recipes], ['x']);
});

test('commandsInCode tracks cd and splits on separators', () => {
  const c = commandsInCode('cd web && pnpm run dev; make all | cat');
  assert.deepEqual(c.map((x) => [x.tool, x.name, x.cwd]), [['pnpm', 'dev', 'web'], ['make', 'all', 'web']]);
});
