import assert from 'node:assert/strict';
import test from 'node:test';
import { pathCandidate } from '../src/refs.js';
import { check, ids, project } from './helpers.js';

const base = {
  'package.json': '{"scripts":{"build":"x"}}',
  'src/app.ts': '',
  'src/lib/util.ts': '',
  'docs/guide.md': '',
  'scripts/deploy.sh': '',
};

function paths(claude, extra = {}) {
  const dir = project({ ...base, ...extra, 'CLAUDE.md': claude });
  return ids(check(dir).findings, 'missing-path');
}

// ---- true positives
const TP = [
  ['backticked missing file under an existing dir', 'See `src/missing.ts` for it.', 'src/missing.ts'],
  ['missing dir with trailing slash under common name', 'Docs go in `documentation/` and `docs/old/`.', 'docs/old'],
  ['explicit relative path', 'Run `./scripts/nope.sh` first.', 'scripts/nope.sh'],
  ['bare prose path with extension', 'The config is at src/config/app.json today.', 'src/config/app.json'],
  ['markdown link destination', 'Read [the guide](docs/missing-guide.md).', 'docs/missing-guide.md'],
  ['path with :line suffix', 'See `src/gone.ts:42`.', 'src/gone.ts'],
  ['single filename that exists nowhere', 'Edit `tsconfig.base.json` for paths.', 'tsconfig.base.json'],
];
for (const [name, text, expected] of TP) {
  test(`missing-path TP: ${name}`, () => {
    const f = paths(text);
    assert.ok(f.some((x) => x.message.includes(`\`${expected}`)), JSON.stringify(f));
    assert.equal(f[0].file, 'CLAUDE.md');
    assert.equal(f[0].line, 1);
    assert.ok(f[0].fix);
  });
}

test('missing-path suggests a unique same-name file elsewhere', () => {
  const f = paths('Open `src/old/util.ts`.');
  assert.match(f[0].fix, /src\/lib\/util\.ts/);
});

test('missing-path reports the right line number', () => {
  const f = paths('# Title\n\nok `src/app.ts`\n\nbad `src/nope.ts`');
  assert.equal(f.length, 1);
  assert.equal(f[0].line, 5);
});

test('glob matching nothing is flagged, matching glob is not', () => {
  assert.equal(paths('Tests in `src/**/*.test.ts`.').length, 1);
  assert.equal(paths('Sources in `src/**/*.ts`.').length, 0);
  assert.equal(paths('All `*.md` files.').length, 0);
});

// ---- false positives (must NOT be flagged)
const FP = [
  ['existing file', 'See `src/app.ts`.'],
  ['existing dir', 'Look in `src/` and `docs/`.'],
  ['URL', 'See https://example.com/docs/missing.md and `https://x.dev/a/b.ts`.'],
  ['link to URL', 'See [site](https://example.com/src/gone.ts).'],
  ['anchor link', 'See [below](#src/gone).'],
  ['e.g. line', 'e.g. `src/not-real.ts` is an example.'],
  ['example word', 'For example, put it in `src/example/thing.ts`.'],
  ['such as', 'Files such as `src/other.ts` exist.'],
  ['create verb', 'Create `src/new/feature.ts` for each feature.'],
  ['output verb', 'The build writes to `dist/bundle.js`.'],
  ['negation', 'Never edit `src/generated/schema.ts` by hand.'],
  ['gitignored-ish dirs', 'Output goes to `dist/` and `node_modules/foo/index.js` and `coverage/`.'],
  ['.env file', 'Copy `.env.local` and `.env` first.'],
  ['placeholder', 'Run `src/<name>/index.ts` and `src/${dir}/x.ts` and `path/to/...`.'],
  ['product names', 'Built with `Node.js`, `Next.js` and `three.js`.'],
  ['slash words', 'Use `and/or` and `client/server` and `TCP/IP`.'],
  ['package scope', 'Install `@types/node` and `@scope/pkg/index.js`.'],
  ['owner/repo slug', 'Based on `acme/widgets` and `facebook/react`.'],
  ['unanchored dir', 'The `legacy/` folder is elsewhere.'],
  ['unanchored deep file in unknown tree', 'See `express/lib/router.js` in dependencies.'],
  ['domain-like', 'See `github.com/acme/repo` for details.'],
  ['absolute path', 'Logs are in `/var/log/app.log` and `/etc/hosts`.'],
  ['home path', 'Config at `~/.config/app/settings.json`.'],
  ['version-like and fractions', 'Use `1.2.3`, `3/4` and `v2/v3`.'],
  ['command in span', 'Run `npm run build` then `git commit -m "x"`.'],
  ['flag', 'Pass `--config src/missing.json` to it.'],
  ['ignored word', 'Add `*.log` to .gitignore and `tmp/cache.json` is ignored.'],
  ['filename that exists elsewhere', 'Edit `util.ts` when needed.'],
  ['inside fenced block', '```\ncat src/not-here.ts\n```'],
];
for (const [name, text] of FP) {
  test(`missing-path FP guard: ${name}`, () => {
    assert.deepEqual(paths(text).map((f) => f.message), []);
  });
}

