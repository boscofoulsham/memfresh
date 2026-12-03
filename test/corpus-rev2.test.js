import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { REPO, commit, gitInit, project, run, tmp, write } from './helpers.js';

// 18 realistic, correct projects written by the round-2 reviewer (modelled on popular open-source
// repositories; invented content). Each must produce no warnings, no errors and no crash.
const CORPUS2 = JSON.parse(fs.readFileSync(path.join(REPO, 'test', 'fixtures', 'rev2-corpus.json'), 'utf8'));

for (const [name, all] of Object.entries(CORPUS2)) {
  test(`reviewer corpus: ${name} has no warnings, errors or crashes`, () => {
    const { __memory__: mem, ...files } = all;
    const dir = project(files);
    gitInit(dir);
    commit(dir, 'init');
    const args = ['--root', dir, '--no-user', '--json'];
    if (mem) args.push('--claude-memory-dir', write(tmp(), mem));
    const r = run(args);
    assert.equal(r.stderr, '', 'no stderr');
    const out = JSON.parse(r.stdout);
    const bad = out.findings.filter((f) => f.severity !== 'info');
    assert.deepEqual(bad.map((f) => `${f.file}:${f.line} ${f.id} ${f.message}`), []);
    assert.ok(r.code === 0, `exit ${r.code}`);
  });
}

test('reviewer corpus has 18 projects', () => {
  assert.equal(Object.keys(CORPUS2).length, 18);
});
