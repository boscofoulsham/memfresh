// Regression tests for the findings of independent review round 1 (REVIEW-1.md).
// Each test names its finding id.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { WORKFLOW } from '../src/init.js';
import { VERSION } from '../src/version.js';
import { computeDiff } from '../src/diff.js';
import { discover } from '../src/discover.js';
import { planSnapshot, writeSnapshot } from '../src/snapshot.js';
import { check, commit, git, gitInit, ids, makeDemo, MAKE_DEMO, project, run, tmp, write } from './helpers.js';

const msgs = (f) => f.map((x) => `${x.severity}: ${x.message}`);

// ------------------------------------------------------------------ M1
test('M1: pnpm/yarn running dependency binaries is not an error', () => {
  const dir = project({
    'package.json': JSON.stringify({ scripts: { test: 'vitest' }, devDependencies: { vitest: '^2', typescript: '^5', '@changesets/cli': '^2', prisma: '^5' } }),
    'pnpm-lock.yaml': '',
    'CLAUDE.md': '- `pnpm tsc --noEmit`\n- `pnpm vitest run`\n- `pnpm changeset`\n- `yarn prisma migrate dev`\n',
  });
  assert.deepEqual(msgs(ids(check(dir).findings, 'missing-script')), []);
});

test('M1: node_modules/.bin and workspace-package dependencies count as binaries', () => {
  const dir = project({
    'package.json': '{"workspaces":["packages/*"],"scripts":{"build":"x"}}',
    'packages/web/package.json': '{"devDependencies":{"playwright":"1"}}',
    'node_modules/.bin/custom-tool': '',
    'CLAUDE.md': '- `pnpm custom-tool --help`\n- `pnpm playwright test`\n',
  });
  assert.deepEqual(msgs(ids(check(dir).findings, 'missing-script')), []);
});

test('M1: an unknown pnpm/yarn name is only info, never error; npm run stays an error', () => {
  const dir = project({ 'package.json': '{"scripts":{"build":"x"}}', 'CLAUDE.md': '- `pnpm mystery-tool`\n- `yarn run other-tool`\n- `npm run nope`\n' });
  const f = ids(check(dir).findings, 'missing-script');
  assert.deepEqual(f.map((x) => x.severity), ['info', 'info', 'error']);
});

test('M1: a script defined only in another (non-workspace) package.json is info', () => {
  const dir = project({ 'package.json': '{"scripts":{"build":"x"}}', 'tools/package.json': '{"scripts":{"gen":"y"}}', 'CLAUDE.md': '- `npm run gen`\n' });
  assert.equal(ids(check(dir).findings, 'missing-script')[0].severity, 'info');
});

// ------------------------------------------------------------------ M2
const SPHINX = '# Minimal makefile for Sphinx documentation\nSPHINXOPTS    ?=\nSPHINXBUILD   ?= sphinx-build\nSOURCEDIR     = .\nBUILDDIR      = _build\n\nhelp:\n\t@$(SPHINXBUILD) -M help "$(SOURCEDIR)" "$(BUILDDIR)" $(SPHINXOPTS) $(O)\n\n.PHONY: help Makefile\n\n%: Makefile\n\t@$(SPHINXBUILD) -M $@ "$(SOURCEDIR)" "$(BUILDDIR)" $(SPHINXOPTS) $(O)\n';
test('M2: a Sphinx catch-all `%:` Makefile accepts `make html`', () => {
  const dir = project({ 'docs/Makefile': SPHINX, 'pyproject.toml': '', 'AGENTS.md': 'Build docs:\n\n```bash\ncd docs && make html\n```\n' });
  assert.deepEqual(msgs(ids(check(dir).findings, 'missing-script')), []);
});

test('M2: other pattern rules accept matching goals only; cd picks that directory\'s Makefile', () => {
  const files = { Makefile: 'deploy:\n\tx\n', 'docs/Makefile': '%.pdf: %.tex\n\tx\nhelp:\n\ty\n' };
  const f = (md) => ids(check(project({ ...files, 'CLAUDE.md': md })).findings, 'missing-script').map((x) => x.message);
  assert.deepEqual(f('Run `make paper.pdf` and `make deploy`.'), []);
  assert.equal(f('Run `make paper.html`.').length, 1);
  assert.equal(f('Run `cd docs && make deploy`.').length, 1, 'deploy is in the root Makefile, not docs/');
  assert.deepEqual(f('Run `cd docs && make help`.'), []);
});

