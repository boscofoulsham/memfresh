import assert from 'node:assert/strict';
import test from 'node:test';
import { CORPUS3 } from './corpus3.js';
import { check, commit, gitInit, project, run } from './helpers.js';

for (const [name, files] of Object.entries(CORPUS3)) {
  test(`round-3 corpus: ${name} has no warnings or errors, with and without git`, () => {
    const dir = project(files);
    gitInit(dir);
    commit(dir, 'init');
    const { findings } = check(dir);
    assert.deepEqual(findings.filter((f) => f.severity !== 'info').map((f) => `${f.file}:${f.line} ${f.id} ${f.message}`), []);
    const plain = project(files);
    assert.deepEqual(check(plain).findings.filter((f) => f.severity !== 'info').map((f) => `${f.id} ${f.message}`), []);
    const r = run(['--root', dir, '--no-user', '--ci', '--fail-on', 'warn']);
    assert.equal(r.code, 0, r.stdout);
  });
}

test('round-3 corpus has 10 projects', () => assert.equal(Object.keys(CORPUS3).length, 10));
