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
  'duplicate', 'budget', 'secret-like', 'broken-import', 'agents-not-loaded',
];
const SEV_ORDER = { error: 0, warn: 1, info: 2 };

/** Run every check and return sorted, de-ignored findings. */
export function runChecks(ctx, { maxImportDepth = 4 } = {}) {
  let findings = [
    ...checkPaths(ctx), // must run first: it records referenced paths for stale-age
    ...checkScripts(ctx),
    ...checkStaleAge(ctx),
    ...checkContradictions(ctx),
    ...checkDuplicates(ctx),
    ...checkBudget(ctx),
    ...checkSecrets(ctx),
    ...checkImports(ctx, maxImportDepth),
    ...checkAgentsNotLoaded(ctx),
  ];
  const directives = new Map(ctx.sources.map((s) => [s.display, ignoreDirectives(s.lines)]));
  findings = findings.filter((f) => {
    const d = directives.get(f.file);
    if (d && d.has(f.line)) {
      const ids = d.get(f.line);
      if (ids === null || ids.has(f.id)) return false;
    }
    return !ctx.config.ignore.some((rule) => {
      const [id, ...rest] = String(rule).split(':');
      return id === f.id && (!rest.length || (f.file || '').includes(rest.join(':')));
    });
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
