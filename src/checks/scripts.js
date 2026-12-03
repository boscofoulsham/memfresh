import path from 'node:path';
import { allWorkspaceScripts, finding, justRecipes, makeTargets, packageScripts } from '../context.js';
import { scanCommands } from '../refs.js';
import { checkable } from './paths.js';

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
        const near = [...info.names].filter((n) => n.startsWith(c.name.split(':')[0]) || c.name.startsWith(n.split(':')[0]));
        out.push(finding('missing-script', 'error', src, c.line,
          `\`${c.tool} ${c.tool === 'yarn' || c.tool === 'pnpm' ? '' : 'run '}${c.name}\` refers to a script that is not in package.json`.replace('  ', ' '),
          near.length ? `package.json has: ${near.slice(0, 4).join(', ')}. Use one of those or remove the line.` : 'Add the script to package.json or remove the line.'));
      } else if (c.kind === 'target') {
        const m = makeTargets(ctx);
        if (m.includes) continue;
        if (!m.found) {
          out.push(finding('missing-script', 'error', src, c.line, `\`make ${c.name}\` is referenced but the repo has no Makefile`, 'Add a Makefile or remove the line.'));
        } else if (!m.targets.has(c.name)) {
          out.push(finding('missing-script', 'error', src, c.line, `\`make ${c.name}\`: the Makefile has no target "${c.name}"`, 'Add the target or remove the line.'));
        }
      } else if (c.kind === 'recipe') {
        const j = justRecipes(ctx);
        if (j.imports) continue;
        if (!j.found) {
          out.push(finding('missing-script', 'error', src, c.line, `\`just ${c.name}\` is referenced but the repo has no justfile`, 'Add a justfile or remove the line.'));
        } else if (!j.recipes.has(c.name)) {
          out.push(finding('missing-script', 'error', src, c.line, `\`just ${c.name}\`: the justfile has no recipe "${c.name}"`, 'Add the recipe or remove the line.'));
        }
      }
    }
  }
  return out;
}
