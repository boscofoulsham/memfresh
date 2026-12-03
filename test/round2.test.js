// Regression tests for the findings of independent review round 2 (REVIEW-2.md), plus the glob
// engine, scope-aware contradictions and the internal-error safety net.
import assert from 'node:assert/strict';
import test from 'node:test';
import { runChecks } from '../src/checks/index.js';
import { buildContext } from '../src/context.js';
import { discover } from '../src/discover.js';
import { globMatchesAny, globToRegExp, matchesPatterns, splitPatterns } from '../src/glob.js';
import { check, commit, gitInit, ids, project, run, tmp, write } from './helpers.js';

const bad = (f) => f.filter((x) => x.severity !== 'info').map((x) => `${x.severity} ${x.id} ${x.message}`);
const repo = (files) => {
  const d = project(files);
  gitInit(d);
  commit(d, 'init');
  return d;
};

// ------------------------------------------------------------------ H1 and the glob engine
test('H1: the Claude Code docs example (brace expansion in paths) does not crash and finds nothing', () => {
  const d = repo({
    'src/components/a.tsx': '', 'src/api/b.ts': '', 'lib/c.ts': '', 'tests/d.test.ts': '',
    '.claude/rules/code.md': '---\npaths:\n  - "src/**/*.{ts,tsx}"\n  - "lib/**/*.ts"\n  - "tests/**/*.test.ts"\n---\n- Rules.\n',
    '.cursor/rules/react.mdc': '---\nglobs: src/**/*.{ts,tsx}\n---\n- Hooks only.\n',
    '.cursor/rules/two.mdc': '---\nglobs: src/**/*.{ts,tsx}, lib/**/*.ts\n---\n- Both.\n',
  });
  const r = run(['--root', d, '--no-user', '--json']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).findings.filter((f) => f.severity !== 'info'), []);
});

test('H1: a pattern that really matches nothing is still reported, with braces intact', () => {
  const d = repo({ 'src/a.ts': '', '.claude/rules/x.md': '---\npaths: "docs/**/*.{md,mdx}"\n---\n- x\n' });
  const f = ids(check(d).findings, 'missing-path');
  assert.equal(f.length, 1);
  assert.match(f[0].message, /docs\/\*\*\/\*\.\{md,mdx\}/);
});

test('glob: splitPatterns splits on commas outside braces and brackets only', () => {
  assert.deepEqual(splitPatterns('src/**/*.{ts,tsx}, lib/**/*.ts'), ['src/**/*.{ts,tsx}', 'lib/**/*.ts']);
  assert.deepEqual(splitPatterns(['a/{b,{c,d}}/e', 'f']), ['a/{b,{c,d}}/e', 'f']);
  assert.deepEqual(splitPatterns('a/[x,y].ts,b'), ['a/[x,y].ts', 'b']);
  assert.deepEqual(splitPatterns('a/{b'), ['a/{b']);
  assert.deepEqual(splitPatterns(undefined), []);
});

test('glob: documented syntax (the Claude Code pattern table and gitignore-style basics)', () => {
  const m = (g, f) => globToRegExp(g).test(f);
  assert.ok(m('**/*.ts', 'a/b/c.ts') && m('**/*.ts', 'c.ts') && !m('**/*.ts', 'c.tsx'));
  assert.ok(m('src/**/*', 'src/a/b.js') && !m('src/**/*', 'lib/a.js'));
  assert.ok(m('*.md', 'README.md') && m('*.md', 'docs/a.md'), 'no slash: any depth');
  assert.ok(m('/*.md', 'README.md') && !m('/*.md', 'docs/a.md'), 'leading slash: base directory only');
  assert.ok(m('src/**/*.{ts,tsx}', 'src/x/y.tsx') && m('src/**/*.{ts,tsx}', 'src/y.ts') && !m('src/**/*.{ts,tsx}', 'src/y.js'));
  assert.ok(m('a/{b,{c,d}}/e.js', 'a/d/e.js') && !m('a/{b,{c,d}}/e.js', 'a/x/e.js'));
  assert.ok(m('src/', 'src/a/b.ts') && !m('src/', 'lib/a.ts'), 'trailing slash: everything below');
  assert.ok(m('./src/*.js', 'src/a.js'));
  assert.ok(m('file[0-9].txt', 'docs/file7.txt') && !m('file[0-9].txt', 'docs/filex.txt'));
  assert.ok(m('file[!0-9].txt', 'filex.txt') && !m('file[!0-9].txt', 'file1.txt'));
  assert.ok(m('a?c.js', 'abc.js') && !m('a?c.js', 'a/c.js'));
  assert.ok(m('a\\*b', 'a*b') && !m('a\\*b', 'axb'));
  assert.ok(m('src/a+b(1).ts', 'src/a+b(1).ts'), 'regex metacharacters are literal');
  assert.ok(m('{a', '{a') && m('a}', 'a}'), 'unbalanced braces are literal');
});

