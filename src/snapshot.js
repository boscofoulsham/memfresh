import { UserError } from './limits.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { posix } from './util.js';

export const SNAP_DIR = path.join('.memfresh', 'snapshots');

/** Storage key for a source inside a snapshot (stable across runs). */
export function snapshotKey(src) {
  if (src.scope === 'project') return `project/${src.display}`;
  const d = src.display.replace(/^claude-memory:/, 'claude-memory/').replace(/^~\//, 'home/').replace(/^\//, 'abs/');
  return `user/${d}`;
}

export function timestampName(now = new Date()) {
  return now.toISOString().replace(/\.\d+Z$/, 'Z').replace(/:/g, '-');
}

/** What a snapshot would write (no side effects). */
export function planSnapshot(d, now = new Date()) {
  const base = timestampName(now);
  const snapRoot = path.join(d.root, SNAP_DIR);
  let name = base;
  for (let i = 2; fs.existsSync(path.join(snapRoot, name)); i++) name = `${base}-${i}`;
  return {
    name,
    dir: path.join(snapRoot, name),
    files: d.sources.map((s) => ({ key: snapshotKey(s), src: s })),
  };
}

/** Write a snapshot. Never overwrites: each snapshot gets a fresh directory. */
export function writeSnapshot(d, plan, now = new Date()) {
  fs.mkdirSync(path.join(plan.dir, 'files'), { recursive: true });
  const gi = path.join(d.root, '.memfresh', '.gitignore');
  if (!fs.existsSync(gi)) fs.writeFileSync(gi, '*\n');
  const manifest = {
    version: 1,
    createdAt: now.toISOString(),
    root: d.root,
    files: [],
  };
  for (const { key, src } of plan.files) {
    const dest = path.join(plan.dir, 'files', key);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src.abs, dest);
    manifest.files.push({
      key,
      path: src.display,
      abs: src.abs,
      scope: src.scope,
      kind: src.kind,
      bytes: src.bytes,
      sha256: crypto.createHash('sha256').update(fs.readFileSync(src.abs)).digest('hex'),
      mtime: new Date(src.mtimeMs).toISOString(),
    });
  }
  fs.writeFileSync(path.join(plan.dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

export function listSnapshots(root) {
  const dir = path.join(root, SNAP_DIR);
  try {
    return fs.readdirSync(dir).filter((n) => fs.existsSync(path.join(dir, n, 'manifest.json'))).sort();
  } catch {
    return [];
  }
}

export function readSnapshot(root, name) {
  const dir = path.join(root, SNAP_DIR, name);
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    if (!manifest || !Array.isArray(manifest.files)) throw new Error('no files list');
  } catch (e) {
    throw new UserError(`snapshot ${name} has an unreadable manifest.json (${e.message}); delete ${path.join(SNAP_DIR, name)} or pick another snapshot with --since`);
  }
  return { name, dir, manifest, read: (key) => fs.readFileSync(path.join(dir, 'files', key), 'utf8') };
}

export const relDisplay = (root, p) => posix(path.relative(root, p));
