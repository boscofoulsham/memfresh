import path from 'node:path';
import { COMMON_DIRS, scanPaths } from '../refs.js';
import { finding } from '../context.js';
import { splitPatterns } from '../glob.js';
import { IGNORED_DIRS, KNOWN_EXT, extOf, exists, globMatchesAny, isDir, posix } from '../util.js';
import { blankSpans, codeSpans } from '../text.js';

const GENERATED = /^(\.env(\..*)?|.*\.log|.*\.tmp)$/;

/** Directory holding the .claude / .cursor folder a rule lives in ('' for the repo root). */
export function ruleBase(src) {
  const m = /^(.*?)\/?\.(?:claude|cursor)\/rules\//.exec(src.display);
  return m ? m[1] : '';
}

/** Does this source's relative references make sense to verify against the repo? */
export function checkable(src) {
  if (src.scope === 'project') return true;
  return src.kind === 'claude-memory-index' || src.kind === 'claude-memory-topic';
}

/**
 * Directories named by the nearest preceding heading, or by an earlier backticked directory on
 * the same line. Monorepo instruction files often say "## packages/db" and then use paths
 * relative to that package.
 */
function contextBases(ctx, src, line) {
  if (!line) return [];
  const root = ctx.baseRoot(src);
  const found = [];
  const addFrom = (text) => {
    for (const tok of text.match(/[\w@.][\w@./-]*/g) || []) {
      const t = tok.replace(/\/+$/, '');
      if (t.includes('/') || COMMON_DIRS.has(t) || isDir(path.join(root, t))) {
        const abs = path.join(root, t);
        if (isDir(abs) && !found.includes(abs)) found.push(abs);
      }
    }
  };
  for (const s2 of codeSpans(src.lines[line - 1]).slice(0, 4)) addFrom(s2.text);
  for (let i = line - 1; i >= 0; i--) {
    if (src.fence[i]) continue;
    if (/^#{1,6}\s/.test(src.lines[i])) {
      addFrom(blankSpans(src.lines[i]) + ' ' + codeSpans(src.lines[i]).map((x) => x.text).join(' '));
      break;
    }
  }
  return found;
}

function resolve(ctx, src, rel, line) {
  const bases = [ctx.baseRoot(src)];
  bases.push(path.dirname(src.abs));
  bases.push(...contextBases(ctx, src, line));
  for (const b of bases) {
    const p = path.join(b, rel);
    if (exists(p)) return p;
  }
  return null;
}

function anchored(ctx, src, c, line) {
  const segs = c.path.split('/');
  if (c.explicitRel) return true;
  if (segs.length === 1 && !c.isDir) return true;
  const first = segs[0];
  if (first.startsWith('.') || COMMON_DIRS.has(first)) return true;
  return Boolean(resolve(ctx, src, first, line));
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
        if (!globMatchesAny(cand.path, ctx.files) && anchored(ctx, src, cand, line) && ctx.files.length) {
          // A bare basename pattern (`*.test.ts`) is a naming convention, not a location: info only.
          pending.push({ src, line, cand, glob: true, soft: !cand.path.includes('/') });
        }
        continue;
      }
      const hit = resolve(ctx, src, cand.path, line);
      if (hit) {
        src.referenced.push(posix(path.relative(ctx.root, hit)));
        continue;
      }
      if (!anchored(ctx, src, cand, line)) continue;
      // `.test.ts`, `_test.go`, `-spec.rb`, `.module.css`: file-suffix naming conventions, not files.
      if (/^[._-][\w-]*(?:\.[\w-]+)*$/.test(cand.path) && KNOWN_EXT.has(extOf(cand.path))) continue;
      if (!cand.path.includes('/') && ctx.basenames.has(cand.path.split('/').pop())) continue;
      // A bare directory name (`tests/`) that exists nested somewhere is a generic reference.
      if (cand.isDir && !cand.path.includes('/') && ctx.files.some((f) => f.includes(`/${cand.path}/`))) continue;
      pending.push({ src, line, cand, glob: false });
    }
    // Cursor/Claude rule globs that match nothing. A nested rule's patterns are relative to the
    // directory that holds its .claude/.cursor folder (Claude Code docs, "path-specific rules").
    // Root-relative matching is accepted too, so this never claims a miss the tool would not.
    const key = src.frontmatter.globs ? 'globs' : 'paths';
    const globs = splitPatterns([].concat(src.frontmatter[key] || []).filter((g) => typeof g === 'string' && g))
      .filter((g) => !g.startsWith('!'));
    const baseDir = ruleBase(src);
    const scoped = baseDir ? ctx.files.filter((f) => f.startsWith(`${baseDir}/`)).map((f) => f.slice(baseDir.length + 1)) : ctx.files;
    const missing = globs.filter((g) => ctx.files.length && !globMatchesAny(g, scoped) && !globMatchesAny(g, ctx.files));
    for (const g of missing) {
      out.push(finding('missing-path', 'warn', src, src.frontmatterKeyLines[key] || 1,
        missing.length === globs.length
          ? `${key} pattern \`${g}\` matches no files${baseDir ? ` under ${baseDir}/` : ' in the repo'}, so this rule never applies`
          : `${key} pattern \`${g}\` matches no files${baseDir ? ` under ${baseDir}/` : ' in the repo'} (the other patterns do match)`,
        'Fix the pattern or delete it.'));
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
      out.push(finding('missing-path', p.soft ? 'info' : 'warn', src, line, `glob \`${cand.path}\` matches no files in the repo`, 'Update the pattern or remove the reference.'));
      continue;
    }
    const rel = ctx.git.rel(path.join(ctx.baseRoot(src), cand.path));
    if (rel && ignored.has(rel)) continue;
    const st = staleInfo(ctx, src, cand);
    if (st) {
      const when = `in ${st.hash} (${st.date})`;
      out.push(finding('stale-reference', 'error', src, line,
        st.kind === 'renamed' ? `\`${shown}\` was renamed to \`${st.target}\` ${when}` : `\`${shown}\` was deleted ${when}`,
        st.kind === 'renamed' ? `Replace the reference with \`${st.target}\`.` : 'Remove the reference or point it at the replacement.'));
      continue;
    }
    // Exists below some other directory (typically a monorepo package): probably package-relative.
    if (cand.path.includes('/') || path.extname(cand.path)) {
      const tail = `/${cand.path.replace(/\/$/, '')}`;
      const hits = new Set();
      for (const f of ctx.files) {
        const i = cand.isDir || !path.extname(cand.path) ? f.indexOf(`${tail}/`) : f.endsWith(tail) ? f.length - tail.length : -1;
        if (i > 0) hits.add(cand.isDir || !path.extname(cand.path) ? f.slice(0, i + tail.length) : f);
      }
      if (hits.size === 1) {
        out.push(finding('missing-path', 'info', src, line, `\`${shown}\` does not exist at the repo root, but \`${[...hits][0]}\` does; if this is relative to that package, ignore this`,
          `Write the full path (\`${[...hits][0]}\`) so it works from any directory.`));
        continue;
      }
      if (hits.size > 1) {
        out.push(finding('missing-path', 'info', src, line, `\`${shown}\` does not exist at the repo root, but it exists in ${hits.size} other places (for example \`${[...hits].sort()[0]}\`); if this describes every package, ignore this`,
          'Name the package directory if you mean one of them.'));
        continue;
      }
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
