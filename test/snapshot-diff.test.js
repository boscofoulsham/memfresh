import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { computeDiff, parseSince, renderDiff } from '../src/diff.js';
import { discover } from '../src/discover.js';
import { looksAgentAuthored, parseFileLog } from '../src/git.js';
import { WORKFLOW, initCi } from '../src/init.js';
import { planSnapshot, snapshotKey, timestampName, writeSnapshot } from '../src/snapshot.js';
import { unifiedDiff } from '../src/unidiff.js';
import { commit, gitInit, project, tmp, write } from './helpers.js';

const disc = (dir, extra = {}) => discover({ root: dir, user: false, home: tmp('memfresh-home-'), env: {}, ...extra });

test('unifiedDiff: hunks, context, counts, identical input', () => {
  const a = Array.from({ length: 20 }, (_, i) => `l${i + 1}`).join('\n');
  const b = a.replace('l10', 'ten').replace('l1\n', 'l1\nextra\n');
  const u = unifiedDiff(a, b, 'a/f', 'b/f');
  assert.equal(u.added, 2);
  assert.equal(u.removed, 1);
  assert.match(u.text, /^--- a\/f\n\+\+\+ b\/f\n@@ /);
  assert.ok(u.text.includes('-l10\n+ten'));
  assert.equal(unifiedDiff('x\n', 'x\n', 'a', 'b').text, '');
  assert.equal(unifiedDiff('', 'new\n', '/dev/null', 'b').added, 1);
  assert.equal(unifiedDiff('gone\n', '', 'a', '/dev/null').removed, 1);
});

test('snapshotKey, timestampName', () => {
  assert.equal(timestampName(new Date('2026-12-03T10:11:12.345Z')), '2026-12-03T10-11-12Z');
  assert.equal(snapshotKey({ scope: 'project', display: 'a/CLAUDE.md' }), 'project/a/CLAUDE.md');
  assert.equal(snapshotKey({ scope: 'user', display: '~/.claude/CLAUDE.md' }), 'user/home/.claude/CLAUDE.md');
  assert.equal(snapshotKey({ scope: 'user', display: 'claude-memory:MEMORY.md' }), 'user/claude-memory/MEMORY.md');
});

test('snapshot writes files, manifest and a self-ignoring .memfresh; never overwrites', () => {
  const mem = project({ 'MEMORY.md': '- a' });
  const dir = project({ 'CLAUDE.md': 'hello\n', 'sub/AGENTS.md': 'x\n' });
  const d = disc(dir, { claudeMemoryDir: mem });
  const now = new Date('2026-12-03T10:00:00Z');
  const plan = planSnapshot(d, now);
  assert.equal(fs.existsSync(plan.dir), false, 'planning has no side effects');
  const m = writeSnapshot(d, plan, now);
  assert.equal(m.files.length, 3);
  assert.equal(fs.readFileSync(path.join(plan.dir, 'files/project/CLAUDE.md'), 'utf8'), 'hello\n');
  assert.equal(fs.readFileSync(path.join(dir, '.memfresh/.gitignore'), 'utf8'), '*\n');
  const manifest = JSON.parse(fs.readFileSync(path.join(plan.dir, 'manifest.json'), 'utf8'));
  assert.match(manifest.files[0].sha256, /^[0-9a-f]{64}$/);
  const plan2 = planSnapshot(d, now);
  assert.notEqual(plan2.dir, plan.dir);
  assert.match(plan2.name, /-2$/);
  assert.equal(disc(dir).sources.length, 2, 'snapshots are not rediscovered as memory files');
});

test('parseSince', () => {
  const now = Date.parse('2026-12-03T00:00:00Z');
  assert.equal(parseSince('2026-11-01', now), Date.parse('2026-11-01T00:00:00Z'));
  assert.equal(parseSince('2 weeks ago', now), now - 14 * 86400e3);
  assert.equal(parseSince('1 day ago', now), now - 86400e3);
  assert.equal(parseSince('yesterday-ish', now), null);
});

test('diff against a snapshot: changed, added, removed, unchanged', () => {
  const dir = project({ 'CLAUDE.md': 'one\ntwo\n', 'AGENTS.md': 'same\n', 'GEMINI.md': 'bye\n' });
  const d0 = disc(dir);
  writeSnapshot(d0, planSnapshot(d0, new Date('2026-12-01T00:00:00Z')), new Date('2026-12-01T00:00:00Z'));
  write(dir, { 'CLAUDE.md': 'one\nthree\n', '.cursorrules': 'fresh\n' });
  fs.rmSync(path.join(dir, 'GEMINI.md'));
  const r = computeDiff(disc(dir), { since: 'latest' });
  const by = Object.fromEntries(r.files.map((f) => [f.path, f]));
  assert.equal(by['CLAUDE.md'].status, 'changed');
  assert.equal(by['CLAUDE.md'].added, 1);
  assert.equal(by['CLAUDE.md'].removed, 1);
  assert.equal(by['AGENTS.md'].status, 'unchanged');
  assert.equal(by['.cursorrules'].status, 'added');
  assert.equal(by['GEMINI.md'].status, 'removed');
  const text = renderDiff(r);
  assert.match(text, /=== CLAUDE\.md {2}\(changed, \+1 -1\)/);
  assert.match(text, /-two\n\+three/);
  assert.equal(computeDiff(disc(dir), { since: '2026-12-01' }).mode.kind, 'date', 'a bare date is a date even if a snapshot starts with it');
});

