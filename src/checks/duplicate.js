import { finding } from '../context.js';
import { normalise } from '../text.js';

function lcsRatio(a, b) {
  let prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = [0];
    for (let j = 1; j <= b.length; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    prev = cur;
  }
  return (2 * prev[b.length]) / (a.length + b.length);
}

/** duplicate: near-identical instruction lines in different files (info). */
export function checkDuplicates(ctx) {
  const cand = [];
  for (const src of ctx.sources) {
    if (src.kind === 'codex-memory') continue;
    for (let i = src.bodyStart; i < src.lines.length; i++) {
      const raw = src.lines[i];
      if (src.fence[i] || /^\s*(#|\||>|<!--|-{3,}|={3,})/.test(raw)) continue;
      const norm = normalise(raw);
      const tokens = norm.split(' ');
      if (tokens.length < 5 || norm.length < 30) continue;
      if (/^@\S+$/.test(norm)) continue;
      cand.push({ src, line: i + 1, norm, tokens, raw: raw.trim() });
    }
  }
  const MAX = 20000;
  const capped = cand.slice(0, MAX);
  if (cand.length > MAX) ctx.notes.push(`duplicate check looked at the first ${MAX} of ${cand.length} candidate lines`);
  const parent = capped.map((_, i) => i);
  const find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  const union = (a, b) => {
    parent[find(a)] = find(b);
  };
  // exact (normalised) matches
  const exact = new Map();
  capped.forEach((c, i) => {
    if (exact.has(c.norm)) union(i, exact.get(c.norm));
    else exact.set(c.norm, i);
  });
  // near matches: only compare lines that share rare tokens (document frequency <= RARE).
  const RARE = 30;
  const uniq = [...exact.values()];
  const df = new Map();
  for (const i of uniq) for (const t of new Set(capped[i].tokens)) df.set(t, (df.get(t) || 0) + 1);
  const postings = new Map();
  for (const i of uniq) {
    for (const t of new Set(capped[i].tokens)) {
      if (df.get(t) <= RARE) {
        if (!postings.has(t)) postings.set(t, []);
        postings.get(t).push(i);
      }
    }
  }
  for (const i of uniq) {
    const a = capped[i];
    const rare = [...new Set(a.tokens)].filter((t) => df.get(t) <= RARE);
    const shared = new Map();
    for (const t of rare) for (const j of postings.get(t)) if (j > i) shared.set(j, (shared.get(j) || 0) + 1);
    for (const [j, n] of shared) {
      const b = capped[j];
      if (a.src === b.src) continue;
      if (n < Math.min(2, rare.length)) continue;
      const la = a.tokens.length;
      const lb = b.tokens.length;
      if (Math.min(la, lb) / Math.max(la, lb) < ctx.config.duplicateThreshold - 0.1) continue;
      if (lcsRatio(a.tokens, b.tokens) >= ctx.config.duplicateThreshold) union(i, j);
    }
  }
  const clusters = new Map();
  capped.forEach((c, i) => {
    const r = find(i);
    if (!clusters.has(r)) clusters.set(r, []);
    clusters.get(r).push(c);
  });
  const out = [];
  for (const members of clusters.values()) {
    if (new Set(members.map((m) => m.src)).size < 2) continue;
    members.sort((a, b) => (a.src.display === b.src.display ? a.line - b.line : a.src.display < b.src.display ? -1 : 1));
    const [first, ...rest] = members;
    const snippet = first.raw.length > 70 ? `${first.raw.slice(0, 67)}...` : first.raw;
    out.push(finding('duplicate', 'info', first.src, first.line,
      `"${snippet}" also appears in ${rest.map((m) => `${m.src.display}:${m.line}`).join(', ')}`,
      'Keep it in one file and import or link it from the others (for example `@AGENTS.md` from CLAUDE.md).',
      rest.map((m) => ({ file: m.src.display, line: m.line }))));
  }
  return out;
}
