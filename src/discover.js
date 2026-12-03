import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Git } from './git.js';
import { DEFAULT_MAX_IMPORT_DEPTH, extractImports, followImports } from './imports.js';
import { fenceMap, parseFrontmatter, splitLines } from './text.js';
import { displayPath, isDir, isFile, posix, readText, walk } from './util.js';

// File locations, with the page each is taken from (all fetched 2026-12-03):
//  Claude Code: CLAUDE.md, .claude/CLAUDE.md, CLAUDE.local.md, ~/.claude/CLAUDE.md, .claude/rules/**/*.md,
//    auto memory at ~/.claude/projects/<project>/memory/MEMORY.md
//    https://code.claude.com/docs/en/memory
//  Codex: ~/.codex/AGENTS.override.md|AGENTS.md, project AGENTS.override.md|AGENTS.md walking down from the project root
//    https://developers.openai.com/codex/guides/agents-md
//  Cursor: .cursor/rules/**/*.mdc (+ legacy .cursorrules) - Cursor's own docs were NOT reachable from this
//    environment (cursor.com/docs redirected to an unrelated product), so this is labelled unverified in the README.
//  GEMINI.md, .github/copilot-instructions.md, .windsurfrules, .clinerules: names given in the project SPEC;
//    not re-verified against each vendor's docs (README Limits).

const TOOLS = {
  'claude-md': ['Claude Code'],
  'claude-local': ['Claude Code'],
  'claude-rules': ['Claude Code'],
  'agents-md': ['Codex', 'Claude Code (only if no CLAUDE.md)'],
  'gemini-md': ['Gemini CLI'],
  cursorrules: ['Cursor (legacy)'],
  'cursor-rule': ['Cursor'],
  copilot: ['GitHub Copilot'],
  windsurf: ['Windsurf'],
  cline: ['Cline'],
  'claude-memory-index': ['Claude Code auto-memory'],
  'claude-memory-topic': ['Claude Code auto-memory'],
  'codex-memory': ['Codex memories'],
  import: ['Claude Code (via @import)'],
};

/** @typedef {ReturnType<typeof makeSource>} Source */

export function makeSource(abs, o) {
  const { text, bytes, mtimeMs, truncated } = readText(abs, 4 * 1024 * 1024);
  const lines = splitLines(text.replace(/^\uFEFF/, ''));
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const fm = parseFrontmatter(lines);
  const fence = fenceMap(lines, fm.bodyStart);
  let realpath = abs;
  try {
    realpath = fs.realpathSync(abs);
  } catch {}
  return {
    abs,
    realpath,
    display: o.display,
    scope: o.scope,
    kind: o.kind,
    // AGENTS.override.md is Codex-only: Claude Code's docs list it (and AGENTS.local.md) as not read.
    // So is the global ~/.codex/AGENTS.md: Claude Code reads AGENTS.md only in the working directory
    // and the directories above it (https://code.claude.com/docs/en/memory).
    tools: o.kind === 'agents-md' && (path.basename(abs) === 'AGENTS.override.md' || o.scope === 'user') ? ['Codex'] : TOOLS[o.kind] || [],
    text,
    lines,
    lineCount: lines.length,
    bytes,
    mtimeMs,
    unreadable: truncated,
    frontmatter: fm.data,
    frontmatterKeyLines: fm.keyLines,
    bodyStart: fm.bodyStart,
    fence,
    importedFrom: o.importedFrom || null,
    importCandidates: [],
    imports: [],
    aliases: [],
    root: o.root || null,
  };
}