test('diff snapshot prefix match and errors', () => {
  const dir = project({ 'CLAUDE.md': 'a\n' });
  assert.throws(() => computeDiff(disc(dir), { since: 'latest' }), /no snapshots found/);
  assert.throws(() => computeDiff(disc(dir), { since: 'whenever' }), /cannot understand --since/);
  const d = disc(dir);
  writeSnapshot(d, planSnapshot(d, new Date('2026-12-01T00:00:00Z')), new Date('2026-12-01T00:00:00Z'));
  assert.equal(computeDiff(disc(dir), { since: '2026-12-01T00' }).mode.since, '2026-12-01T00-00-00Z');
});

test('diff with git: commits since a date, agent-authored flagged, uncommitted shown, untracked uses snapshot', () => {
  const dir = project({ 'CLAUDE.md': '- a\n' });
  gitInit(dir);
  commit(dir, 'init', '2026-01-01T00:00:00Z');
  write(dir, { 'CLAUDE.md': '- a\n- from a person\n' });
  commit(dir, 'human edit', '2026-06-01T00:00:00Z');
  write(dir, { 'CLAUDE.md': '- a\n- from a person\n- from an agent\n' });
  commit(dir, 'update memory\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>', '2026-06-02T00:00:00Z');
  write(dir, { 'CLAUDE.md': '- a\n- from a person\n- from an agent\n- uncommitted\n' });
  const r = computeDiff(disc(dir), { since: '2026-05-01' });
  const f = r.files[0];
  assert.equal(f.source, 'git');
  assert.deepEqual(f.commits.map((c) => [c.message, c.agent]), [['human edit', false], ['update memory', true], ['uncommitted changes', false]]);
  assert.equal(f.added, 3);
  assert.equal(f.agentAdded, 1);
  assert.match(renderDiff(r), /\[agent-authored, heuristic\]/);
  assert.match(renderDiff(r), /\+- from an agent/);
  const none = computeDiff(disc(dir), { since: '2026-06-02' });
  assert.equal(none.files[0].commits.length >= 1, true);
  const mem = project({ 'MEMORY.md': '- x\n' });
  const r2 = computeDiff(disc(dir, { claudeMemoryDir: mem }), { since: '2026-05-01' });
  assert.equal(r2.files.find((x) => x.path === 'claude-memory:MEMORY.md').status, 'no-baseline');
  assert.match(r2.notes.join(' '), /memfresh snapshot/);
});

test('parseFileLog and looksAgentAuthored', () => {
  const out = '@@COMMIT\tabc1234\t2026-01-01T00:00:00Z\tBo\tbo@x.invalid\tsubject\n\nbody\x1e\n\ndiff --git a/x b/x\n+line\n';
  const [c] = parseFileLog(out);
  assert.equal(c.hash, 'abc1234');
  assert.match(c.patch, /^diff --git/);
  assert.equal(looksAgentAuthored(c), false);
  assert.equal(looksAgentAuthored({ author: 'Claude', email: '', message: '' }), true);
  assert.equal(looksAgentAuthored({ author: 'x', email: 'noreply@anthropic.com', message: '' }), true);
  assert.equal(looksAgentAuthored({ author: 'x', email: '', message: 'Generated with [Claude Code](x)' }), true);
  assert.equal(looksAgentAuthored({ author: 'Cursor Agent', email: '', message: '' }), true);
  assert.equal(looksAgentAuthored({ author: 'Alice', email: 'alice@x.invalid', message: 'fix typo' }), false);
});

test('init --ci: refuses to overwrite without --force, dry-run writes nothing', () => {
  const dir = project({});
  const dry = initCi(dir, { dryRun: true });
  assert.equal(dry.wrote, false);
  assert.equal(fs.existsSync(dry.target), false);
  const r = initCi(dir);
  assert.equal(r.wrote, true);
  assert.equal(fs.readFileSync(r.target, 'utf8'), WORKFLOW);
  fs.writeFileSync(r.target, 'mine\n');
  assert.throws(() => initCi(dir), /already exists; not overwriting/);
  assert.equal(fs.readFileSync(r.target, 'utf8'), 'mine\n');
  initCi(dir, { force: true });
  assert.equal(fs.readFileSync(r.target, 'utf8'), WORKFLOW);
  assert.match(WORKFLOW, /actions\/checkout@v4/);
  assert.match(WORKFLOW, /fetch-depth: 0/);
});