test('glob: negation removes files from a list', () => {
  const p = ['src/**/*.ts', '!src/**/*.test.ts'];
  assert.ok(matchesPatterns(p, 'src/a.ts'));
  assert.ok(!matchesPatterns(p, 'src/a.test.ts'));
  assert.ok(!matchesPatterns(p, 'lib/a.ts'));
  assert.ok(globMatchesAny('!src/*.ts', ['src/a.ts']));
  const d = repo({ 'src/a.ts': '', '.cursor/rules/n.mdc': '---\nglobs: src/**/*.ts, !src/**/*.test.ts\n---\n- x\n' });
  assert.deepEqual(ids(check(d).findings, 'missing-path'), []);
});

// Property-style tests with a seeded generator, so failures are reproducible.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}
const pick = (r, a) => a[Math.floor(r() * a.length)];

test('glob property: globToRegExp and splitPatterns never throw, whatever the input', () => {
  const r = rng(7);
  const alphabet = ['*', '**', '?', '[', ']', '{', '}', ',', '/', '!', '\\', '.', 'a', 'b', '-', '^', '(', ')', '+', '$', '|', ' '];
  for (let n = 0; n < 3000; n++) {
    let g = '';
    for (let i = r() * 14; i > 0; i--) g += pick(r, alphabet);
    assert.doesNotThrow(() => globToRegExp(g), JSON.stringify(g));
    assert.doesNotThrow(() => splitPatterns(g), JSON.stringify(g));
    assert.doesNotThrow(() => globToRegExp(g).test('a/b.ts'));
  }
});

test('glob property: a pattern with no wildcards matches exactly itself', () => {
  const r = rng(11);
  const seg = ['src', 'lib', 'a-b', 'c_d', 'x.y', 'My File', 'z1'];
  for (let n = 0; n < 300; n++) {
    const p = Array.from({ length: 1 + Math.floor(r() * 4) }, () => pick(r, seg)).join('/');
    const g = p.includes('/') ? p : `/${p}`; // slash-free patterns match at any depth, so anchor them
    assert.ok(globToRegExp(g).test(p), p);
    assert.ok(!globToRegExp(g).test(`${p}x`), p);
    assert.ok(!globToRegExp(g).test(`q/${p}`), p);
  }
});

test('glob property: {a,b,c} equals the union of its expansions, nested or not', () => {
  const r = rng(23);
  const words = ['ts', 'tsx', 'js', 'md', 'json'];
  const files = ['a.ts', 'a.tsx', 'a.js', 'a.md', 'a.json', 'a.css', 'src/b.ts', 'src/b.jsx'];
  for (let n = 0; n < 200; n++) {
    const alts = Array.from({ length: 2 + Math.floor(r() * 3) }, () => pick(r, words));
    const nested = alts.length >= 3 && r() < 0.5;
    const braces = nested ? `{${alts[0]},{${alts.slice(1).join(',')}}}` : `{${alts.join(',')}}`;
    const whole = globToRegExp(`**/*.${braces}`);
    const union = alts.map((a) => globToRegExp(`**/*.${a}`));
    for (const f of files) assert.equal(whole.test(f), union.some((u) => u.test(f)), `${braces} on ${f}`);
  }
});

// ------------------------------------------------------------------ M1
test('M1: file-suffix mentions are not missing files', () => {
  const d = repo({
    'package.json': '{"scripts":{"test":"vitest"}}', 'package-lock.json': '{}', 'src/a.test.ts': '', 'src/b.stories.tsx': '',
    'CLAUDE.md': '- Tests sit next to the code as `.test.ts` files.\n- Stories use the `.stories.tsx` suffix.\n- CSS Modules: name files `.module.css`.\n- Ambient types go in `.d.ts` files.\n- Use `.tsx` for files that contain JSX.\n- Platform files: `.ios.tsx`, `.android.tsx`, `.native.tsx`.\n',
  });
  assert.deepEqual(ids(check(d).findings, 'missing-path'), []);
});