test('paths resolve relative to the containing file as well as the root', () => {
  const dir = project({ 'pkg/CLAUDE.md': 'See `src/inner.ts`.', 'pkg/src/inner.ts': '' });
  assert.equal(ids(check(dir).findings, 'missing-path').length, 0);
});

test('gitignored paths are not flagged (git check-ignore)', async () => {
  const { gitInit, commit } = await import('./helpers.js');
  const dir = project({ '.gitignore': 'generated/\n', 'src/a.ts': '', 'CLAUDE.md': 'Output is in `generated/api/client.ts` and `src/b.ts`.' });
  gitInit(dir);
  commit(dir, 'init');
  const f = ids(check(dir).findings, 'missing-path');
  assert.deepEqual(f.map((x) => x.message), ['`src/b.ts` does not exist']);
});

test('inline ignore comments suppress findings', () => {
  assert.equal(paths('See `src/gone.ts` <!-- memfresh-ignore missing-path -->').length, 0);
  assert.equal(paths('<!-- memfresh-ignore-next-line -->\nSee `src/gone.ts`').length, 0);
});

test('config ignore rules suppress findings', () => {
  const dir = project({ ...base, 'CLAUDE.md': 'See `src/gone.ts`.' });
  assert.equal(check(dir, { config: { ignore: ['missing-path'] } }).findings.length, 0);
  assert.equal(check(dir, { config: { ignore: ['missing-path:CLAUDE.md'] } }).findings.length, 0);
  assert.equal(ids(check(dir, { config: { ignore: ['missing-path:other.md'] } }).findings, 'missing-path').length, 1);
});

test('rule globs that match nothing are flagged (Cursor globs and Claude paths)', () => {
  const dir = project({
    ...base,
    '.cursor/rules/a.mdc': '---\nglobs: "**/*.py"\n---\n- Be nice to the snake.',
    '.cursor/rules/b.mdc': '---\nglobs: src/**/*.ts\n---\n- Be nice to types.',
    '.claude/rules/c.md': '---\npaths:\n  - "lib/**/*.rb"\n---\nBe gentle with rubies.',
  });
  const f = ids(check(dir).findings, 'missing-path');
  assert.deepEqual(f.map((x) => x.file).sort(), ['.claude/rules/c.md', '.cursor/rules/a.mdc']);
  assert.equal(f.find((x) => x.file === '.cursor/rules/a.mdc').line, 2);
});

test('pathCandidate unit cases', () => {
  const c = (s, span = true) => pathCandidate(s, { fromCodeSpan: span });
  assert.deepEqual(c('src/a.ts:10:2'), { path: 'src/a.ts', isDir: false, isGlob: false, explicitRel: false });
  assert.equal(c('docs/').isDir, true);
  assert.equal(c('./x/y.sh').explicitRel, true);
  assert.equal(c('foo bar/baz.ts'), null);
  assert.equal(c('README.md', false), null); // bare prose single name is not a path
  assert.equal(c('README.md').path, 'README.md');
  assert.equal(c('a/b', false), null); // bare prose, no extension
  assert.equal(c(''), null);
});

test('user-scope files are not path-checked', () => {
  const home = project({ '.claude/CLAUDE.md': 'See `src/nowhere/at-all.ts`.' });
  const dir = project({ 'CLAUDE.md': 'ok', 'src/a.ts': '' });
  const { findings } = check(dir, { user: true, home });
  assert.equal(ids(findings, 'missing-path').length, 0);
});
