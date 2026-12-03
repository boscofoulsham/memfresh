import assert from 'node:assert/strict';
import test from 'node:test';
import { CORPUS } from './corpus.js';
import { check, gitInit, commit, project } from './helpers.js';

// The bar: no warnings or errors on realistic, correct instruction files.
for (const [name, files] of Object.entries(CORPUS)) {
  test(`corpus: ${name} has no warnings or errors`, () => {
    const dir = project(files);
    gitInit(dir);
    commit(dir, 'init');
    for (const withGit of [true, false]) {
      const target = withGit ? dir : project(files);
      const { findings, d } = check(target);
      assert.ok(d.sources.length >= 1);
      const bad = findings.filter((f) => f.severity !== 'info');
      assert.deepEqual(bad.map((f) => `${f.file}:${f.line} ${f.id} ${f.message}`), [], `${name} (git: ${withGit})`);
    }
  });
}

test('corpus has at least 10 projects', () => {
  assert.ok(Object.keys(CORPUS).length >= 10);
});

// Regressions found while building the corpus.
test('corpus-found: placeholders, bare globs and generic directory names are not missing paths', () => {
  const dir = project({
    'src/a/tests/x.js': '',
    'CLAUDE.md': 'Name posts `YYYY-MM-DD-slug.md`.\nTests live in each package\'s `tests/` directory.\nUse `*.test.ts` naming.\n',
  });
  const { findings } = check(dir);
  assert.deepEqual(findings.filter((f) => f.severity !== 'info'), []);
});