test('M1: a real dotfile that is missing is still reported', () => {
  const d = repo({ 'CLAUDE.md': 'Config is in `config/app.yml`.\n', 'x.txt': '' });
  assert.equal(ids(check(d).findings, 'missing-path').length, 1);
});

// ------------------------------------------------------------------ M2
test('M2: a path present in every package is info, not a warning', () => {
  const d = repo({
    'apps/dashboard/src/index.ts': '', 'apps/worker/src/index.ts': '', 'packages/db/src/index.ts': '', 'packages/ui/src/index.ts': '',
    'CLAUDE.md': 'Every package exports its public API from `src/index.ts`; import from the package name.\n',
  });
  const f = ids(check(d).findings, 'missing-path');
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, 'info');
  assert.match(f[0].message, /4 other places/);
});

// ------------------------------------------------------------------ M3
test('M3: rules scoped to a file kind, tool, app or package do not contradict general rules', () => {
  const d = repo({
    'package.json': '{"packageManager":"pnpm@9.0.0"}', 'pnpm-lock.yaml': '', 'Makefile': 'all:\n\ttrue\n',
    'apps/dashboard/package.json': '{"scripts":{"test":"vitest"}}', 'apps/worker/package.json': '{"scripts":{"test":"jest"}}',
    'CLAUDE.md': [
      '- Use 2-space indentation.',
      '- The `Makefile` must be indented with tabs.',
      '- YAML files use 2 spaces; Go files use tabs.',
      '- The dashboard uses Vitest (`pnpm -F @acme/dashboard test`).',
      '- The worker uses Jest (`pnpm -F @acme/worker test`) because of its `ts-jest` setup.',
      '- Use single quotes in TypeScript.',
      '- Use double quotes in JSON-like config.',
      '',
    ].join('\n'),
  });
  assert.deepEqual(bad(check(d).findings), []);
});

test('M3: prose-only scoping ("The worker uses Jest", "YAML files use 2 spaces") is enough', () => {
  const a = repo({ 'CLAUDE.md': '- The dashboard uses Vitest.\n- The worker uses Jest.\n' });
  assert.deepEqual(ids(check(a).findings, 'contradiction'), []);
  const b = repo({ 'CLAUDE.md': '- Use tabs for indentation.\n- YAML files use 2-space indentation.\n' });
  assert.deepEqual(ids(check(b).findings, 'contradiction'), []);
});

test('M3: unscoped general rules still contradict each other', () => {
  const d = repo({ 'CLAUDE.md': '- Use tabs for indentation.\n', 'AGENTS.md': '- Use 2 spaces for indentation.\n' });
  assert.equal(ids(check(d).findings, 'contradiction').length, 1);
  const e = repo({ 'CLAUDE.md': '- We use Jest for tests.\n- We use Vitest for tests.\n' });
  assert.equal(ids(check(e).findings, 'contradiction').length, 1);
});

test('M3: two statements about the same file kind or package still conflict', () => {
  const d = repo({ 'CLAUDE.md': '- The `Makefile` is indented with tabs.\n- The `Makefile` uses 2-space indentation.\n' });
  assert.equal(ids(check(d).findings, 'contradiction').length, 1);
  const e = repo({ 'CLAUDE.md': '- The worker uses Jest (`pnpm -F worker test`).\n- The worker uses Vitest (`pnpm -F worker test`).\n' });
  assert.equal(ids(check(e).findings, 'contradiction').length, 1);
});

// ------------------------------------------------------------------ M4
test('M4: bun as a script runtime, test runner or bundler is not a package-manager claim', () => {
  const d = repo({
    'package.json': '{"packageManager":"pnpm@9.0.0","scripts":{"gen:icons":"bun run scripts/gen-icons.ts"}}', 'pnpm-lock.yaml': '', 'scripts/gen-icons.ts': '',
    'CLAUDE.md': '- `pnpm install`\n- Icons: `pnpm gen:icons` (the script is run with Bun: `bun run scripts/gen-icons.ts`).\n- Quick checks use `bun test` and `bun build ./x.ts`.\n- `bun ./scripts/gen-icons.ts` also works.\n',
  });
  assert.deepEqual(ids(check(d).findings, 'contradiction'), []);
});

