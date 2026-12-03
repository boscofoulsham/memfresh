import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { blankSpans } from './text.js';
import { KNOWN_EXT, extOf, isFile } from './util.js';

// Import syntax, from https://code.claude.com/docs/en/memory#import-additional-files (fetched 2026-12-03):
//  - `@path/to/import`; relative paths resolve against the importing file;
//  - "maximum depth of four hops" (the SPEC said 5; the docs win, configurable);
//  - parsing skips code spans and fenced code blocks;
//  - spaces in a path are written with a backslash.
export const DEFAULT_MAX_IMPORT_DEPTH = 4;

/**
 * Extract `@path` import candidates from a file's prose lines.
 * @param {string[]} lines
 * @param {boolean[]} fence
 * @param {number} bodyStart
 */
export function extractImports(lines, fence, bodyStart = 0) {
  const out = [];
  for (let i = bodyStart; i < lines.length; i++) {
    if (fence[i]) continue;
    const text = blankSpans(lines[i]);
    const re = /(^|\s)@((?:\\ |[^\s])+)/g;
    let m;
    while ((m = re.exec(text))) {
      let tok = m[2].replace(/[.,;:!?)\]}>'"]+$/, '');
      if (!/^[\w./~-]/.test(tok)) continue;
      const raw = tok;
      tok = tok.replace(/\\ /g, ' ');
      out.push({ raw: `@${raw}`, token: tok, line: i + 1, atLineStart: text.trimStart().startsWith(`@${raw}`) });
    }
  }
  return out;
}

/** Heuristic: is this `@token` plausibly meant as a file import? (avoids @mentions, @scope/pkg) */
export function looksLikePath(token) {
  if (/^(\.{1,2}\/|~\/|\/)/.test(token)) return true;
  const last = token.split('/').pop();
  return KNOWN_EXT.has(extOf(last));
}

function isInside(abs, root) {
  const rel = path.relative(root, abs);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function resolveImport(token, fromFile, home) {
  if (token.startsWith('~/')) return path.join(home || os.homedir(), token.slice(2));
  if (path.isAbsolute(token)) return token;
  return path.resolve(path.dirname(fromFile), token);
}

/**
 * Follow imports breadth-first from the given roots.
 * Mutates each root source's `imports`; returns newly discovered source stubs.
 * @param {any[]} roots sources that may contain imports
 * @param {{ maxDepth: number, home: string, load: (abs:string)=>any, known: Map<string, any> }} o
 */
export function followImports(roots, o) {
  const added = [];
  const queue = roots.map((s) => ({ src: s, depth: 0, chain: [s.realpath] }));
  while (queue.length) {
    const { src, depth, chain } = queue.shift();
    src.imports = src.imports || [];
    for (const imp of src.importCandidates || []) {
      const abs = resolveImport(imp.token, src.abs, o.home);
      const entry = { raw: imp.raw, line: imp.line, atLineStart: imp.atLineStart, resolved: abs, status: 'ok', depth: depth + 1 };
      const exists = isFile(abs);
      if (!exists) {
        // Only report as broken when it plausibly was meant as a path.
        if (!looksLikePath(imp.token)) continue;
        entry.status = 'missing';
      } else if (src.scope === 'project' && !isInside(abs, o.root)) {
        // Claude Code asks for approval before loading imports outside the project, so memfresh does
        // not read them (they could be any file on disk, including on an untrusted checkout).
        entry.status = 'external';
      } else if (depth + 1 > o.maxDepth) {
        entry.status = 'too-deep';
      } else {
        let real = abs;
        try {
          real = fs.realpathSync(abs);
        } catch {}
        if (chain.includes(real)) entry.status = 'cycle';
        else {
          let target = o.known.get(real);
          if (!target) {
            target = o.load(abs, { importedFrom: src });
            if (target) {
              o.known.set(real, target);
              added.push(target);
            }
          }
          if (target) {
            entry.target = target;
            queue.push({ src: target, depth: depth + 1, chain: [...chain, real] });
          }
        }
      }
      src.imports.push(entry);
    }
  }
  return added;
}
