import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { claudeMemoryDir, discover } from '../src/discover.js';
import { extractImports, looksLikePath } from '../src/imports.js';
import { fenceMap, splitLines } from '../src/text.js';
import { check, ids, project, tmp, write } from './helpers.js';

const disc = (dir, o = {}) => {
  const home = o.home || tmp('memfresh-home-');
  return discover({ root: dir, user: false, home, env: { HOME: home, ...(o.env || {}) }, ...o });
};
const names = (d) => d.sources.map((s) => s.display);

test('discovers every project file kind, nested too', () => {
  const dir = project({
    'CLAUDE.md': 'a', 'CLAUDE.local.md': 'a', '.claude/CLAUDE.md': 'a', '.claude/rules/ts/style.md': 'a',
    'AGENTS.md': 'a', 'AGENTS.override.md': 'a', 'GEMINI.md': 'a', '.cursorrules': 'a', '.windsurfrules': 'a',
    '.clinerules': 'a', '.github/copilot-instructions.md': 'a', '.cursor/rules/a.mdc': 'a', '.cursor/rules/sub/b.mdc': 'a',
    'pkg/CLAUDE.md': 'a', 'pkg/AGENTS.md': 'a', 'pkg/.cursor/rules/c.mdc': 'a',
    'README.md': 'not memory', '.cursor/rules/readme.txt': 'no',
    'node_modules/x/CLAUDE.md': 'ignored', 'dist/AGENTS.md': 'ignored', '.git/x/CLAUDE.md': 'ignored',
  });
  const kinds = Object.fromEntries(disc(dir).sources.map((s) => [s.display, s.kind]));
  assert.deepEqual(kinds, {
    '.claude/CLAUDE.md': 'claude-md', '.claude/rules/ts/style.md': 'claude-rules', '.clinerules': 'cline',
    '.cursor/rules/a.mdc': 'cursor-rule', '.cursor/rules/sub/b.mdc': 'cursor-rule', '.cursorrules': 'cursorrules',
    '.github/copilot-instructions.md': 'copilot', '.windsurfrules': 'windsurf', 'AGENTS.md': 'agents-md',
    'AGENTS.override.md': 'agents-md', 'CLAUDE.local.md': 'claude-local', 'CLAUDE.md': 'claude-md', 'GEMINI.md': 'gemini-md',
    'pkg/.cursor/rules/c.mdc': 'cursor-rule', 'pkg/AGENTS.md': 'agents-md', 'pkg/CLAUDE.md': 'claude-md',
  });
});

test('.clinerules directory files are discovered', () => {
  const dir = project({ '.clinerules/01-a.md': 'a', '.clinerules/b.txt': 'b', '.clinerules/c.png': 'x' });
  assert.deepEqual(names(disc(dir)), ['.clinerules/01-a.md', '.clinerules/b.txt']);
});

test('symlinked duplicates are collapsed to one source with an alias', () => {
  const dir = project({ 'AGENTS.md': 'same' });
  fs.symlinkSync('AGENTS.md', path.join(dir, 'CLAUDE.md'));
  const d = disc(dir);
  assert.equal(d.sources.length, 1);
  assert.equal(d.sources[0].aliases.length, 1);
});

test('user scope: ~/.claude/CLAUDE.md, rules, codex AGENTS and memories, via fake HOME', () => {
  const home = project({
    '.claude/CLAUDE.md': 'u', '.claude/rules/r.md': 'r', '.codex/AGENTS.md': 'c', '.codex/memories/m1.md': 'm', '.codex/memories/sub/m2.txt': 'm', '.codex/memories/state.sqlite': 'binary',
  });
  const dir = project({ 'CLAUDE.md': 'p' });
  const d = disc(dir, { home, user: undefined });
  assert.deepEqual(names(d), ['CLAUDE.md', '~/.claude/CLAUDE.md', '~/.claude/rules/r.md', '~/.codex/AGENTS.md', '~/.codex/memories/m1.md', '~/.codex/memories/sub/m2.txt']);
  assert.ok(d.sources.filter((s) => s.scope === 'user').length === 5);
  assert.equal(disc(dir, { home, user: false }).sources.length, 1);
  assert.equal(disc(dir, { home, user: true }).sources.length, 6);
});

