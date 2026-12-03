import fs from 'node:fs';
import path from 'node:path';
import { resolveLimits } from './limits.js';
import { parseJustRecipes, parseMakeTargets } from './refs.js';
import { exists, isDir } from './util.js';

export const DEFAULT_CONFIG = {
  staleDays: 90,
  staleCommits: 10,
  duplicateThreshold: 0.9,
  ignore: [],
};

/** Everything a check may need, built once from a discovery result. */
export function buildContext(d, { limits = {}, config = {} } = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...config };
  const ctx = {
    ...d,
    config: cfg,
    limits: resolveLimits(limits),
    limitOverrides: limits,
    fileSet: new Set(d.files),
    basenames: new Map(),
    cache: new Map(),
  };
  for (const f of d.files) {
    const b = f.split('/').pop();
    if (!ctx.basenames.has(b)) ctx.basenames.set(b, []);
    ctx.basenames.get(b).push(f);
  }
  ctx.readJson = (abs) => {
    const key = `json:${abs}`;
    if (!ctx.cache.has(key)) {
      let v = null;
      try {
        v = JSON.parse(fs.readFileSync(abs, 'utf8'));
      } catch {}
      ctx.cache.set(key, v);
    }
    return ctx.cache.get(key);
  };
  /** Directory a source's relative references resolve from (project root for memory files). */
  ctx.baseRoot = (src) => src.root || d.root;
  return ctx;
}

/** package.json scripts reachable from `dir` (nearest up to root, plus root). Null if none exist. */
export function packageScripts(ctx, dirAbs) {
  const root = ctx.root;
  const found = [];
  let cur = dirAbs;
  for (let i = 0; i < 30; i++) {
    const pj = path.join(cur, 'package.json');
    if (exists(pj)) {
      found.push(ctx.readJson(pj));
      break;
    }
    if (cur === root || path.dirname(cur) === cur) break;
    cur = path.dirname(cur);
  }
  const rootPj = path.join(root, 'package.json');
  if (exists(rootPj)) found.push(ctx.readJson(rootPj));
  const real = found.filter(Boolean);
  if (!real.length) return null;
  const names = new Set();
  for (const pj of real) for (const k of Object.keys(pj.scripts || {})) names.add(k);
  return { names, workspaces: Boolean(real.some((p) => p.workspaces)) };
}

/** Script names declared in any package.json in the tree (for workspace roots). */
export function allWorkspaceScripts(ctx) {
  if (!ctx.cache.has('allScripts')) {
    const names = new Set();
    for (const f of ctx.files) {
      if (f.endsWith('package.json') && (f === 'package.json' || f.endsWith('/package.json'))) {
        const pj = ctx.readJson(path.join(ctx.root, f));
        for (const k of Object.keys((pj && pj.scripts) || {})) names.add(k);
      }
    }
    ctx.cache.set('allScripts', names);
  }
  return ctx.cache.get('allScripts');
}

export function makeTargets(ctx) {
  if (!ctx.cache.has('make')) {
    const all = new Set();
    let found = false;
    let includes = false;
    for (const f of ctx.files) {
      if (/(^|\/)(Makefile|makefile|GNUmakefile)$/.test(f)) {
        found = true;
        const p = parseMakeTargets(fs.readFileSync(path.join(ctx.root, f), 'utf8'));
        p.targets.forEach((t) => all.add(t));
        includes ||= p.hasInclude;
      }
    }
    ctx.cache.set('make', { found, targets: all, includes });
  }
  return ctx.cache.get('make');
}

export function justRecipes(ctx) {
  if (!ctx.cache.has('just')) {
    const all = new Set();
    let found = false;
    let imports = false;
    for (const f of ctx.files) {
      if (/(^|\/)(justfile|Justfile|\.justfile)$/.test(f)) {
        found = true;
        const p = parseJustRecipes(fs.readFileSync(path.join(ctx.root, f), 'utf8'));
        p.recipes.forEach((t) => all.add(t));
        imports ||= p.hasImport;
      }
    }
    ctx.cache.set('just', { found, recipes: all, imports });
  }
  return ctx.cache.get('just');
}

export const dirExists = isDir;

/** Make a finding. */
export function finding(id, severity, src, line, message, fix, related = []) {
  return { id, severity, file: src ? src.display : null, line: line || null, message, fix: fix || null, related };
}
