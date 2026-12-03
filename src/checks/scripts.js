import fs from 'node:fs';
import path from 'node:path';
import { allWorkspaceScripts, finding, justRecipes, makeTargets, packageScripts } from '../context.js';
import { scanCommands } from '../refs.js';
import { checkable } from './paths.js';

// Binary names that differ from the package that provides them.
const BIN_ALIASES = { tsc: 'typescript', tsserver: 'typescript', changeset: '@changesets/cli', biome: '@biomejs/biome', nest: '@nestjs/cli', ng: '@angular/cli', vue: '@vue/cli', next: 'next', tsx: 'tsx', rollup: 'rollup', turbo: 'turbo', nx: 'nx', playwright: '@playwright/test', cypress: 'cypress', storybook: 'storybook', wrangler: 'wrangler', drizzle: 'drizzle-kit', 'drizzle-kit': 'drizzle-kit' };

/** Is `name` plausibly a binary of a declared dependency (or present in node_modules/.bin)? */
function isDependencyBin(ctx, dirAbs, name) {
  const dirs = new Set([dirAbs, ctx.root]);
  let cur = dirAbs;
  for (let i = 0; i < 30 && cur !== ctx.root && path.dirname(cur) !== cur; i++) {
    cur = path.dirname(cur);
    dirs.add(cur);
  }
  const deps = new Set();
  for (const d of dirs) {
    if (fs.existsSync(path.join(d, 'node_modules', '.bin', name))) return true;
    const pj = fs.existsSync(path.join(d, 'package.json')) ? ctx.readJson(path.join(d, 'package.json')) : null;
    for (const k of Object.keys({ ...(pj?.dependencies || {}), ...(pj?.devDependencies || {}), ...(pj?.optionalDependencies || {}) })) deps.add(k);
  }
  for (const f of ctx.files) {
    if (f.endsWith('/package.json') && f.split('/').length <= 4) {
      const pj = ctx.readJson(path.join(ctx.root, f));
      for (const k of Object.keys({ ...(pj?.dependencies || {}), ...(pj?.devDependencies || {}) })) deps.add(k);
    }
  }
  if (deps.has(name) || (BIN_ALIASES[name] && deps.has(BIN_ALIASES[name]))) return true;
  for (const d of deps) {
    const bare = d.replace(/^@[^/]+\//, '');
    const scope = d.startsWith('@') ? d.slice(1, d.indexOf('/')) : '';
    if (bare === name || bare.startsWith(`${name}-`) || bare.startsWith(`${name}.`) || scope === name || scope.replace(/s$/, '') === name || bare.replace(/-cli$/, '') === name) return true;
  }
  return false;
}

/** missing-script: npm/pnpm/yarn/bun scripts, make targets, just recipes that do not exist. */
export function checkScripts(ctx) {
  const out = [];
  for (const src of ctx.sources) {
    if (!checkable(src)) continue;
    const baseDir = src.scope === 'project' ? path.dirname(src.abs) : ctx.baseRoot(src);
    const seen = new Set();
    for (const c of scanCommands(src)) {
      const key = `${c.line}:${c.tool}:${c.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (c.kind === 'script') {
        const dir = c.cwd ? path.resolve(baseDir, c.cwd) : baseDir;
        const info = packageScripts(ctx, dir);
        if (!info) continue; // no package.json anywhere: cannot verify
        if (info.names.has(c.name)) continue;
        if (info.workspaces && allWorkspaceScripts(ctx).has(c.name)) continue;
        // pnpm X / yarn X / yarn run X fall back to dependency binaries, which is how most
        // pnpm and yarn instruction files are written.
        // A name with a colon (`test:unit`, `db:seed`) is a script name by convention, not a binary.
        const mayBeBin = (c.bare || c.runForm) && !c.name.includes(':');
        if (mayBeBin && isDependencyBin(ctx, dir, c.name)) continue;
        const elsewhere = allWorkspaceScripts(ctx).has(c.name);
        const soft = mayBeBin || elsewhere;
        const near = [...info.names].filter((n) => n.startsWith(c.name.split(':')[0]) || c.name.startsWith(n.split(':')[0]));
        out.push(finding('missing-script', soft ? 'info' : 'error', src, c.line,
          `\`${c.tool} ${c.tool === 'yarn' || c.tool === 'pnpm' ? '' : 'run '}${c.name}\` refers to a script that is not in package.json${mayBeBin ? ' and does not match a dependency binary I can see (it may still be one)' : elsewhere ? ' here (another package.json defines it)' : ''}`.replace('  ', ' '),
          near.length ? `package.json has: ${near.slice(0, 4).join(', ')}. Use one of those or remove the line.` : 'Add the script to package.json or remove the line.'));
      } else if (c.kind === 'target') {
        const m = makeTargets(ctx, c.cwd);
        if (m.includes) continue;
        if (!m.found) {
          out.push(finding('missing-script', 'warn', src, c.line, `\`make ${c.name}\` is referenced but the repo has no Makefile`, 'Add a Makefile or remove the line.'));
        } else if (!m.has(c.name)) {
          out.push(finding('missing-script', 'error', src, c.line, `\`make ${c.name}\`: the Makefile has no target "${c.name}"`, 'Add the target or remove the line.'));
        }
      } else if (c.kind === 'recipe') {
        const j = justRecipes(ctx);
        if (j.imports) continue;
        if (!j.found) {
          out.push(finding('missing-script', 'warn', src, c.line, `\`just ${c.name}\` is referenced but the repo has no justfile`, 'Add a justfile or remove the line.'));
        } else if (!j.recipes.has(c.name)) {
          out.push(finding('missing-script', 'error', src, c.line, `\`just ${c.name}\`: the justfile has no recipe "${c.name}"`, 'Add the recipe or remove the line.'));
        }
      }
    }
  }
  return out;
}