/** Where Claude Code's auto-memory lives for a project. See comment block above for the source. */
export function claudeMemoryDir({ projectRoot, configDir, env, root, extraRoots = [] }) {
  // Docs: `autoMemoryDirectory` in settings; CLAUDE_CODE_PROJECT_DIR_NAME with CLAUDE_CONFIG_DIR;
  // otherwise ~/.claude/projects/<project>/memory with <project> = path with non-alphanumerics -> '-'.
  const readSetting = (file) => {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      return typeof j.autoMemoryDirectory === 'string' ? j.autoMemoryDirectory : null;
    } catch {
      return null;
    }
  };
  const home = env.HOME || os.homedir();
  const custom =
    readSetting(path.join(root, '.claude', 'settings.local.json')) ||
    readSetting(path.join(root, '.claude', 'settings.json')) ||
    readSetting(path.join(configDir, 'settings.json'));
  if (custom) return { dir: custom.startsWith('~') ? path.join(home, custom.slice(1)) : path.resolve(root, custom), how: 'autoMemoryDirectory setting' };
  const pinned = env.CLAUDE_CODE_PROJECT_DIR_NAME;
  if (pinned && env.CLAUDE_CONFIG_DIR && /^[A-Za-z0-9_-]{1,64}$/.test(pinned)) {
    return { dir: path.join(configDir, 'projects', pinned, 'memory'), how: 'CLAUDE_CODE_PROJECT_DIR_NAME' };
  }
  const projects = path.join(configDir, 'projects');
  for (const base of [...new Set([projectRoot, ...extraRoots, root])]) {
    const enc = base.replace(/[^A-Za-z0-9]/g, '-');
    if (enc.length > 200) {
      // Docs: names over 200 chars are truncated and a hash appended; the hash is not documented.
      let match = null;
      try {
        match = fs.readdirSync(projects).find((n) => n.startsWith(enc.slice(0, 200)));
      } catch {}
      if (match) return { dir: path.join(projects, match, 'memory'), how: 'derived (long name, prefix match)' };
    }
    const dir = path.join(projects, enc, 'memory');
    if (isDir(dir)) return { dir, how: 'derived from project path' };
  }
  return { dir: path.join(projects, projectRoot.replace(/[^A-Za-z0-9]/g, '-'), 'memory'), how: 'derived from project path' };
}

function listFiles(dir, exts, maxDepth = 3) {
  const out = [];
  const rec = (d, depth) => {
    let es;
    try {
      es = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    es.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of es) {
      const p = path.join(d, e.name);
      if (e.isDirectory() && depth < maxDepth) rec(p, depth + 1);
      else if ((e.isFile() || e.isSymbolicLink()) && (!exts || exts.some((x) => e.name.endsWith(x))) && isFile(p)) out.push(p);
    }
  };
  rec(dir, 0);
  return out;
}

/**
 * @param {{ root: string, user?: boolean|undefined, home?: string, env?: NodeJS.ProcessEnv,
 *           claudeMemoryDir?: string, maxImportDepth?: number }} opts
 */
