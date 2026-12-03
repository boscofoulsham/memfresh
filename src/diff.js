import fs from 'node:fs';
import { looksAgentAuthored } from './git.js';
import { UserError } from './limits.js';
import { listSnapshots, readSnapshot, snapshotKey } from './snapshot.js';
import { unifiedDiff } from './unidiff.js';

export const SCHEMA_VERSION = 1;

/** Turn `2026-11-01`, `2 weeks ago` etc. into epoch ms. */
export function parseSince(s, now = Date.now()) {
  if (/^\d{4}-\d{2}-\d{2}([T ][\d:.]+Z?)?$/.test(s)) {
    const t = Date.parse(s.includes('T') || s.includes(' ') ? s : `${s}T00:00:00Z`);
    if (!Number.isNaN(t)) return t;
  }
  const m = /^(\d+)\s+(hour|day|week|month|year)s?\s+ago$/i.exec(s);
  if (m) {
    const unit = { hour: 3600e3, day: 86400e3, week: 7 * 86400e3, month: 30 * 86400e3, year: 365 * 86400e3 }[m[2].toLowerCase()];
    return now - Number(m[1]) * unit;
  }
  return null;
}

/**
 * Compute what changed in memory files.
 * @param {any} d discovery result
 * @param {{ since?: string, now?: number }} o
 */
export function computeDiff(d, { since, now = Date.now() }) {
  const snaps = listSnapshots(d.root);
  let mode;
  let baseline = null;
  // A bare YYYY-MM-DD is always a date; snapshot names match exactly or by a prefix that includes the time.
  const isSnap = (n) => n === since || (since.length >= 11 && n.startsWith(since));
  if (since && (since === 'latest' || snaps.some(isSnap))) {
    const name = since === 'latest' ? snaps[snaps.length - 1] : snaps.filter(isSnap).pop();
    if (!name) throw new UserError('no snapshots found; run `memfresh snapshot` first');
    baseline = readSnapshot(d.root, name);
    mode = { kind: 'snapshot', since: name };
  } else {
    const sinceStr = since || '30 days ago';
    const ms = parseSince(sinceStr, now);
    if (ms === null) throw new UserError(`cannot understand --since "${since}": use a date like 2026-11-01, "2 weeks ago", a snapshot name, or "latest"`);
    mode = { kind: 'date', since: sinceStr, iso: new Date(ms).toISOString() };
    const candidates = snaps.map((n) => readSnapshot(d.root, n)).filter((s) => !since || Date.parse(s.manifest.createdAt) <= ms);
    baseline = candidates.length ? candidates[candidates.length - 1] : null;
  }
  const notes = [];
  const files = [];
  const seen = new Set();
  for (const src of d.sources) {
    const key = snapshotKey(src);
    seen.add(key);
    const entry = { path: src.display, scope: src.scope, source: null, commits: [], diff: null, status: 'unchanged', added: 0, removed: 0, agentAdded: 0 };
    const tracked = d.git.isTracked(src.abs);
    if (mode.kind === 'date' && tracked) {
      entry.source = 'git';
      for (const c of d.git.fileLog(src.abs, mode.iso)) {
        const agent = looksAgentAuthored(c);
        const stat = countPatch(c.patch);
        entry.commits.push({ hash: c.hash, date: c.date, author: c.author, agent, message: c.message.split('\n')[0], patch: c.patch, added: stat.added, removed: stat.removed });
        entry.added += stat.added;
        entry.removed += stat.removed;
        if (agent) entry.agentAdded += stat.added;
      }
      const wd = d.git.workingDiff(src.abs);
      if (wd) {
        const stat = countPatch(wd);
        entry.commits.push({ hash: null, date: null, author: null, agent: false, message: 'uncommitted changes', patch: wd, added: stat.added, removed: stat.removed });
        entry.added += stat.added;
        entry.removed += stat.removed;
      }
      if (entry.commits.length) entry.status = 'changed';
    } else {
      entry.source = 'snapshot';
      const rec = baseline && baseline.manifest.files.find((f) => f.key === key);
      if (!baseline) {
        entry.status = 'no-baseline';
        notes.push(`${src.display}: not tracked by git and no snapshot to compare with; run \`memfresh snapshot\` now so the next diff has a baseline`);
      } else if (!rec) {
        entry.status = 'added';
        const u = unifiedDiff('', src.text, '/dev/null', `b/${src.display}`);
        entry.diff = u.text;
        entry.added = u.added;
      } else {
        const u = unifiedDiff(baseline.read(key), src.text, `a/${src.display}`, `b/${src.display}`);
        if (u.text) {
          entry.status = 'changed';
          entry.diff = u.text;
          entry.added = u.added;
          entry.removed = u.removed;
        }
      }
    }
    files.push(entry);
  }
  if (baseline) {
    const ranUser = d.sources.some((x) => x.scope === 'user');
    for (const rec of baseline.manifest.files) {
      if (seen.has(rec.key)) continue;
      // Only call a file removed if it is really gone. A snapshot entry this run simply did not look
      // at (for example user scope with --no-user) is "not checked", not "removed".
      const stillThere = rec.abs ? fs.existsSync(rec.abs) : rec.scope === 'user' && !ranUser;
      if (stillThere) {
        notes.push(`${rec.path}: in the snapshot but not checked in this run (it still exists; check your --user/--no-user/--claude-memory-dir flags)`);
        continue;
      }
      const u = unifiedDiff(baseline.read(rec.key), '', `a/${rec.path}`, '/dev/null');
      files.push({ path: rec.path, scope: rec.scope, source: 'snapshot', commits: [], diff: u.text, status: 'removed', added: 0, removed: u.removed, agentAdded: 0 });
    }
  }
  if (mode.kind === 'date' && d.git.available && d.git.shallow) notes.push('this is a shallow clone: git history before the clone point is not available');
  if (mode.kind === 'date' && baseline) notes.push(`untracked files compared with snapshot ${baseline.name}`);
  return { mode, files, notes };
}