test('M2: Makefiles that compute targets are not verified', () => {
  const dir = project({ Makefile: '$(foreach t,a b,$(eval $(call rule,$(t))))\n', 'CLAUDE.md': 'Run `make a`.\n' });
  assert.deepEqual(ids(check(dir).findings, 'missing-script'), []);
});

test('M2: no Makefile at all is a warning, not an error', () => {
  const dir = project({ 'src/a.ts': '', 'CLAUDE.md': 'Run `make build` and `just ship`.\n' });
  assert.deepEqual(ids(check(dir).findings, 'missing-script').map((x) => x.severity), ['warn', 'warn']);
});

// ------------------------------------------------------------------ M3
test('M3: unittest.mock, jest.fn, vitest.config.ts are not test-runner claims', () => {
  const dir = project({ 'pyproject.toml': '', 'CLAUDE.md': '- Run tests with `uv run pytest`.\n- Use `unittest.mock` for patching external calls.\n- Mock with `jest.fn` in the web package; edit `vitest.config.ts` for vitest.\n- Run `npx vitest run`.\n' });
  assert.deepEqual(ids(check(dir).findings, 'contradiction'), []);
  const real = project({ 'CLAUDE.md': '- Run tests with `uv run pytest`.\n- Or run `python -m unittest`.\n' });
  assert.equal(ids(check(real).findings, 'contradiction').length, 1, 'the real runner is still caught');
});

