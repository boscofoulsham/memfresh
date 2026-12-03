import fs from 'node:fs';
import path from 'node:path';

export const posix = (p) => p.split(path.sep).join('/');

export const KNOWN_EXT = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'jsonc', 'md', 'mdx', 'mdc', 'yml', 'yaml', 'toml',
  'py', 'rs', 'go', 'sh', 'bash', 'zsh', 'css', 'scss', 'html', 'txt', 'lock', 'sql', 'rb', 'java',
  'kt', 'swift', 'c', 'h', 'cpp', 'cs', 'php', 'vue', 'svelte', 'ini', 'cfg', 'rst', 'xml', 'gradle',
  'tf', 'dockerfile', 'env', 'toml',
]);

// Well-known names that look like files but are product names.
export const PRODUCT_NAMES = new Set([
  'node.js', 'next.js', 'vue.js', 'nuxt.js', 'react.js', 'express.js', 'nest.js', 'd3.js', 'three.js',
  'chart.js', 'ember.js', 'backbone.js', 'angular.js', 'deno.js', 'bun.js', 'p5.js', 'alpine.js',
  'astro.js', 'solid.js', 'electron.js', 'nodejs', 'socket.io',
]);

export function extOf(name) {
  const m = /\.([A-Za-z0-9]+)$/.exec(name);
  return m ? m[1].toLowerCase() : '';
}

export function exists(p) {
  try {
    fs.statSync(p);
    return true;
  } catch {
    return false;
  }
}

export function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

export function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function readText(p, maxBytes = 8 * 1024 * 1024) {
  const st = fs.statSync(p);
  if (st.size > maxBytes) return { text: '', bytes: st.size, mtimeMs: st.mtimeMs, truncated: true };
  return { text: fs.readFileSync(p, 'utf8'), bytes: st.size, mtimeMs: st.mtimeMs, truncated: false };
}

// Directories that are skipped by name wherever they are: dependency and VCS folders.
export const ALWAYS_SKIPPED = new Set(['node_modules', '.git', '.hg', '.svn', '.memfresh', '.venv', 'venv', '__pycache__', '.tox', '.idea', '.cache']);
// Directories that are usually build output. Skipped by name only at the root or beside a project
// manifest; elsewhere they are often real source folders (`src/core/build/`). When git is
// available, .gitignore decides instead (see `Git.listFiles`).
export const OUTPUT_DIRS = new Set(['dist', 'build', 'out', 'target', 'vendor', 'coverage', '.next']);
export const IGNORED_DIRS = new Set([...ALWAYS_SKIPPED, ...OUTPUT_DIRS]);
const MANIFESTS = ['package.json', 'Cargo.toml', 'pom.xml', 'go.mod', 'pyproject.toml', 'build.gradle', 'build.gradle.kts', 'composer.json', 'mix.exs', 'Gemfile'];

/**
 * Walk a project tree, returning every file as a root-relative posix path.
 * Symlinked directories are not followed (avoids loops). Nested git repositories and worktrees
 * (a directory holding its own `.git`) are not entered.
 */
export function walk(root, { maxFiles = 100000, maxDepth = 20 } = {}) {
  const files = [];
  const stack = [['', 0]];
  while (stack.length) {
    const [rel, depth] = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : 1));
    const names = new Set(entries.map((e) => e.name));
    const hasManifest = !rel || MANIFESTS.some((m) => names.has(m));
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (ALWAYS_SKIPPED.has(e.name) || r.endsWith('.claude/worktrees')) continue;
        if (OUTPUT_DIRS.has(e.name) && hasManifest) continue;
        if (fs.existsSync(path.join(root, r, '.git'))) continue;
        if (depth < maxDepth) stack.push([r, depth + 1]);
      } else if (e.isFile() || e.isSymbolicLink()) {
        files.push(r);
        if (files.length >= maxFiles) return files.sort();
      }
    }
  }
  return files.sort();
}

export { globMatchesAny, globToRegExp } from './glob.js';

export function displayPath(abs, home) {
  if (home && (abs === home || abs.startsWith(home + path.sep))) return `~${posix(abs.slice(home.length))}`;
  return posix(abs);
}

export function mask(secret) {
  if (secret.length <= 8) return '****';
  return `${secret.slice(0, 4)}${'*'.repeat(4)}`;
}

export function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}