function countPatch(patch) {
  let added = 0;
  let removed = 0;
  for (const l of patch.split('\n')) {
    if (l.startsWith('+') && !l.startsWith('+++')) added++;
    else if (l.startsWith('-') && !l.startsWith('---')) removed++;
  }
  return { added, removed };
}

export function diffToJson(version, root, result) {
  return { schemaVersion: SCHEMA_VERSION, tool: 'memfresh', version, root, mode: result.mode, files: result.files, notes: result.notes };
}

export function renderDiff(result) {
  const out = [];
  const m = result.mode;
  out.push(`memfresh diff: since ${m.kind === 'snapshot' ? `snapshot ${m.since}` : `${m.since} (${m.iso.slice(0, 10)})`}`);
  const changed = result.files.filter((f) => f.status !== 'unchanged' && f.status !== 'no-baseline');
  if (!changed.length) out.push('', 'No memory changes found.');
  for (const f of changed) {
    out.push('', `=== ${f.path}${f.scope === 'user' ? '  [user scope]' : ''}  (${f.status}, +${f.added} -${f.removed}${f.agentAdded ? `, ${f.agentAdded} added by agent-looking commits` : ''})`);
    for (const c of f.commits) {
      out.push(c.hash ? `--- commit ${c.hash}  ${c.date}  ${c.author}${c.agent ? '  [agent-authored, heuristic]' : ''}` : '--- uncommitted changes', c.hash ? `    ${c.message}` : '', c.patch.trimEnd());
    }
    if (f.diff) out.push(f.diff.trimEnd());
  }
  const tracked = changed.reduce((n, f) => n + f.commits.filter((c) => c.agent).length, 0);
  out.push('', `${changed.length} file(s) changed${tracked ? `, ${tracked} commit(s) look agent-authored (author/trailer heuristic)` : ''}`);
  for (const n of result.notes) out.push(`note: ${n}`);
  return out.filter((l, i, a) => !(l === '' && a[i - 1] === '' )).join('\n');
}

