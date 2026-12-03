import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runChecks } from '../src/checks/index.js';
import { buildContext } from '../src/context.js';
import { discover } from '../src/discover.js';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const BIN = path.join(REPO, 'bin', 'memfresh.js');
export const MAKE_DEMO = path.join(REPO, 'examples', 'make-demo.sh');

const made = [];
/** Create a unique temp dir (removed at process exit). */
export function tmp(prefix = 'memfresh-t-') {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(d);
  return d;
}
process.on('exit', () => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

/** Write a {relPath: content} map under dir. */
export function write(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return dir;
}

export function project(files) {
  return write(tmp(), files);
}

export const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_AUTHOR_NAME: 'Test Author',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test Author',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};

export function git(dir, args, env = {}) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...GIT_ENV, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
}

export function gitInit(dir) {
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
}

export function commit(dir, message, date, extraEnv = {}) {
  git(dir, ['add', '-A']);
  const d = date || new Date().toISOString();
  git(dir, ['commit', '-q', '-m', message], { GIT_AUTHOR_DATE: d, GIT_COMMITTER_DATE: d, ...extraEnv });
}

/** Run all checks on a directory with a fake HOME (no user scope unless asked). */
export function check(dir, { user = false, home, env = {}, limits, config, claudeMemoryDir, now, maxImportDepth } = {}) {
  const fakeHome = home || tmp('memfresh-home-');
  const d = discover({ root: dir, user, home: fakeHome, env: { ...env, HOME: fakeHome }, claudeMemoryDir, maxImportDepth });
  const ctx = buildContext(d, { limits, config });
  if (now) ctx.now = now;
  return { findings: runChecks(ctx, { maxImportDepth }), d, ctx };
}

export function ids(findings, id) {
  return findings.filter((f) => f.id === id);
}

export function run(args, { cwd, env = {}, input } = {}) {
  try {
    const stdout = execFileSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', env: { ...GIT_ENV, ...env }, input, stdio: ['pipe', 'pipe', 'pipe'] });
    return { code: 0, stdout, stderr: '' };
  } catch (e) {
    return { code: e.status, stdout: String(e.stdout || ''), stderr: String(e.stderr || '') };
  }
}

export function makeDemo(kind = 'dirty') {
  const dir = tmp('memfresh-demo-');
  execFileSync('bash', [MAKE_DEMO, dir, kind], { env: GIT_ENV, stdio: 'pipe' });
  return { dir, repo: path.join(dir, 'repo'), memory: path.join(dir, 'memory') };
}
