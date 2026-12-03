// Small Markdown-ish helpers. No dependencies.

export function splitLines(text) {
  return text.split(/\r?\n/);
}

/**
 * Parse a leading `---` frontmatter block with simple `key: value` and
 * `- item` list support. Not a YAML parser; enough for Cursor .mdc
 * (description, globs, alwaysApply) and Claude Code rules (paths).
 * Formats: https://cursor.com/docs/rules (could not be fetched here, see README Limits)
 * and https://code.claude.com/docs/en/memory#organize-rules-with-claude-rules
 * @param {string[]} lines
 * @returns {{ bodyStart: number, data: Record<string, any>, keyLines: Record<string, number> }}
 */
export function parseFrontmatter(lines) {
  const none = { bodyStart: 0, data: {}, keyLines: {} };
  if (lines.length < 2 || lines[0].trim() !== '---') return none;
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      end = i;
      break;
    }
  }
  if (end === -1) return none;
  const data = {};
  const keyLines = {};
  let current = null;
  for (let i = 1; i < end; i++) {
    const line = lines[i];
    const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (kv) {
      current = kv[1];
      keyLines[current] = i + 1;
      const v = kv[2].trim();
      if (v === '') data[current] = [];
      else if (v.startsWith('[') && v.endsWith(']')) {
        data[current] = splitFlow(v.slice(1, -1)).map((s) => unquote(s.trim())).filter(Boolean);
      } else data[current] = unquote(v);
      continue;
    }
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item && current) {
      if (!Array.isArray(data[current])) data[current] = data[current] ? [data[current]] : [];
      data[current].push(unquote(item[1].trim()));
    }
  }
  return { bodyStart: end + 1, data, keyLines };
}

/** Split a YAML flow sequence body on commas outside quotes, braces and brackets. */
function splitFlow(body) {
  const out = [];
  let cur = '';
  let quote = null;
  let depth = 0;
  for (const c of body) {
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '{' || c === '[') depth++;
    else if ((c === '}' || c === ']') && depth > 0) depth--;
    else if (c === ',' && depth === 0) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += c;
  }
  out.push(cur);
  return out;
}

function unquote(s) {
  if (s.length >= 2 && (s[0] === '"' || s[0] === "'") && s[s.length - 1] === s[0]) return s.slice(1, -1);
  return s;
}

/**
 * Mark which lines are inside fenced code blocks (including the fence lines).
 * @param {string[]} lines
 * @param {number} from first line index to consider (after frontmatter)
 * @returns {boolean[]}
 */
export function fenceMap(lines, from = 0) {
  const map = new Array(lines.length).fill(false);
  let open = null;
  for (let i = from; i < lines.length; i++) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(lines[i]);
    if (open) {
      map[i] = true;
      if (m && m[1][0] === open.ch && m[1].length >= open.len && /^ {0,3}[`~]+\s*$/.test(lines[i])) open = null;
    } else if (m) {
      open = { ch: m[1][0], len: m[1].length };
      map[i] = true;
    }
  }
  return map;
}

/**
 * Find inline code spans on one line.
 * @param {string} line
 * @returns {{ text: string, start: number, end: number }[]}
 */
export function codeSpans(line) {
  const spans = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] !== '`') {
      i++;
      continue;
    }
    let j = i;
    while (j < line.length && line[j] === '`') j++;
    const run = j - i;
    let k = j;
    let found = -1;
    while (k < line.length) {
      if (line[k] === '`') {
        let e = k;
        while (e < line.length && line[e] === '`') e++;
        if (e - k === run) {
          found = k;
          break;
        }
        k = e;
      } else k++;
    }
    if (found === -1) {
      i = j;
      continue;
    }
    spans.push({ text: line.slice(j, found).trim(), start: i, end: found + run });
    i = found + run;
  }
  return spans;
}

/** Replace code spans with spaces (same length) so offsets stay valid. */
export function blankSpans(line) {
  const spans = codeSpans(line);
  if (!spans.length) return line;
  let out = '';
  let last = 0;
  for (const s of spans) {
    out += line.slice(last, s.start) + ' '.repeat(s.end - s.start);
    last = s.end;
  }
  return out + line.slice(last);
}

/** Normalise an instruction line for comparison. */
export function normalise(line) {
  return line
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
    .replace(/[*_`]/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .toLowerCase()
    .replace(/[^a-z0-9@./:\s-]/g, ' ')
    .replace(/[.:]+(?=\s|$)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Inline ignore directives, all optionally followed by check ids (no ids = every check):
 *   <!-- memfresh-ignore [ids] -->            this line; and the next line too when the comment
 *                                              stands alone on its line
 *   <!-- memfresh-ignore-next-line [ids] -->  the next line
 *   <!-- memfresh-ignore-file [ids] -->       every line of the file
 * The returned Map is line number -> Set of ids (null = all). `map.fileIds` is the file-wide entry:
 * undefined (none), null (all checks) or a Set of ids.
 */
export function ignoreDirectives(lines, fence = []) {
  /** @type {Map<number, Set<string> | null> & { fileIds?: Set<string> | null }} */
  const map = new Map();
  const add = (line, ids) => {
    const prev = map.get(line);
    if (prev === null) return;
    if (!ids) map.set(line, null);
    else map.set(line, new Set([...(prev ?? []), ...ids]));
  };
  map.mentioned = new Set();
  lines.forEach((l, i) => {
    // a directive shown inside a code fence is an example, not an instruction
    if (fence[i]) return;
    const re = /<!--\s*memfresh-ignore(-next-line|-file)?\s*([\w,\s-]*?)\s*-->/g;
    let m;
    while ((m = re.exec(l))) {
      const ids = m[2] ? m[2].split(/[\s,]+/).filter(Boolean) : null;
      for (const id of ids || []) map.mentioned.add(id);
      if (m[1] === '-file') {
        if (map.fileIds === null) continue;
        map.fileIds = ids ? new Set([...(map.fileIds ?? []), ...ids]) : null;
      } else if (m[1]) add(i + 2, ids);
      else {
        add(i + 1, ids);
        if (l.trim() === m[0]) add(i + 2, ids);
      }
    }
  });
  return map;
}