test('codex: AGENTS.override.md wins over AGENTS.md at user level; empty files skipped', () => {
  const home = project({ '.codex/AGENTS.override.md': 'o', '.codex/AGENTS.md': 'a' });
  assert.deepEqual(names(disc(project({}), { home, user: true })), ['~/.codex/AGENTS.override.md']);
  const home2 = project({ '.codex/AGENTS.override.md': '', '.codex/AGENTS.md': 'a' });
  assert.deepEqual(names(disc(project({}), { home: home2, user: true })), ['~/.codex/AGENTS.md']);
});

test('CLAUDE_CONFIG_DIR and CODEX_HOME are honoured', () => {
  const cfg = project({ 'CLAUDE.md': 'x' });
  const cx = project({ 'AGENTS.md': 'x' });
  const d = disc(project({}), { user: true, env: { CLAUDE_CONFIG_DIR: cfg, CODEX_HOME: cx } });
  assert.equal(d.sources.length, 2);
});

test('--user with nothing found adds a note', () => {
  assert.match(disc(project({}), { user: true }).notes.join(' '), /no user-level memory files/);
});

test('auto-memory: path encoding replaces non-alphanumerics with "-" and finds MEMORY.md + topics', () => {
  const home = tmp('memfresh-home-');
  const dir = project({ 'CLAUDE.md': 'x' });
  const enc = fs.realpathSync(dir).replace(/[^A-Za-z0-9]/g, '-');
  write(home, { [`.claude/projects/${enc}/memory/MEMORY.md`]: '- [t](topic.md)', [`.claude/projects/${enc}/memory/topic.md`]: 'detail', [`.claude/projects/${enc}/abc.jsonl`]: '{}' });
  const d = disc(dir, { home, user: undefined });
  const mem = d.sources.filter((s) => s.display.startsWith('claude-memory:'));
  assert.deepEqual(mem.map((s) => s.display), ['claude-memory:MEMORY.md', 'claude-memory:topic.md']);
  assert.equal(mem[0].kind, 'claude-memory-index');
  assert.equal(mem[1].kind, 'claude-memory-topic');
});

test('auto-memory: encoding unit, long-name prefix match, settings and env overrides', () => {
  const home = tmp('memfresh-home-');
  const configDir = path.join(home, '.claude');
  const r = claudeMemoryDir({ projectRoot: '/Users/a.b/my_repo', configDir, env: {}, root: '/Users/a.b/my_repo' });
  assert.equal(r.dir, path.join(configDir, 'projects', '-Users-a-b-my-repo', 'memory'));
  const long = `/${'x'.repeat(250)}`;
  const enc = long.replace(/[^A-Za-z0-9]/g, '-').slice(0, 200);
  fs.mkdirSync(path.join(configDir, 'projects', `${enc}-HASH`, 'memory'), { recursive: true });
  assert.equal(claudeMemoryDir({ projectRoot: long, configDir, env: {}, root: long }).dir, path.join(configDir, 'projects', `${enc}-HASH`, 'memory'));
  write(configDir, { 'settings.json': JSON.stringify({ autoMemoryDirectory: '~/mem' }) });
  assert.equal(claudeMemoryDir({ projectRoot: '/p', configDir, env: { HOME: home }, root: '/p' }).dir, path.join(home, 'mem'));
  fs.rmSync(path.join(configDir, 'settings.json'));
  const pinned = claudeMemoryDir({ projectRoot: '/p', configDir, env: { CLAUDE_CONFIG_DIR: configDir, CLAUDE_CODE_PROJECT_DIR_NAME: 'work' }, root: '/p' });
  assert.equal(pinned.dir, path.join(configDir, 'projects', 'work', 'memory'));
  const bad = claudeMemoryDir({ projectRoot: '/p', configDir, env: { CLAUDE_CONFIG_DIR: configDir, CLAUDE_CODE_PROJECT_DIR_NAME: 'bad name!' }, root: '/p' });
  assert.match(bad.dir, /-p[/\\]memory$/);
});

