// Load limits. Every default here is tied to an official page; anything that
// could not be confirmed has NO default (null) and is opt-in via --limit.

export const LIMITS = {
  // https://code.claude.com/docs/en/memory#how-it-works (fetched 2026-12-03):
  // "the first 200 lines or 25KB of MEMORY.md, whichever comes first, load at session start".
  // The page says "25KB" without defining KB vs KiB; we use 25*1024 (the larger reading) so we
  // never claim truncation that might not happen.
  'claude.memory.lines': { value: 200, doc: 'https://code.claude.com/docs/en/memory#how-it-works' },
  'claude.memory.bytes': { value: 25 * 1024, doc: 'https://code.claude.com/docs/en/memory#how-it-works', note: 'docs say "25KB"; unit assumed KiB' },
  // Same page: "Claude Code skips a file over 4 MiB and loads none of it."
  'claude.file.bytes': { value: 4 * 1024 * 1024, doc: 'https://code.claude.com/docs/en/memory#how-it-works' },
  // Same page: "target under 200 lines per CLAUDE.md file" (a recommendation, not a load limit).
  'claude.file.recommended-lines': { value: 200, doc: 'https://code.claude.com/docs/en/memory#write-effective-instructions' },
  // Same page, troubleshooting: on-demand files (subdirectory CLAUDE.md, rules) are cut at
  // 40,000 characters with a 200K context window (150,000-200,000 on 1M-context models).
  'claude.ondemand.chars': { value: 40000, doc: 'https://code.claude.com/docs/en/memory#claude-ignores-the-end-of-my-subdirectory-claude-md', note: 'applies to 200K-context sessions' },
  // https://developers.openai.com/codex/guides/agents-md (redirects to learn.chatgpt.com, fetched 2026-12-03):
  // project_doc_max_bytes default 32 KiB; combined size of the AGENTS.md chain.
  'codex.agents.bytes': { value: 32 * 1024, doc: 'https://developers.openai.com/codex/guides/agents-md' },
  // Unconfirmed from the tool's own docs: no default. Opt in with --limit cursor.rule.lines=N.
  'cursor.rule.lines': { value: null, doc: null, note: 'unverified: Cursor docs could not be fetched' },
  'file.lines': { value: null, doc: null, note: 'generic per-file line limit, opt-in' },
  'file.bytes': { value: null, doc: null, note: 'generic per-file byte limit, opt-in' },
};

/** @param {Record<string, number>} overrides */
export function resolveLimits(overrides = {}) {
  const out = {};
  for (const [k, v] of Object.entries(LIMITS)) out[k] = v.value;
  for (const [k, v] of Object.entries(overrides)) {
    if (!(k in LIMITS)) throw new UserError(`unknown limit "${k}". Known: ${Object.keys(LIMITS).join(', ')}`);
    out[k] = v;
  }
  return out;
}

export class UserError extends Error {}

/** Parse repeated `--limit key=value` flags (value `off` disables). */
export function parseLimitFlags(list = []) {
  const o = {};
  for (const item of list) {
    const m = /^([\w.-]+)=(\d+|off)$/.exec(item);
    if (!m) throw new UserError(`bad --limit "${item}"; expected key=number or key=off`);
    o[m[1]] = m[2] === 'off' ? null : Number(m[2]);
  }
  return o;
}
