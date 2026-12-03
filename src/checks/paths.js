import path from 'node:path';
import { COMMON_DIRS, scanPaths } from '../refs.js';
import { finding } from '../context.js';
import { IGNORED_DIRS, exists, globMatchesAny, posix } from '../util.js';

const GENERATED = /^(\.env(\..*)?|.*\.log|.*\.tmp)$/;

/** Does this source's relative references make sense to verify against the repo? */
export function checkable(src) {
  if (src.scope === 'project') return true;
  return src.kind === 'claude-memory-index' || src.kind === 'claude-memory-topic';
}

function resolve(ctx, src, rel) {
  const bases = [ctx.baseRoot(src)];
  bases.push(path.dirname(src.abs));
  for (const b of bases) {
    const p = path.join(b, rel);
    if (exists(p)) return p;
  }
  return null;
}

function anchored(ctx, src, c) {
  const segs = c.path.split('/');
  if (c.explicitRel) return true;
  if (segs.length === 1 && !c.isDir) return true;
  const first = segs[0];
  if (first.startsWith('.') || COMMON_DIRS.has(first)) return true;
  return Boolean(resolve(ctx, src, first));
}

/** Resolve a missing path through git history. */
function staleInfo(ctx, src, cand) {
  const git = ctx.git;
  if (!git.available) return null;
  const hist = git.history();
  if (!hist.size) return null;
  const bases = [ctx.baseRoot(src)];
  if (src.scope === 'project') bases.push(path.dirname(src.abs));
  const toRoot = (gitRel) => posix(path.relative(ctx.root, path.join(git.top, gitRel)));
  for (const b of bases) {
    const key = git.rel(path.join(b, cand.path));
    if (key === null || key.startsWith('..')) continue;
    let ev = hist.get(key);
    if (ev) {
      let to = ev.to;
      for (let i = 0; i < 20 && to && !exists(path.join(git.top, to)) && hist.has(to); i++) {
        const next = hist.get(to);
        if (next.kind === 'deleted') {
          ev = { ...next, from: ev };
          to = null;
          break;
        }
        to = next.to;
      }
      const target = to && exists(path.join(git.top, to)) ? toRoot(to) : null;
      return { kind: target ? 'renamed' : 'deleted', hash: ev.hash, date: ev.date, target };
    }
    if (cand.isDir || !path.extname(cand.path)) {
      const prefix = `${key}/`;
      for (const [old, e] of hist) {
        if (!old.startsWith(prefix)) continue;
        if (e.kind === 'renamed') {
          const suffix = old.slice(key.length);
          if (e.to.endsWith(suffix)) {
            const newDir = e.to.slice(0, e.to.length - suffix.length);
            if (exists(path.join(git.top, newDir))) return { kind: 'renamed', hash: e.hash, date: e.date, target: `${toRoot(newDir)}/` };
          }
        }
        return { kind: 'deleted', hash: e.hash, date: e.date, target: null };
      }
    }
  }
  return null;
}

/**
 * missing-path + stale-reference. Also records referenced, existing paths on `src.referenced`
 * (used by stale-age).
 */
export function checkPaths(ctx) {
  const out = [];
  const pending = [];
  for (const src of ctx.sources) {
    src.referenced = [];
    if (!checkable(src)) continue;
    for (const { cand, line } of scanPaths(src)) {
      const first = cand.path.split('/')[0];
      if (IGNORED_DIRS.has(first) || GENERATED.test(cand.path.split('/').pop())) continue;
      if (cand.isGlob) {
        if (!globMatchesAny(cand.path, ctx.files) && anchored(ctx, src, cand) && ctx.files.length) {
          pending.push({ src, line, cand, glob: true });
        }
        continue;
      }
      const hit = resolve(ctx, src, cand.path);
      if (hit) {
        src.referenced.push(posix(path.relative(ctx.root, hit)));
        continue;
      }
      if (!anchored(ctx, src, cand)) continue;
      if (!cand.path.includes('/') && ctx.basenames.has(cand.path.split('/').pop())) continue;
      pending.push({ src, line, cand, glob: false });
    }
    // Cursor/Claude rule globs that match nothing
    const globs = [].concat(src.frontmatter.globs || [], src.frontmatter.paths || []).filter((g) => typeof g === 'string' && g);
    const key = src.frontmatter.globs ? 'globs' : 'paths';
    for (const g of globs.flatMap((x) => x.split(',').map((y) => y.trim()).filter(Boolean))) {
      if (ctx.files.length && !globMatchesAny(g, ctx.files)) {
        out.push(finding('missing-path', 'warn', src, src.frontmatterKeyLines[key] || 1,
          `${key} pattern \`${g}\` matches no files in the repo, so this rule never applies`,
          'Fix the pattern or delete the rule.'));
      }
    }
  }
  // gitignored paths are legitimately absent in a fresh clone
  const ignored = ctx.git.ignored(
    pending.filter((p) => !p.glob).map((p) => ctx.git.rel(path.join(ctx.baseRoot(p.src), p.cand.path))).filter((x) => x && !x.startsWith('..')),
  );
  for (const p of pending) {
    const { src, line, cand } = p;
    const shown = `${cand.path}${cand.isDir && !cand.path.endsWith('/') ? '/' : ''}`;
    if (p.glob) {
      out.push(finding('missing-path', 'warn', src, line, `glob \`${cand.path}\` matches no files in the repo`, 'Update the pattern or remove the reference.'));
      continue;
    }
    const rel = ctx.git.rel(path.join(ctx.baseRoot(src), cand.path));
    if (rel && ignored.has(rel)) continue;
    const st = staleInfo(ctx, src, cand);
    if (st) {
      const when = `in ${st.hash} (${st.date})`;
      out.push(finding('stale-reference', 'warn', src, line,
        st.kind === 'renamed' ? `\`${shown}\` was renamed to \`${st.target}\` ${when}` : `\`${shown}\` was deleted ${when}`,
        st.kind === 'renamed' ? `Replace the reference with \`${st.target}\`.` : 'Remove the reference or point it at the replacement.'));
      continue;
    }
    let fix = 'Update the path or remove the line.';
    if (!cand.path.includes('/') || path.extname(cand.path)) {
      const alts = ctx.basenames.get(cand.path.split('/').pop()) || [];
      if (alts.length === 1) fix = `Did you mean \`${alts[0]}\`?`;
    }
    out.push(finding('missing-path', 'warn', src, line, `\`${shown}\` does not exist`, fix));
  }
  return out;
}