// ------------------------------------------------------------------ M4
test('M4: nested rule globs are relative to the directory holding .claude/.cursor', () => {
  const dir = project({
    'packages/api/src/server.ts': '',
    'packages/api/.claude/rules/api.md': '---\npaths:\n  - "src/**/*.ts"\n---\n- Validate bodies.\n',
    'apps/web/src/page.tsx': '',
    'apps/web/.cursor/rules/web.mdc': '---\nglobs: src/**/*.tsx\n---\n- Keep pages small.\n',
  });
  assert.deepEqual(ids(check(dir).findings, 'missing-path'), []);
  write(dir, { 'apps/web/.cursor/rules/dead.mdc': '---\nglobs: src/**/*.vue\n---\n- Nothing matches.\n' });
  const f = ids(check(dir).findings, 'missing-path');
  assert.equal(f.length, 1);
  assert.match(f[0].message, /under apps\/web\//);
});

// ------------------------------------------------------------------ M5
// (budget tests for the Codex chain live in checks.test.js: global file excluded, truncation, no separators)
test('M5: the crossing file is reported as truncated, not dropped', () => {
  const chunk = (n) => `${'y'.repeat(99)}\n`.repeat(n);
  const f = ids(check(project({ 'AGENTS.md': chunk(340) })).findings, 'budget');
  assert.equal(f[0].severity, 'warn');
  assert.match(f[0].message, /truncates it/);
});

// ------------------------------------------------------------------ M6
test('M6: git worktrees share the main worktree\'s auto-memory directory', () => {
  const main = fs.realpathSync(project({ 'CLAUDE.md': '# p\n' }));
  gitInit(main);
  commit(main, 'init');
  const feature = path.join(tmp(), 'feature');
  git(main, ['worktree', 'add', '-q', feature]);
  const home = tmp('memfresh-home-');
  const enc = main.replace(/[^A-Za-z0-9]/g, '-');
  write(home, { [`.claude/projects/${enc}/memory/MEMORY.md`]: '- shared\n' });
  const names = (root) => check(root, { user: null, home }).d.sources.map((s) => s.display);
  assert.ok(names(main).includes('claude-memory:MEMORY.md'));
  assert.ok(names(fs.realpathSync(feature)).includes('claude-memory:MEMORY.md'));
});

test('M6: a note says where memfresh looked when Claude Code has projects but none match', () => {
  const home = project({ '.claude/projects/-some-other-project/memory/MEMORY.md': 'x' });
  const r = check(project({ 'CLAUDE.md': 'x' }), { user: null, home });
  assert.match(r.d.notes.join('\n'), /no Claude Code auto-memory found at .*claude-memory-dir/);
  assert.deepEqual(check(project({ 'CLAUDE.md': 'x' }), { user: null }).d.notes, [], 'no note when Claude Code was never used');
});

// ------------------------------------------------------------------ M7
test('M7: diff does not call out-of-scope or still-existing files removed', () => {
  const home = project({ '.claude/CLAUDE.md': '# me\nline\n' });
  const dir = project({ 'CLAUDE.md': 'a\n' });
  const env = { HOME: home };
  const withUser = discover({ root: dir, user: true, home, env });
  writeSnapshot(withUser, planSnapshot(withUser, new Date('2026-12-01T00:00:00Z')), new Date('2026-12-01T00:00:00Z'));
  const r = computeDiff(discover({ root: dir, user: false, home, env }), { since: 'latest' });
  assert.equal(r.files.some((f) => f.status === 'removed'), false);
  assert.match(r.notes.join('\n'), /not checked in this run/);
  fs.rmSync(path.join(home, '.claude/CLAUDE.md'));
  const r2 = computeDiff(discover({ root: dir, user: true, home, env }), { since: 'latest' });
  assert.equal(r2.files.filter((f) => f.status === 'removed').length, 1, 'a really deleted file is still reported');
});

test('M7: CLI round trip with --claude-memory-dir then plain diff', () => {
  const d = makeDemo('dirty');
  run(['snapshot', '--root', d.repo, '--claude-memory-dir', d.memory, '--no-user']);
  const out = run(['diff', '--since', 'latest', '--root', d.repo, '--no-user']).stdout;
  assert.doesNotMatch(out, /removed/);
});

// ------------------------------------------------------------------ M8
test('M8: package-relative paths under a package heading resolve there', () => {
  const dir = project({
    'apps/web/src/components/ui/button.tsx': '',
    'packages/db/src/client.ts': '',
    'CLAUDE.md': '## apps/web\n\n- Components live in `src/components/`; primitives in `src/components/ui/`.\n\n## packages/db\n\n- Client exported from `src/client.ts`.\n\n## Elsewhere\n\n- See `src/client.ts` too.\n',
  });
  const f = ids(check(dir).findings, 'missing-path');
  assert.equal(f.length, 1, JSON.stringify(msgs(f)));
  assert.equal(f[0].line, 11);
  assert.equal(f[0].severity, 'info', 'a unique suffix match elsewhere is only info');
  assert.match(f[0].message, /packages\/db\/src\/client\.ts/);
});

test('M8: a directory named earlier on the same line is a base', () => {
  const dir = project({ 'packages/db/src/client.ts': '', 'CLAUDE.md': 'In `packages/db`, the client is `src/client.ts`.\n' });
  assert.deepEqual(ids(check(dir).findings, 'missing-path'), []);
});

// ------------------------------------------------------------------ M9
test('M9: local dev database URLs are not secrets', () => {
  const urls = [
    'postgresql://postgres:postgres@localhost:5432/app_dev',
    'mysql://root:rootpass@127.0.0.1:3306/app',
    'redis://default:devpassword@0.0.0.0:6379',
    'postgres://app:app@db:5432/app',
    'postgres://app:s3cretpw@host.docker.internal:5432/app',
    'postgres://admin:admin@staging-db.example.com/app',
    'postgresql://user:devpass@[::1]:5432/app',
  ];
  for (const u of urls.slice(0, 5).concat(urls[6], urls[5])) {
    const f = ids(check(project({ 'CLAUDE.md': `Set \`DATABASE_URL=${u}\` in .env.\n` })).findings, 'secret-like');
    assert.equal(f.length, 0, u);
  }
  const real = ids(check(project({ 'CLAUDE.md': 'DATABASE_URL=postgres://svc:Zq8vR3kLmN0p@prod-db.acme-corp.internal:5432/app\n' })).findings, 'secret-like');
  assert.equal(real.length, 1, 'a non-local host with a non-trivial password is still reported');
  assert.equal(real[0].severity, 'warn');
});

// ------------------------------------------------------------------ L1
test('L1: malformed config is a clear error, not an internal one', () => {
  const dir = project({ 'CLAUDE.md': 'x' });
  const cases = [
    [{ ignore: 'duplicate' }, /"ignore" must be an array of strings/],
    [{ ignore: [1] }, /"ignore" must be an array of strings/],
    [{ limits: { 'codex.agents.bytes': 'big' } }, /limit "codex.agents.bytes" must be a number/],
    [{ limits: [] }, /"limits" must be an object/],
    [{ staleDays: 'x' }, /"staleDays" must be a number/],
    [{ staleCommits: -1 }, /"staleCommits"/],
    [{ duplicateThreshold: 5 }, /"duplicateThreshold"/],
    [[], /must be a JSON object/],
  ];
  for (const [cfg, re] of cases) {
    fs.writeFileSync(path.join(dir, '.memfresh.json'), JSON.stringify(cfg));
    const r = run(['--root', dir, '--no-user']);
    assert.equal(r.code, 2, JSON.stringify(cfg));
    assert.match(r.stderr, re);
    assert.doesNotMatch(r.stderr, /unexpected error/);
  }
});

// ------------------------------------------------------------------ L2
test('L2: a bad --fail-on is rejected before any report is printed', () => {
  const r = run(['check', '--root', project({ 'CLAUDE.md': 'x' }), '--no-user', '--fail-on', 'banana']);
  assert.equal(r.code, 2);
  assert.equal(r.stdout, '');
});

// ------------------------------------------------------------------ L3
test('L3: init --ci --dry-run works when the workflow exists and says it would need --force', () => {
  const dir = project({});
  assert.equal(run(['init', '--ci', '--root', dir]).code, 0);
  const r = run(['init', '--ci', '--dry-run', '--root', dir]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /exists: would need --force/);
});

// ------------------------------------------------------------------ L4
test('L4: when only some rule patterns miss, the message does not claim the rule never applies', () => {
  const dir = project({ 'src/a.ts': '', '.claude/rules/ts.md': '---\npaths: src/**/*.ts, lib/**/*.ts\n---\nBe careful.\n' });
  const f = ids(check(dir).findings, 'missing-path');
  assert.equal(f.length, 1);
  assert.doesNotMatch(f[0].message, /never applies/);
  assert.match(f[0].message, /other patterns do match/);
});

// ------------------------------------------------------------------ L5
test('L5: a CLAUDE.md in a subdirectory does not shadow the root AGENTS.md', () => {
  assert.deepEqual(ids(check(project({ 'AGENTS.md': 'a', 'packages/api/CLAUDE.md': 'b' })).findings, 'agents-not-loaded'), []);
  assert.equal(ids(check(project({ 'AGENTS.md': 'a', 'CLAUDE.md': 'b' })).findings, 'agents-not-loaded').length, 1);
  assert.equal(ids(check(project({ 'packages/api/AGENTS.md': 'a', 'CLAUDE.md': 'b' })).findings, 'agents-not-loaded').length, 1);
});

// ------------------------------------------------------------------ L6
test('L6: imports outside the project are neither read, listed nor snapshotted', () => {
  const outside = project({ 'secret.txt': 'TOP SECRET CONTENT\n' });
  const dir = project({ 'CLAUDE.md': `@${path.join(outside, 'secret.txt')}\n@~/.not-here.md\n@../sibling.md\n` });
  const r = check(dir);
  assert.deepEqual(r.d.sources.map((s) => s.display), ['CLAUDE.md']);
  const ext = ids(r.findings, 'broken-import').filter((f) => /outside the project/.test(f.message));
  assert.equal(ext.length, 1);
  assert.equal(ext[0].severity, 'info');
  const snap = run(['snapshot', '--root', dir, '--no-user']);
  assert.equal(snap.code, 0);
  const files = execFileSync('find', [path.join(dir, '.memfresh'), '-type', 'f'], { encoding: 'utf8' });
  assert.doesNotMatch(files, /secret\.txt/);
  assert.doesNotMatch(run(['diff', '--root', dir, '--no-user']).stdout, /TOP SECRET/);
});

test('L6: user-scope files may still import files from home', () => {
  const home = project({ 'shared/p.md': 'p', '.claude/CLAUDE.md': '@~/shared/p.md' });
  assert.ok(check(project({ 'CLAUDE.md': 'x' }), { user: true, home }).d.sources.some((s) => s.display === '~/shared/p.md'));
});

// ------------------------------------------------------------------ L7
test('L7: gitignored referenced paths are not reported (and the suppression is what does it)', () => {
  const dir = project({ '.gitignore': 'docs/_build/\n', 'docs/index.md': '', 'CLAUDE.md': 'Built docs land in `docs/_build/html/index.html`; sources in `docs/index.md`.\n' });
  gitInit(dir);
  commit(dir, 'init');
  assert.deepEqual(ids(check(dir).findings, 'missing-path'), []);
  const plain = project({ 'docs/index.md': '', 'CLAUDE.md': 'Open `docs/_build/html/index.html`.\n' });
  assert.equal(ids(check(plain).findings, 'missing-path').length, 1, 'without .gitignore the same path is reported');
});

// ------------------------------------------------------------------ L8
test('L8: the generated workflow pins the memfresh version and says it is unpublished', () => {
  assert.ok(WORKFLOW.includes(`npx --yes memfresh@${VERSION} check`));
  assert.doesNotMatch(WORKFLOW, /npx --yes memfresh check/);
  assert.match(WORKFLOW, /NOT published to npm yet/);
});

// ------------------------------------------------------------------ L9
test('L9: env-style secret names are caught', () => {
  const v = ['Zq8vR3kL', 'mN0pX7sT', '2wY5bA9c', 'D4eFgH1j'].join('');
  for (const line of [`- Set GITHUB_TOKEN=${v}`, `SLACK_BOT_TOKEN: ${v}`, `export STRIPE_SECRET_KEY="${v}"`, `my-api-token = ${v}`]) {
    assert.equal(ids(check(project({ 'CLAUDE.md': line })).findings, 'secret-like').length, 1, line);
  }
  for (const line of ['- Set GITHUB_TOKEN=$GITHUB_TOKEN', 'SLACK_BOT_TOKEN: <your token here>', 'The csrf token is rotated hourly.']) {
    assert.equal(ids(check(project({ 'CLAUDE.md': line })).findings, 'secret-like').length, 0, line);
  }
});

// ------------------------------------------------------------------ L10
test('L10: run from a subdirectory, the default root is the repository top', () => {
  const dir = project({ 'CLAUDE.md': 'See `src/gone.ts`.\n', 'src/a.ts': '', 'src/deep/x.ts': '' });
  gitInit(dir);
  commit(dir, 'init');
  const r = run([], { cwd: path.join(dir, 'src', 'deep'), env: { HOME: tmp() } });
  assert.match(r.stdout, /^memfresh: checked 1 file/);
  assert.match(r.stdout, /src\/gone\.ts/);
  const pinned = run(['--root', '.'], { cwd: path.join(dir, 'src', 'deep'), env: { HOME: tmp() } });
  assert.match(pinned.stdout, /checked 0 files/, 'an explicit --root is respected');
});

// ------------------------------------------------------------------ L11
test('L11a: NO_COLOR with FORCE_COLOR prints no Node warning on stderr', () => {
  const bin = path.join(path.dirname(MAKE_DEMO), '..', 'bin', 'memfresh.js');
  const r = spawnSync(process.execPath, [bin, '--root', project({ 'CLAUDE.md': 'x' }), '--no-user'], { env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '1' }, encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  assert.doesNotMatch(r.stdout, /\u001b/);
});

test('L11b: an empty directory says so instead of "No findings"', () => {
  const r = run(['--root', project({}), '--no-user']);
  assert.match(r.stdout, /No memory or instruction files found\./);
  assert.doesNotMatch(r.stdout, /No findings/);
});

test('L11c: make-demo.sh --help prints usage and exits 0', () => {
  const out = execFileSync('bash', [MAKE_DEMO, '--help'], { encoding: 'utf8' });
  assert.match(out, /make-demo\.sh <target-dir> \[dirty\|clean\]/);
});

test('L11d: README lists .claude/AGENTS.md among the files read', () => {
  const readme = fs.readFileSync(path.join(path.dirname(MAKE_DEMO), '..', 'README.md'), 'utf8');
  assert.match(readme, /\.claude\/AGENTS\.md/);
  assert.ok(check(project({ '.claude/AGENTS.md': 'x' })).d.sources.some((s) => s.display === '.claude/AGENTS.md'));
});
