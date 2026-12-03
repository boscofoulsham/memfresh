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

export const IGNORED_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', '.memfresh', 'dist', 'build', 'out', 'target', 'vendor',
  '.venv', 'venv', '__pycache__', '.next', '.cache', 'coverage', '.tox', '.idea',
]);

/**
 * Walk a project tree, returning every file as a root-relative posix path.
 * Symlinked directories are not followed (avoids loops).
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
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (IGNORED_DIRS.has(e.name) || r.endsWith('.claude/worktrees')) continue;
        if (depth < maxDepth) stack.push([r, depth + 1]);
      } else if (e.isFile() || e.isSymbolicLink()) {
        files.push(r);
        if (files.length >= maxFiles) return files.sort();
      }
    }
  }
  return files.sort();
}

/** Convert a glob (**, *, ?, {a,b}) to a RegExp over posix paths. */
export function globToRegExp(glob) {
  let re = '';
  let i = 0;
  let braces = 0;
  while (i < glob.length) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i += 2;
        if (glob[i] === '/') {
          i++;
          re += '(?:.*/)?';
        } else re += '.*';
        continue;
      }
      re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      braces++;
      re += '(?:';
    } else if (c === '}' && braces > 0) {
      braces--;
      re += ')';
    } else if (c === ',' && braces > 0) re += '|';
    else if ('\\^$.|+()[]'.includes(c)) re += `\\${c}`;
    else re += c;
    i++;
  }
  return new RegExp(`^${re}$`);
}

export function globMatchesAny(glob, files) {
  const g = glob.replace(/^\.\//, '');
  const re = globToRegExp(g.includes('/') ? g : `**/${g}`);
  return files.some((f) => re.test(f));
}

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
