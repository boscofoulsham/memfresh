import fs from 'node:fs';
import path from 'node:path';
import { finding } from '../context.js';

const kib = (n) => (n < 1024 ? `${n} byte${n === 1 ? '' : 's'}` : `${(n / 1024).toFixed(1)} KiB`);

/** Line number (1-based) whose end first exceeds `limit` bytes; null if the file fits. */
export function lineAtByteLimit(src, limit) {
  let used = 0;
  for (let i = 0; i < src.lines.length; i++) {
    used += Buffer.byteLength(src.lines[i], 'utf8') + 1;
    if (used > limit) return i + 1;
  }
  return null;
}

function codexMaxBytes(ctx) {
  if (ctx.limitOverrides['codex.agents.bytes'] !== undefined) return { value: ctx.limits['codex.agents.bytes'], from: '--limit' };
  // ~/.codex/config.toml `project_doc_max_bytes` (documented at the Codex AGENTS.md guide).
  // Only the top-level key counts: a value inside a [profiles.x] table applies only when that
  // profile is selected.
  try {
    const t = fs.readFileSync(path.join(ctx.codexHome, 'config.toml'), 'utf8').split(/^\s*\[/m)[0];
    const m = /^\s*project_doc_max_bytes\s*=\s*(\d+)/m.exec(t);
    if (m) return { value: Number(m[1]), from: 'config.toml project_doc_max_bytes' };
  } catch {}
  return { value: ctx.limits['codex.agents.bytes'], from: 'documented default' };
}

const isOnDemand = (src) => {
  if (src.scope !== 'project') return false;
  const rel = src.display;
  if (src.kind === 'claude-rules') return Boolean(src.frontmatter.paths) || !rel.startsWith('.claude/rules/');
  if (src.kind === 'claude-md' || src.kind === 'claude-local') return rel.includes('/') && rel !== '.claude/CLAUDE.md';
  return false;
};

/** budget: files or parts of files that the owning tool will not load. */
export function checkBudget(ctx) {
  const out = [];
  const L = ctx.limits;
  for (const src of ctx.sources) {
    const lines = src.lineCount;
    if (src.kind === 'claude-memory-index') {
      const byLine = L['claude.memory.lines'] && lines > L['claude.memory.lines'] ? L['claude.memory.lines'] + 1 : null;
      const byByte = L['claude.memory.bytes'] && src.bytes > L['claude.memory.bytes'] ? lineAtByteLimit(src, L['claude.memory.bytes']) : null;
      const cut = [byLine, byByte].filter(Boolean).sort((a, b) => a - b)[0];
      if (cut) {
        const why = cut === byLine && (!byByte || byLine <= byByte)
          ? `${L['claude.memory.lines']}-line limit` : `${kib(L['claude.memory.bytes'])} limit`;
        out.push(finding('budget', 'error', src, cut,
          `MEMORY.md has ${lines} lines / ${kib(src.bytes)}; Claude Code loads only the first ${L['claude.memory.lines']} lines or ${kib(L['claude.memory.bytes'])}, whichever comes first, so lines ${cut}-${lines} are never loaded (cut by the ${why})`,
          'Move detail into topic files and keep MEMORY.md to one line per entry (https://code.claude.com/docs/en/memory#how-it-works).'));
      }
    } else if (['claude-md', 'claude-local', 'claude-rules', 'import'].includes(src.kind)) {
      if (L['claude.file.bytes'] && src.bytes > L['claude.file.bytes']) {
        out.push(finding('budget', 'error', src, 1, `${kib(src.bytes)} is over Claude Code's ${kib(L['claude.file.bytes'])} file limit: the whole file is skipped`, 'Split the file or trim it.'));
      } else if (L['claude.file.recommended-lines'] && lines > L['claude.file.recommended-lines']) {
        out.push(finding('budget', 'info', src, L['claude.file.recommended-lines'] + 1,
          `${lines} lines; Claude Code's guidance is under ${L['claude.file.recommended-lines']} lines per CLAUDE.md for adherence (a recommendation, not a load limit)`,
          'Move rarely-needed instructions into path-scoped rules or imports.'));
      }
      const chars = Array.from(src.text).length;
      if (isOnDemand(src) && L['claude.ondemand.chars'] && chars > L['claude.ondemand.chars']) {
        out.push(finding('budget', 'info', src, 1,
          `${chars} characters; on-demand files (subdirectory CLAUDE.md, path-scoped rules) are cut to the start at ${L['claude.ondemand.chars']} characters in 200K-context sessions (150,000-200,000 on 1M-context models)`,
          'Shorten the file or split it into several rules files.'));
      }
    }
    if (src.kind === 'cursor-rule' && L['cursor.rule.lines'] && lines > L['cursor.rule.lines']) {
      out.push(finding('budget', 'warn', src, L['cursor.rule.lines'] + 1, `${lines} lines is over the configured cursor.rule.lines limit of ${L['cursor.rule.lines']} (user-configured; no verified Cursor default)`, 'Split the rule.'));
    }
    if (L['file.lines'] && lines > L['file.lines']) out.push(finding('budget', 'warn', src, L['file.lines'] + 1, `${lines} lines is over the configured file.lines limit of ${L['file.lines']}`, 'Shorten or split the file.'));
    if (L['file.bytes'] && src.bytes > L['file.bytes']) out.push(finding('budget', 'warn', src, 1, `${kib(src.bytes)} is over the configured file.bytes limit of ${kib(L['file.bytes'])}`, 'Shorten or split the file.'));
  }
  out.push(...codexChains(ctx));
  return out;
}

/**
 * Codex reads one AGENTS file per directory from the project root down. Source of the behaviour
 * (openai/codex, codex-rs/core/src/agents_md.rs, read 2026-12-03): `remaining` starts at
 * project_doc_max_bytes and is reduced by each project file's length; the global ~/.codex file is
 * NOT counted; separators are not counted; a file larger than `remaining` is truncated to it
 * (data.truncate(remaining)); once `remaining` is 0 no further files are read.
 */
function codexChains(ctx) {
  const out = [];
  const { value: max, from } = codexMaxBytes(ctx);
  if (!max) return out;
  // Codex looks at AGENTS.override.md, then AGENTS.md, in each directory from the project root down
  // and takes the first that is a file, whatever its size. `.claude/AGENTS.md` is read by Claude
  // Code, not by Codex, and nobody starts Codex inside `.claude/`, so it is left out.
  const agents = ctx.sources.filter((s) => s.kind === 'agents-md' && !s.importedFrom && s.scope === 'project' && !s.display.split('/').includes('.claude'));
  const dirOf = (s) => (path.dirname(s.display) === '.' ? '' : path.dirname(s.display));
  const blank = (s) => s.text.trim() === '';
  const byDir = new Map();
  for (const s of agents) {
    const cur = byDir.get(dirOf(s));
    if (!cur || (path.basename(s.display) === 'AGENTS.override.md' && path.basename(cur.display) !== 'AGENTS.override.md')) byDir.set(dirOf(s), s);
  }
  const worst = new Map(); // src -> {sev, text, line}
  for (const [dir, s] of byDir) {
    // The result for a file depends only on the files above it, so evaluate each file once, for
    // the chain that ends at its own directory.
    const chain = [''];
    if (dir) {
      const parts = dir.split('/');
      for (let i = 1; i <= parts.length; i++) chain.push(parts.slice(0, i).join('/'));
    }
    let remaining = max;
    for (const above of chain.slice(0, -1).map((d) => byDir.get(d)).filter(Boolean)) {
      if (!blank(above)) remaining -= above.bytes;
    }
    if (blank(s)) continue;
    const where = dir ? `sessions started in ${dir}` : 'every session';
    if (remaining <= 0) {
      worst.set(s, { sev: 'error', line: 1, text: `is past Codex's ${kib(max)} project AGENTS.md limit (${from}) for ${where}: earlier files already use all of it, so Codex reads none of this file` });
    } else if (s.bytes > remaining) {
      const line = lineAtByteLimit({ lines: s.lines }, remaining) || 1;
      worst.set(s, { sev: 'warn', line, text: `exceeds Codex's ${kib(max)} project AGENTS.md limit (${from}) for ${where}: Codex truncates it at ${kib(remaining)}, about line ${line}, so everything after that is never loaded` });
    }
  }
  for (const [s, w] of worst) {
    out.push(finding('budget', w.sev, s, w.line, `${kib(s.bytes)} file ${w.text}`, 'Shorten it, split instructions across nested directories, or raise project_doc_max_bytes in ~/.codex/config.toml.'));
  }
  // override shadowing (an empty override still wins: Codex picks the first candidate that is a file)
  for (const s of agents) {
    if (path.basename(s.display) !== 'AGENTS.md') continue;
    const sib = byDir.get(dirOf(s));
    if (sib && sib !== s) {
      out.push(finding('agents-not-loaded', 'warn', s, 1,
        blank(sib)
          ? 'the empty AGENTS.override.md in the same directory hides this AGENTS.md: Codex reads only one file per directory, so it loads nothing from this directory'
          : 'AGENTS.override.md in the same directory takes precedence, and Codex reads only one file per directory, so this AGENTS.md is not loaded by Codex',
        blank(sib) ? 'Delete the empty override or put the instructions in it.' : 'Merge the two files or delete the override.'));
    }
  }
  return out;
}
