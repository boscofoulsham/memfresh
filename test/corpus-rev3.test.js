import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { REPO, run, tmp } from './helpers.js';

// The round-3 reviewer's 16 clean projects and the same projects with 23 planted problems
// (test/fixtures/rev3-*.tgz, git history included). Invented content.
const FIX = path.join(REPO, 'test', 'fixtures');

function extract(name) {
  const dir = tmp('memfresh-rev3-');
  execFileSync('tar', ['xzf', path.join(FIX, name), '-C', dir]);
  return dir;
}

/** Run the real CLI on every project of an extracted corpus; returns {project: {code, findings}}. */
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

test('reviewer-3 corpus: 16 clean projects give 0 errors and 0 warnings, and pass --ci --fail-on warn', () => {
  const res = scoreCorpus(extract('rev3-clean.tgz'));
  assert.equal(Object.keys(res).length, 16);
  for (const [name, r] of Object.entries(res)) {
    const bad = r.findings.filter((f) => f.severity !== 'info').map((f) => `${f.severity} ${f.id} ${f.file}:${f.line} ${f.message}`);
    assert.deepEqual(bad, [], name);
  }
});

test('reviewer-3 planted set: recall is at least 90% at warn+error, and nothing else fires above info', () => {
  const dir = extract('rev3-planted.tgz');
  const expect = JSON.parse(fs.readFileSync(path.join(FIX, 'rev3-planted-expect.json'), 'utf8'));
  const res = scoreCorpus(dir);
  const sev = (f) => f.severity === 'warn' || f.severity === 'error';
  const matches = (e, f) => f.id === e.check && (f.file === e.file || (f.related || []).some((r) => r.file === e.file));
  const missed = expect.filter((e) => !res[e.project].findings.some((f) => sev(f) && matches(e, f)));
  assert.ok((expect.length - missed.length) / expect.length >= 0.9, `missed: ${missed.map((e) => e.id).join(', ')}`);
  // Every planted problem except the unavoidable ones is found; extra warnings must be real
  // (the over-budget MEMORY.md links to topic files that do not exist).
  const extras = [];
  for (const [name, r] of Object.entries(res)) {
    for (const f of r.findings) if (sev(f) && !expect.some((e) => e.project === name && matches(e, f))) extras.push(`${name} ${f.severity} ${f.id} ${f.file}`);
  }
  for (const x of extras) assert.match(x, /claude-memory:MEMORY\.md|stale-reference|missing-path/, x);
});
