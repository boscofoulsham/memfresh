import { finding } from '../context.js';
import { globToRegExp } from '../glob.js';
import { ignoreDirectives } from '../text.js';
import { checkBudget } from './budget.js';
import { checkContradictions } from './contradiction.js';
import { checkDuplicates } from './duplicate.js';
import { checkAgentsNotLoaded, checkImports } from './imports.js';
import { checkPaths } from './paths.js';
import { checkScripts } from './scripts.js';
import { checkSecrets } from './secrets.js';
import { checkStaleAge } from './stale.js';

export const CHECK_IDS = [
  'missing-path', 'missing-script', 'stale-reference', 'stale-age', 'contradiction',
  'duplicate', 'budget', 'secret-like', 'broken-import', 'agents-not-loaded', 'internal-error',
];
const SEV_ORDER = { error: 0, warn: 1, info: 2 };

/**
 * Config ignore rule: `id`, or `id:path` where path is a substring of the file path or, when it
 * contains * ? [ or {, a glob (a pattern without a slash matches at any depth). `*` as the id
 * matches every check.
 */
function ignoredByConfig(rule, f) {
  const [id, ...rest] = rule.split(':');
  if (id !== '*' && id !== f.id) return false;
  if (!rest.length) return true;
  const target = rest.join(':');
  const test = (file) => (/[*?[{]/.test(target) ? globToRegExp(target).test(file || '') : (file || '').includes(target));
  // a two-location finding (a contradiction, a duplicate) is silenced by a rule for either file
  return test(f.file) || (f.related || []).some((r) => test(r.file));
}

const CHECKS = [
  (ctx) => checkPaths(ctx), // must run first: it records referenced paths for stale-age
  (ctx) => checkScripts(ctx),
  (ctx) => checkStaleAge(ctx),
  (ctx) => checkContradictions(ctx),
  (ctx) => checkDuplicates(ctx),
  (ctx) => checkBudget(ctx),
  (ctx) => checkSecrets(ctx),
  (ctx, o) => checkImports(ctx, o.maxImportDepth),
  (ctx) => checkAgentsNotLoaded(ctx),
];

/**
 * Safety net. If a check throws, find the file(s) that make it throw (by running it on each file
 * alone), report each as an `internal-error` info finding, and run the check again without them,
 * so one odd file never costs the user the whole report. `onInternalError(error, source, index)`
 * lets the CLI show the stack under --debug.
 */
function runGuarded(fn, ctx, opts) {
  try {
    return fn(ctx, opts);
  } catch (error) {
    const all = ctx.sources;
    const culprits = [];
    for (const s of all) {
      ctx.sources = [s];
      try {
        fn(ctx, opts);
      } catch (e) {
        culprits.push({ s, e });
      }
    }
    ctx.sources = all.filter((s) => !culprits.some((c) => c.s === s));
    let out = [];
    try {
      out = fn(ctx, opts);
    } catch {
      out = [];
      if (!culprits.length) culprits.push({ s: all[0], e: error });
    }
    ctx.sources = all;
    if (!culprits.length) culprits.push({ s: all[0] || null, e: error });
    for (const { s, e } of culprits) {
      if (opts.onInternalError) opts.onInternalError(e, s);
      out.push(finding('internal-error', 'info', s, 1,
        `memfresh hit an internal error while checking this file (${e && e.message ? e.message : e}); some checks were skipped for it`,
        'Run with --debug for the stack trace and please report it with the file (or a cut-down copy) at https://github.com/boscofoulsham/memfresh/issues.'));
    }
    return out;
  }
}

/** Run every check and return sorted, de-ignored findings. */
export function runChecks(ctx, { maxImportDepth = 4, onInternalError, onNote } = {}) {
  const opts = { maxImportDepth, onInternalError };
  let findings = CHECKS.flatMap((fn) => runGuarded(fn, ctx, opts));
  const directives = new Map(ctx.sources.map((s) => {
    try {
      return [s.display, ignoreDirectives(s.lines, s.fence)];
    } catch {
      return [s.display, new Map()];
    }
  }));
  if (onNote) {
    for (const s of ctx.sources) {
      const d = directives.get(s.display);
      const unknown = d && d.mentioned ? [...d.mentioned].filter((id) => !CHECK_IDS.includes(id)) : [];
      if (unknown.length) onNote(`${s.display}: memfresh-ignore names unknown check id${unknown.length > 1 ? 's' : ''} ${unknown.map((u) => `"${u}"`).join(', ')} (check ids: ${CHECK_IDS.join(', ')}); the directive does nothing for ${unknown.length > 1 ? 'them' : 'it'}`);
    }
  }
  // A directive on either side of a two-location finding (a contradiction, a duplicate) silences it.
  const silenced = (file, line, id) => {
    const d = directives.get(file);
    if (!d) return false;
    if (d.fileIds !== undefined && (d.fileIds === null || d.fileIds.has(id))) return true;
    if (line && d.has(line)) {
      const ids = d.get(line);
      if (ids === null || ids.has(id)) return true;
    }
    return false;
  };
  findings = findings.filter((f) => {
    if (silenced(f.file, f.line, f.id) || (f.related || []).some((r) => silenced(r.file, r.line, f.id))) return false;
    return !ctx.config.ignore.some((rule) => ignoredByConfig(String(rule), f));
  });
  const key = (f) => [f.file === null ? 1 : 0, f.file, String(f.line ?? 0).padStart(8, '0'), SEV_ORDER[f.severity], f.id, f.message].join('\u0000');
  findings.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  return findings;
}

export function summarise(findings) {
  const s = { errors: 0, warnings: 0, info: 0, total: findings.length };
  for (const f of findings) {
    if (f.severity === 'error') s.errors++;
    else if (f.severity === 'warn') s.warnings++;
    else s.info++;
  }
  return s;
}