test('--claude-memory-dir overrides, and a missing dir gets a note', () => {
  const mem = project({ 'MEMORY.md': '- x', 'a.md': 'a', 'b.txt': 'ignored' });
  const d = disc(project({}), { claudeMemoryDir: mem });
  assert.deepEqual(names(d), ['claude-memory:MEMORY.md', 'claude-memory:a.md']);
  assert.match(disc(project({}), { claudeMemoryDir: '/no/such/dir' }).notes.join(' '), /does not exist/);
});

// ---------------------------------------------------------------- imports
test('extractImports: skips code spans/fences, emails, mid-word @; handles escapes and trailing punctuation', () => {
  const lines = splitLines('@a/b.md\nsee @docs/x.md, and `@no/code.md` mail me@host.com\n```\n@in/fence.md\n```\nname @alice and @types/node.\nspaced @My\\ Docs/a.md');
  const got = extractImports(lines, fenceMap(lines)).map((i) => [i.token, i.line]);
  assert.deepEqual(got, [['a/b.md', 1], ['docs/x.md', 2], ['alice', 6], ['types/node', 6], ['My Docs/a.md', 7]]);
});

test('looksLikePath avoids @mentions and scoped packages', () => {
  for (const t of ['alice', 'types/node', 'scope/pkg']) assert.equal(looksLikePath(t), false, t);
  for (const t of ['docs/a.md', './x', '../y', '~/z', '/abs', 'AGENTS.md']) assert.equal(looksLikePath(t), true, t);
});

test('imports are followed, reported, and their files are checked as sources', () => {
  const dir = project({ 'CLAUDE.md': 'See @docs/style.md\n', 'docs/style.md': '- uses `src/missing-in-import.ts`\n@nested.md\n', 'docs/nested.md': 'leaf' });
  const { d, findings } = check(dir);
  assert.deepEqual(names(d).sort(), ['CLAUDE.md', 'docs/nested.md', 'docs/style.md']);
  assert.equal(d.sources.find((s) => s.display === 'docs/style.md').importedFrom.display, 'CLAUDE.md');
  assert.equal(ids(findings, 'missing-path').filter((f) => f.file === 'docs/style.md').length, 1);
  const root = d.sources.find((s) => s.display === 'CLAUDE.md');
  assert.equal(root.imports[0].status, 'ok');
});

test('broken-import: missing target is an error, @mentions are ignored', () => {
  const dir = project({ 'CLAUDE.md': '@docs/gone.md\nImport @docs/mid-line-gone.md and ping @alice, depend on @types/node, mail a@b.com.\n' });
  const f = ids(check(dir).findings, 'broken-import');
  assert.equal(f.length, 2);
  assert.equal(f[0].severity, 'error', 'an import on its own line is clearly an import');
  assert.equal(f[1].severity, 'warn', 'a mid-sentence @path.ext is only probably one');
  assert.equal(f[0].line, 1);
  assert.match(f[0].message, /docs\/gone\.md/);
});

test('imports inside code spans and fences are not imports', () => {
  const dir = project({ 'CLAUDE.md': 'Literal `@docs/gone.md` here.\n```\n@docs/also-gone.md\n```\n' });
  assert.equal(ids(check(dir).findings, 'broken-import').length, 0);
});

test('import depth: default 4 hops, configurable; beyond is reported not loaded', () => {
  const files = { 'CLAUDE.md': '@a.md', 'a.md': '@b.md', 'b.md': '@c.md', 'c.md': '@d.md', 'd.md': '@e.md', 'e.md': 'end' };
  const dir = project(files);
  const r = check(dir);
  const deep = ids(r.findings, 'broken-import');
  assert.equal(deep.length, 1);
  assert.equal(deep[0].file, 'd.md');
  assert.match(deep[0].message, /more than 4 hops/);
  assert.equal(r.d.sources.some((s) => s.display === 'e.md'), false);
  assert.equal(ids(check(dir, { maxImportDepth: 5 }).findings, 'broken-import').length, 0);
  assert.equal(ids(check(dir, { maxImportDepth: 1 }).findings, 'broken-import').length, 1);
});

test('import cycles do not loop and are reported as info', () => {
  const dir = project({ 'CLAUDE.md': '@a.md', 'a.md': '@CLAUDE.md' });
  const f = ids(check(dir).findings, 'broken-import');
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, 'info');
});

