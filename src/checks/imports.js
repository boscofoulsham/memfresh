import path from 'node:path';
import { finding } from '../context.js';
import { posix } from '../util.js';

/** broken-import: `@path` imports that do not resolve, are too deep, or loop. */
export function checkImports(ctx, maxDepth) {
  const out = [];
  for (const src of ctx.sources) {
    for (const imp of src.imports) {
      const shown = imp.resolved.startsWith(ctx.root) ? posix(path.relative(ctx.root, imp.resolved)) : imp.resolved;
      if (imp.status === 'missing') {
        const clear = /^(\.{1,2}\/|~\/|\/)/.test(imp.raw.slice(1)) || imp.atLineStart;
        out.push(finding('broken-import', clear ? 'error' : 'warn', src, imp.line, `import \`${imp.raw}\` does not resolve (looked for ${shown})`,
          'Fix the path (relative paths resolve from the importing file) or delete the import.'));
      } else if (imp.status === 'too-deep') {
        out.push(finding('broken-import', 'warn', src, imp.line, `import \`${imp.raw}\` is more than ${maxDepth} hops deep, so Claude Code does not load it`,
          'Flatten the import chain or import this file from a shallower file.'));
      } else if (imp.status === 'external') {
        out.push(finding('broken-import', 'info', src, imp.line, `import \`${imp.raw}\` points outside the project; Claude Code asks for approval before loading it and memfresh does not read it`,
          'Nothing to fix unless the import is unintended.'));
      } else if (imp.status === 'cycle') {
        out.push(finding('broken-import', 'info', src, imp.line, `import \`${imp.raw}\` points back into its own import chain`, 'Remove the circular import.'));
      }
    }
  }
  return out;
}

/**
 * agents-not-loaded: documented Claude Code behaviour is to read CLAUDE.md files OR AGENTS.md,
 * not both, unless a CLAUDE.md imports AGENTS.md.
 * https://code.claude.com/docs/en/memory#agents-md
 */
export function checkAgentsNotLoaded(ctx) {
  const out = [];
  const claudeDirs = ctx.sources
    .filter((s) => s.scope === 'project' && (s.kind === 'claude-md' || s.kind === 'claude-local') && s.importedFrom === null)
    .map((s) => path.dirname(s.abs).replace(/\/\.claude$/, ''));
  if (!claudeDirs.length) return out;
  const imported = new Set();
  for (const s of ctx.sources) for (const i of s.imports) if (i.status === 'ok' && i.target) imported.add(i.target.realpath);
  for (const src of ctx.sources) {
    if (src.scope !== 'project' || src.kind !== 'agents-md' || src.importedFrom || src.bytes === 0) continue;
    const dir = path.dirname(src.abs);
    // Claude Code uses AGENTS.md only when no CLAUDE.md exists in the working dir or above it.
    const shadowed = claudeDirs.some((c) => dir === c || dir.startsWith(c + path.sep));
    if (shadowed && !imported.has(src.realpath)) {
      out.push(finding('agents-not-loaded', 'info', src, 1,
        'Claude Code reads CLAUDE.md instead of AGENTS.md when a CLAUDE.md exists in the working directory or above it, and none of them imports this file, so these instructions are not loaded by Claude Code',
        'Add `@AGENTS.md` to a CLAUDE.md in the same directory (or one above), or set Claude Code\'s project-instructions mode to claude-md-and-agents-md.'));
    }
  }
  return out;
}