export function discover(opts) {
  const env = opts.env || process.env;
  const home = opts.home || env.HOME || os.homedir();
  const root = path.resolve(opts.root);
  const maxImportDepth = opts.maxImportDepth ?? DEFAULT_MAX_IMPORT_DEPTH;
  const git = new Git(root);
  const notes = [];
  if (git.note) notes.push(git.note);
  let files = walk(root);
  // .gitignore decides what is build output (not a list of directory names), except for files
  // that are ignored by convention but meant to be read, such as CLAUDE.local.md.
  const listed = git.available ? git.listFiles(root) : null;
  if (listed) files = files.filter((f) => listed.has(f) || f.endsWith('CLAUDE.local.md'));
  /** @type {Source[]} */
  const sources = [];
  const byReal = new Map();
  const add = (abs, o) => {
    let real = abs;
    try {
      real = fs.realpathSync(abs);
    } catch {}
    const prior = byReal.get(real);
    if (prior) {
      prior.aliases.push(o.display);
      // CLAUDE.md that is a symlink to AGENTS.md: Claude Code reads the file through that name.
      if (path.basename(o.display) === 'CLAUDE.md' && prior.kind === 'agents-md') {
        prior.tools = [...prior.tools.filter((t) => !t.startsWith('Claude Code')), 'Claude Code (via the CLAUDE.md symlink)'];
        prior.viaClaudeSymlink = true;
      }
      return null;
    }
    let s;
    try {
      s = makeSource(abs, o);
    } catch (e) {
      notes.push(`skipped ${o.display}: ${e.code || e.message}`);
      return null;
    }
    byReal.set(real, s);
    sources.push(s);
    return s;
  };

  // ---- project scope
  for (const rel of files) {
    const base = rel.split('/').pop();
    const abs = path.join(root, rel);
    const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
    let kind = null;
    if (base === 'CLAUDE.md') kind = 'claude-md';
    else if (base === 'CLAUDE.local.md') kind = 'claude-local';
    else if (base === 'AGENTS.md' || base === 'AGENTS.override.md') kind = 'agents-md';
    else if (base === 'GEMINI.md') kind = 'gemini-md';
    else if (rel === '.cursorrules') kind = 'cursorrules';
    else if (rel === '.windsurfrules') kind = 'windsurf';
    else if (rel === '.clinerules') kind = 'cline';
    else if (rel === '.github/copilot-instructions.md') kind = 'copilot';
    else if (/(^|\/)\.cursor\/rules\//.test(rel) && base.endsWith('.mdc')) kind = 'cursor-rule';
    else if (/(^|\/)\.claude\/rules\//.test(rel) && base.endsWith('.md')) kind = 'claude-rules';
    else if (rel.startsWith('.clinerules/') && /\.(md|txt)$/.test(base)) kind = 'cline';
    if (!kind) continue;
    void dir;
    add(abs, { display: rel, scope: 'project', kind, root });
  }

  // ---- user scope
  const configDir = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const codexHome = env.CODEX_HOME || path.join(home, '.codex');
  const projectRoot = git.top || root;
  const wantUser = opts.user !== false;
  const userAdds = [];
  if (wantUser) {
    const cm = path.join(configDir, 'CLAUDE.md');
    if (isFile(cm)) userAdds.push([cm, 'claude-md', displayPath(cm, home)]);
    for (const f of listFiles(path.join(configDir, 'rules'), ['.md'])) userAdds.push([f, 'claude-rules', displayPath(f, home)]);
    for (const n of ['AGENTS.override.md', 'AGENTS.md']) {
      const f = path.join(codexHome, n);
      if (isFile(f) && fs.statSync(f).size > 0) {
        userAdds.push([f, 'agents-md', displayPath(f, home)]);
        break;
      }
    }
    for (const f of listFiles(path.join(codexHome, 'memories'), ['.md', '.txt'], 4).slice(0, 200)) {
      userAdds.push([f, 'codex-memory', displayPath(f, home)]);
    }
  }
  for (const [abs, kind, display] of userAdds) add(abs, { display, scope: 'user', kind });

  // Auto-memory: included with user scope, or when a directory is given explicitly.
  let memory = null;
  if (opts.claudeMemoryDir || wantUser) {
    memory = opts.claudeMemoryDir
      ? { dir: path.resolve(opts.claudeMemoryDir), how: '--claude-memory-dir' }
      : claudeMemoryDir({ projectRoot, configDir, env: { ...env, HOME: home }, root, extraRoots: [git.mainRoot].filter(Boolean) });
    if (isDir(memory.dir)) {
      for (const f of listFiles(memory.dir, ['.md'], 2)) {
        const rel = posix(path.relative(memory.dir, f));
        const kind = rel === 'MEMORY.md' ? 'claude-memory-index' : 'claude-memory-topic';
        add(f, { display: `claude-memory:${rel}`, scope: 'user', kind, root: projectRoot });
      }
    } else if (opts.claudeMemoryDir) {
      notes.push(`--claude-memory-dir ${memory.dir} does not exist or is not a directory`);
    } else if (isDir(path.join(configDir, 'projects'))) {
      notes.push(`no Claude Code auto-memory found at ${displayPath(memory.dir, home)} (${memory.how}); pass --claude-memory-dir if it lives elsewhere`);
    }
  }
  if (opts.user === true && !userAdds.length && !(memory && isDir(memory.dir))) {
    notes.push('--user given but no user-level memory files were found');
  }

  // ---- imports (Claude Code family + AGENTS.md, per the docs page above)
  const importable = sources.filter((s) => ['claude-md', 'claude-local', 'claude-rules', 'agents-md'].includes(s.kind));
  for (const s of importable) s.importCandidates = extractImports(s.lines, s.fence, s.bodyStart);
  const added = followImports(importable, {
    root,
    maxDepth: maxImportDepth,
    home,
    known: byReal,
    load: (abs, { importedFrom }) => {
      let s;
      try {
        s = makeSource(abs, {
        display: importedFrom.scope === 'user' ? displayPath(abs, home) : posix(path.relative(root, abs)).startsWith('..') ? displayPath(abs, home) : posix(path.relative(root, abs)),
        scope: importedFrom.scope,
        kind: 'import',
        importedFrom,
        root,
      });
      } catch (e) {
        notes.push(`skipped import ${abs}: ${e.code || e.message}`);
        return null;
      }
      s.importCandidates = extractImports(s.lines, s.fence, s.bodyStart);
      sources.push(s);
      return s;
    },
  });
  // Imports found inside imported files need following too (followImports queues them), but
  // candidates for newly-added stubs are extracted at load time above.
  void added;

  sources.sort((a, b) => (a.scope === b.scope ? (a.display < b.display ? -1 : 1) : a.scope === 'project' ? -1 : 1));
  return { root, home, git, sources, files, notes, memory, codexHome, configDir };
}
