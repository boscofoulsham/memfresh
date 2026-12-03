import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { REPO, run, tmp } from './helpers.js';

// The round-4 reviewer's 20 clean projects and the same projects with 20 planted problems
// (test/fixtures/rev4-*.tgz, git history included). Invented content.
const FIX = path.join(REPO, 'test', 'fixtures');

function extract(name) {
  const dir = tmp('memfresh-rev4-');
  execFileSync('tar', ['xzf', path.join(FIX, name), '-C', dir]);
  return dir;
}

function scoreCorpus(dir) {
  const home = path.join(dir, 'HOME');
  const memRoot = path.join(home, '.claude', 'projects');
  const mems = fs.existsSync(memRoot) ? fs.readdirSync(memRoot) : [];
  const out = {};
  for (const name of fs.readdirSync(dir).sort()) {
    if (name === 'HOME' || !fs.statSync(path.join(dir, name)).isDirectory()) continue;
    const args = ['--root', path.join(dir, name), '--json'];
    const m = mems.find((x) => x.endsWith(`-${name.replace(/_/g, '-')}`));
    if (m) args.push('--claude-memory-dir', path.join(memRoot, m, 'memory'));
    const r = run(args, { env: { HOME: home } });
    assert.equal(r.stderr, '', `${name}: stderr`);
    out[name] = { code: r.code, findings: JSON.parse(r.stdout).findings };
  }
  return out;
}
const sev = (f) => f.severity === 'warn' || f.severity === 'error';

test('reviewer-4 corpus: 20 clean projects give 0 errors and warnings on at most 1 project', () => {
  const res = scoreCorpus(extract('rev4-clean.tgz'));
  assert.equal(Object.keys(res).length, 20);
  let withWarn = 0;
  for (const [name, r] of Object.entries(res)) {
    assert.deepEqual(r.findings.filter((f) => f.severity === 'error').map((f) => f.message), [], name);
    assert.equal(r.code, 0, name);
    if (r.findings.some(sev)) withWarn += 1;
  }
  assert.ok(withWarn <= 1, `${withWarn} projects with warnings`);
});

test('reviewer-4 planted set: recall is at least 90% at warn+error', () => {
  const expect = JSON.parse(fs.readFileSync(path.join(FIX, 'rev4-planted-expect.json'), 'utf8'));
  const res = scoreCorpus(extract('rev4-planted.tgz'));
  assert.equal(expect.length, 20);
  const matches = (e, f) => e.ids.includes(f.id) && (!e.file || f.file === e.file || (f.related || []).some((r) => r.file === e.file));
  const missed = expect.filter((e) => !res[e.project].findings.some((f) => sev(f) && matches(e, f)));
  assert.ok((expect.length - missed.length) / expect.length >= 0.9, `missed: ${missed.map((e) => e.id).join(', ')}`);
});
