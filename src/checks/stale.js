import path from 'node:path';
import { finding } from '../context.js';
import { posix } from '../util.js';

const isoDate = (ts) => new Date(ts * 1000).toISOString().slice(0, 10);

/** stale-age: old file, but the files it points at have kept changing (info). */
export function checkStaleAge(ctx) {
  const out = [];
  const now = ctx.now ?? Date.now() / 1000;
  const git = ctx.git;
  if (!git.available) return out;
  for (const src of ctx.sources) {
    if (!src.referenced || !src.referenced.length) continue;
    const commit = git.lastCommit(src.abs);
    const dirty = git.dirty().has(git.rel(src.abs));
    let ts;
    let how;
    if (commit && !dirty) {
      ts = commit.ts;
      how = 'git';
    } else {
      ts = Math.floor(src.mtimeMs / 1000);
      how = 'file mtime';
    }
    const days = (now - ts) / 86400;
    if (days < ctx.config.staleDays) continue;
    const refs = [...new Set(src.referenced)]
      .map((r) => posix(path.relative(git.top, path.join(ctx.root, r))))
      .filter((r) => !r.startsWith('..'));
    const n = git.commitsTouching(refs, ts);
    if (n >= ctx.config.staleCommits) {
      out.push(finding('stale-age', 'info', src, 1,
        `last changed ${isoDate(ts)} (${how}); ${n} commits have touched the ${refs.length} paths it references since`,
        'Re-read it against the code and update anything that has drifted.'));
    }
  }
  return out;
}