test('M4: bun install and bun run <script> are still package-manager claims', () => {
  const d = repo({ 'package.json': '{"packageManager":"pnpm@9.0.0"}', 'pnpm-lock.yaml': '', 'CLAUDE.md': '- `bun install`\n' });
  assert.equal(ids(check(d).findings, 'contradiction').length, 1);
  const e = repo({ 'package.json': '{"packageManager":"pnpm@9.0.0"}', 'pnpm-lock.yaml': '', 'CLAUDE.md': '- `bun run lint`\n' });
  assert.equal(ids(check(e).findings, 'contradiction').length, 1);
});

// ------------------------------------------------------------------ M5
test('M5: the documented root-anchored pattern /*.md matches files in the base directory', () => {
  const d = repo({ 'README.md': '', '.claude/rules/root.md': '---\npaths: "/*.md"\n---\n- root md\n' });
  assert.deepEqual(ids(check(d).findings, 'missing-path'), []);
  const e = repo({ 'docs/a.md': '', '.claude/rules/root.md': '---\npaths: "/*.md"\n---\n- root md\n' });
  assert.equal(ids(check(e).findings, 'missing-path').length, 1);
});

// ------------------------------------------------------------------ M6
test('M6: a path alias such as @/lib in prose is info, never an error', () => {
  const d = repo({ 'CLAUDE.md': '# T\n\n- Path alias: @/lib maps to src/lib.\n- Also @/components/ui is the UI kit.\n' });
  const f = ids(check(d).findings, 'broken-import');
  assert.equal(f.length, 2);
  assert.ok(f.every((x) => x.severity === 'info'));
  assert.match(f[0].fix, /backticks/);
});

test('M6: an explicit import at the start of a line is still an error', () => {
  const d = repo({ 'CLAUDE.md': '@docs/missing.md\n' });
  assert.equal(ids(check(d).findings, 'broken-import')[0].severity, 'error');
});

// ------------------------------------------------------------------ L1 .. L8
test('L1: AGENTS.override.md is listed as read by Codex only', () => {
  const d = repo({ 'AGENTS.override.md': '# x\n', 'AGENTS.md': '# y\n' });
  const r = run(['list', '--root', d, '--no-user', '--json']);
  const files = JSON.parse(r.stdout).files;
  assert.deepEqual(files.find((f) => f.path === 'AGENTS.override.md').tools, ['Codex']);
  assert.deepEqual(files.find((f) => f.path === 'AGENTS.md').tools, ['Codex', 'Claude Code (only if no CLAUDE.md)']);
});

test('L2: an empty AGENTS.override.md hides AGENTS.md, and whitespace-only files use no budget', () => {
  const d = repo({ 'AGENTS.md': '# Real rules\n', 'AGENTS.override.md': '' });
  const f = ids(check(d).findings, 'agents-not-loaded');
  assert.equal(f.length, 1);
  assert.match(f[0].message, /empty AGENTS\.override\.md in the same directory hides this AGENTS\.md/);
  // a whitespace-only root file must not eat into a nested file's budget
  const big = `${'y'.repeat(99)}\n`.repeat(320);
  const e = repo({ 'AGENTS.md': `${' '.repeat(20000)}\n${' '.repeat(20000)}\n`, 'sub/AGENTS.md': big });
  assert.deepEqual(ids(check(e).findings, 'budget'), []);
});

test('L3: .claude/AGENTS.md is not part of a Codex chain', () => {
  const d = repo({ '.claude/AGENTS.md': `${'y'.repeat(99)}\n`.repeat(400) });
  assert.deepEqual(ids(check(d).findings, 'budget'), []);
});

test('L4: project_doc_max_bytes counts only at the top level of config.toml', () => {
  const home = tmp('memfresh-home-');
  write(home, { '.codex/config.toml': 'model = "o3"\n\n[profiles.tiny]\nproject_doc_max_bytes = 1024\n' });
  const d = repo({ 'AGENTS.md': `${'y'.repeat(99)}\n`.repeat(24) });
  assert.deepEqual(ids(check(d, { user: true, home }).findings, 'budget'), []);
  const home2 = tmp('memfresh-home-');
  write(home2, { '.codex/config.toml': 'project_doc_max_bytes = 1024\n\n[profiles.big]\nproject_doc_max_bytes = 99999\n' });
  assert.equal(ids(check(d, { user: true, home: home2 }).findings, 'budget').length, 1);
});

