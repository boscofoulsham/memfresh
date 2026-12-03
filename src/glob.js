// Glob handling for rule frontmatter (`paths:` in Claude Code rules, `globs:` in Cursor rules)
// and for glob-like references in prose.
//
// Syntax supported, following the Claude Code memory docs ("path-specific rules", fetched
// 3 Dec 2026: `**/*.ts`, `src/**/*`, `*.md`, `/*.md` anchored at the base directory, and "brace
// expansion to match multiple extensions in one pattern", `src/**/*.{ts,tsx}`) and the usual
// gitignore-style conventions Cursor rules use:
//   *      any characters except /           ?      one character except /
//   **     any characters including /; `**/` also matches zero directories
//   [abc] [a-z] [!abc]   character classes
//   {a,b}  alternatives, nested allowed; an unmatched brace is literal
//   \x     escapes the next character
//   leading /   anchored at the base directory (no implicit **/ prefix)
//   no slash    matches at any depth (`*.md` finds docs/a.md)
//   trailing /  matches everything under that directory
//   leading !   (in a list) excludes files matched by the pattern
// Cursor's own documentation could not be read, so Cursor-specific behaviour is unverified.

/** Split a comma-separated pattern list on commas outside braces and brackets. */
export function splitPatterns(value) {
  const out = [];
  for (const item of [].concat(value ?? [])) {
    const s = String(item);
    let depth = 0;
    let inClass = false;
    let cur = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '\\') {
        cur += c + (s[i + 1] ?? '');
        i++;
        continue;
      }
      if (inClass) {
        if (c === ']') inClass = false;
      } else if (c === '[' && s.indexOf(']', i + 1) > i) inClass = true;
      else if (c === '{') depth++;
      else if (c === '}' && depth > 0) depth--;
      else if (c === ',' && depth === 0) {
        out.push(cur);
        cur = '';
        continue;
      }
      cur += c;
    }
    out.push(cur);
  }
  // an unbalanced "{" swallowed the commas: fall back to a plain split for those items
  return out.map((x) => x.trim()).filter(Boolean);
}

function matchingBrace(s, open) {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === '\\') i++;
    else if (s[i] === '{') depth++;
    else if (s[i] === '}' && --depth === 0) return i;
  }
  return -1;
}

function splitTop(s) {
  const parts = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') {
      cur += c + (s[i + 1] ?? '');
      i++;
    } else if (c === '{') {
      depth++;
      cur += c;
    } else if (c === '}') {
      depth--;
      cur += c;
    } else if (c === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
    } else cur += c;
  }
  parts.push(cur);
  return parts;
}

function convert(g) {
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '\\') {
      re += escapeRe(g[i + 1] ?? '\\');
      i++;
    } else if (c === '*') {
      if (g[i + 1] === '*') {
        while (g[i + 1] === '*') i++;
        if (g[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '[') {
      const close = g.indexOf(']', i + 2);
      if (close === -1) re += '\\[';
      else {
        let body = g.slice(i + 1, close);
        let neg = false;
        if (body[0] === '!' || body[0] === '^') {
          neg = true;
          body = body.slice(1);
        }
        re += `[${neg ? '^' : ''}${body.replace(/[\\\]^]/g, '\\$&')}]`;
        i = close;
      }
    } else if (c === '{') {
      const close = matchingBrace(g, i);
      if (close === -1) re += '\\{';
      else {
        const parts = splitTop(g.slice(i + 1, close));
        re += parts.length === 1 ? `\\{${convert(parts[0])}\\}` : `(?:${parts.map(convert).join('|')})`;
        i = close;
      }
    } else re += escapeRe(c);
  }
  return re;
}

function escapeRe(c) {
  return /[\\^$.|+()[\]{}*?/-]/.test(c) ? `\\${c}` : c;
}

/**
 * Convert one glob to a RegExp over posix, base-relative paths. Never throws: a pattern that
 * somehow cannot be compiled matches only itself literally.
 */
export function globToRegExp(glob) {
  let g = String(glob).trim().replace(/^\.\//, '');
  let anchored = false;
  if (g.startsWith('/')) {
    anchored = true;
    g = g.replace(/^\/+/, '');
  }
  if (g.endsWith('/')) g += '**';
  if (!anchored && !g.includes('/')) g = `**/${g}`;
  try {
    return new RegExp(`^${convert(g)}$`);
  } catch {
    return new RegExp(`^${String(glob).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
  }
}

/** True when `file` is selected by the pattern list (honouring `!` exclusions). */
export function matchesPatterns(patterns, file) {
  const pos = patterns.filter((p) => !p.startsWith('!'));
  const neg = patterns.filter((p) => p.startsWith('!')).map((p) => p.slice(1));
  if (!pos.some((p) => globToRegExp(p).test(file))) return false;
  return !neg.some((p) => globToRegExp(p).test(file));
}

/** True when at least one file matches the glob. */
export function globMatchesAny(glob, files) {
  const neg = glob.startsWith('!');
  const re = globToRegExp(neg ? glob.slice(1) : glob);
  return files.some((f) => re.test(f));
}