test('~/ and relative-to-importing-file resolution; user imports', () => {
  const home = project({ 'shared/prefs.md': 'prefs', '.claude/CLAUDE.md': '@~/shared/prefs.md\n@../outside.md', 'outside.md': 'x' });
  const d = disc(project({ 'CLAUDE.md': 'x' }), { home, user: true });
  assert.deepEqual(names(d).sort(), ['CLAUDE.md', '~/.claude/CLAUDE.md', '~/outside.md', '~/shared/prefs.md']);
});

test('an AGENTS.md imported from CLAUDE.md is one source, not two', () => {
  const dir = project({ 'AGENTS.md': 'shared', 'CLAUDE.md': '@AGENTS.md' });
  const d = disc(dir);
  assert.equal(d.sources.length, 2);
  assert.equal(d.sources.find((s) => s.display === 'CLAUDE.md').imports[0].status, 'ok');
});

test('agents-not-loaded: AGENTS.md next to a CLAUDE.md that does not import it', () => {
  const f = (files) => ids(check(project(files)).findings, 'agents-not-loaded');
  assert.equal(f({ 'AGENTS.md': 'a', 'CLAUDE.md': 'b' }).length, 1);
  assert.equal(f({ 'AGENTS.md': 'a', 'CLAUDE.md': '@AGENTS.md' }).length, 0);
  assert.equal(f({ 'AGENTS.md': 'a' }).length, 0);
  assert.equal(f({ 'AGENTS.md': 'a', '.claude/CLAUDE.md': 'b' }).length, 1);
  assert.equal(f({ 'pkg/AGENTS.md': 'a', 'CLAUDE.md': 'b' }).length, 1);
  assert.equal(f({ 'pkg/AGENTS.md': 'a', 'other/CLAUDE.md': 'b' }).length, 0);
});

test('unreadably large files are flagged without crashing', () => {
  const dir = project({ 'CLAUDE.md': 'x' });
  const big = path.join(dir, 'AGENTS.md');
  fs.writeFileSync(big, Buffer.alloc(9 * 1024 * 1024, 97));
  const r = check(dir);
  assert.ok(r.d.sources.find((s) => s.display === 'AGENTS.md').unreadable);
});

test('robustness: broken symlink is skipped with a note, not a crash', () => {
  const dir = project({ 'AGENTS.md': 'a' });
  fs.symlinkSync('/nonexistent/target', path.join(dir, 'CLAUDE.md'));
  const r = check(dir);
  assert.deepEqual(names(r.d), ['AGENTS.md']);
  assert.match(r.d.notes.join(' '), /skipped CLAUDE\.md/);
});

test('robustness: BOM, CRLF, empty files, binary junk, directories named like memory files', () => {
  const dir = project({ 'CLAUDE.md': '﻿---\r\ndescription: x\r\n---\r\nUse `npm install`.\r\nSee `src/nope.ts`.\r\n', 'src/a.ts': '', 'AGENTS.md': '' });
  fs.mkdirSync(path.join(dir, 'GEMINI.md'));
  fs.writeFileSync(path.join(dir, '.windsurfrules'), Buffer.from([0, 255, 254, 0, 1, 2, 3, 10, 200]));
  const r = check(dir);
  const miss = ids(r.findings, 'missing-path');
  assert.equal(miss.length, 1);
  assert.equal(miss[0].line, 5);
  assert.equal(r.d.sources.find((s) => s.display === 'CLAUDE.md').bodyStart, 3, 'BOM does not hide frontmatter');
  assert.equal(r.d.sources.some((s) => s.display === 'GEMINI.md'), false);
});

test('robustness: very long lines do not hang the checks', () => {
  const t = Date.now();
  const dir = project({ 'CLAUDE.md': `${'Use 2 spaces for indentation '.repeat(20000)}\n${'`'.repeat(5000)}\n@${'a/'.repeat(50000)}\n${'a/'.repeat(30000)}.ts\n` });
  check(dir);
  assert.ok(Date.now() - t < 15000, `took ${Date.now() - t}ms`);
});