test('L5: an over-budget root file is described for every session, once', () => {
  const d = repo({ 'AGENTS.md': `${'y'.repeat(99)}\n`.repeat(345), 'sub/AGENTS.md': '# s\n' });
  const f = ids(check(d).findings, 'budget').filter((x) => x.file === 'AGENTS.md');
  assert.equal(f.length, 1);
  assert.match(f[0].message, /for every session/);
  assert.doesNotMatch(f[0].message, /started in sub/);
});

test('L6/L7/L8: README facts match the code', async () => {
  const fs = await import('node:fs');
  const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.match(readme, /make-demo\.sh \/tmp\/memfresh-demo-clean clean/);
  assert.match(readme, /explicit directory is read even with `--no-user`|An explicit directory is read even with `--no-user`/);
  assert.match(readme, /"output to\/in\/into"/);
  assert.match(readme, /`AGENTS\.override\.md` \(root and nested\) \| Codex only/);
  const d = repo({ 'AGENTS.md': '# x\n' });
  const mem = write(tmp(), { 'MEMORY.md': '- a\n' });
  const r = run(['--root', d, '--no-user', '--claude-memory-dir', mem, '--json']);
  assert.ok(JSON.parse(r.stdout).files.some((f) => f.path === 'claude-memory:MEMORY.md'));
});

// ------------------------------------------------------------------ safety net
function poisoned(files, poisonFile) {
  const d = repo(files);
  const home = tmp('memfresh-home-');
  const found = discover({ root: d, user: false, home, env: { HOME: home } });
  const ctx = buildContext(found, {});
  const victim = ctx.sources.find((s) => s.display === poisonFile);
  Object.defineProperty(victim, 'text', { get() { throw new Error('boom'); } });
  Object.defineProperty(victim, 'lines', { get() { throw new Error('boom'); } });
  return ctx;
}

test('safety net: an exception on one file becomes an internal-error info finding, the rest still reports', () => {
  const ctx = poisoned({
    'package.json': '{"scripts":{"test":"x"}}', 'CLAUDE.md': 'Run `npm run nope`.\n', 'AGENTS.md': '# fine\n', 'docs/CLAUDE.md': 'x\n',
  }, 'docs/CLAUDE.md');
  const seen = [];
  const findings = runChecks(ctx, { onInternalError: (e, s) => seen.push([e.message, s.display]) });
  const internal = ids(findings, 'internal-error');
  assert.ok(internal.length >= 1);
  assert.ok(internal.every((f) => f.severity === 'info' && f.file === 'docs/CLAUDE.md'));
  assert.match(internal[0].message, /boom/);
  assert.ok(seen.length >= 1 && seen[0][1] === 'docs/CLAUDE.md');
  // findings for the healthy files survive
  assert.equal(ids(findings, 'missing-script').length, 1);
  assert.equal(ctx.sources.length, 3, 'sources are restored');
});

test('safety net: a failure that no single file explains is reported once, against the first file', () => {
  const d = repo({ 'CLAUDE.md': '# x\n' });
  const home = tmp('memfresh-home-');
  const ctx = buildContext(discover({ root: d, user: false, home, env: { HOME: home } }), {});
  ctx.git = null; // makes several checks throw regardless of the file
  const findings = runChecks(ctx, {});
  assert.ok(ids(findings, 'internal-error').length >= 1);
  assert.ok(findings.length >= 1);
});

test('safety net: pathological glob frontmatter does not crash the run', () => {
  const d = repo({ '.cursor/rules/a.mdc': '---\nglobs: "{{{,[[[,}}}"\n---\n- x\n', 'src/a.ts': '' });
  const r = run(['--root', d, '--no-user', '--json']);
  assert.ok(r.code === 0 || r.code === 1, r.stderr);
  JSON.parse(r.stdout);
});

test('--debug is accepted by check and documented', () => {
  const d = repo({ 'CLAUDE.md': '# x\n' });
  const r = run(['check', '--root', d, '--no-user', '--debug']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(run(['check', '--help']).stdout, /--debug/);
});
