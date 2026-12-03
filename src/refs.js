import { blankSpans, codeSpans } from './text.js';
import { KNOWN_EXT, PRODUCT_NAMES, extOf } from './util.js';

// Line-level guards. Guard words are tested against the line with code spans blanked,
// so a path like `docs/examples/x.md` does not suppress itself.
const EXAMPLE_RE = /(\be\.g\.|\bi\.e\.|\bexamples?\b|\bfor instance\b|\bsuch as\b|\bsample\b|\bplaceholders?\b)/i;
// `touch` is the shell command only when a path follows it (or a code span, blanked to spaces):
// "the module most people touch: `x`" and "a PR that touches ..." are English.
const CREATE_RE = /\b(creates?|creating|generates?|generated|outputs? (?:to|in|into)|writes? to|written to|will be (?:created|written|generated)|new file|mkdir|touch(?=\s+(?:-\w+\s+)*[\w.~$-]*(?:\/|\.\w)|\s{2})|saves? (?:to|in)|emits?|produces?|gitignored?|ignored?)\b/i;
const NEG_CMD_RE = /\b(never|don'?t|do not|avoid|instead of|deprecated|removed|no longer|replaced|obsolete)\b/i;
// For path mentions the net is wider: "there is no `package.json`", "without `x`", "doesn't exist".
const NEG_RE = /\b(never|don'?t|do not|avoid|instead of|deprecated|removed|no longer|replaced|obsolete|there (?:is|are) no|no|without|not (?:a|an|any|have|use|using|needed|required)|(?:does|did|do|is|are)n'?t|isn'?t|lacks?)\b/i;

/** Inline `<!-- memfresh-ignore ... -->` comments are instructions to memfresh, not content. */
export const stripDirectives = (line) => line.replace(/<!--\s*memfresh-ignore[^>]*-->/g, ' ');

// A line that talks about the past ("renamed from `x`", "was in `x` before the split", "formerly
// `x`", "in 2024"): its paths are history, not claims about the present.
// A bare year counts only after a preposition of time ("in 2024", "until 2024", "before 2024-05"):
// "Since the 2024 rewrite, auth lives in `x`" is still a present-tense claim.
const HISTORY_RE = /\b(moved|renamed|migrated|formerly|previously|used to|was|were|split|merged|old|older|legacy|dropped|retired|gone|deleted|became|superseded|in favou?r of|(?:in|until|till|before|during|by|as of|back in|up to)\s+(?:19|20)\d\d)\b/i;
export const lineIsHistory = (line) => HISTORY_RE.test(blankSpans(stripDirectives(line)));

export function lineIsGuarded(line) {
  const t = blankSpans(stripDirectives(line));
  return EXAMPLE_RE.test(t) || CREATE_RE.test(t) || NEG_RE.test(t);
}

export const COMMON_DIRS = new Set([
  'src', 'lib', 'app', 'apps', 'packages', 'docs', 'doc', 'test', 'tests', 'spec', 'scripts', 'bin',
  'config', 'configs', 'public', 'assets', 'static', 'components', 'pages', 'server', 'client', 'cmd',
  'internal', 'pkg', 'crates', 'examples', 'example', 'tools', 'utils', 'services', 'modules',
  'migrations', '.github', '.vscode', '.cursor', '.claude', '.husky',
]);

const TLDS = new Set(['com', 'org', 'io', 'net', 'dev', 'app', 'co', 'uk', 'ai', 'sh', 'so', 'me', 'edu', 'gov', 'info', 'xyz']);
const SLASH_WORDS = new Set(['and/or', 'client/server', 'input/output', 'read/write', 'yes/no', 'true/false', 'on/off', 'pass/fail', 'i/o', 'either/or', 'he/she', 'tcp/ip', 'ci/cd', 'w/o', 'n/a', 'ui/ux', 'frontend/backend', 'front/back']);

/**
 * Turn raw text into a path candidate, or null if it is not obviously a path.
 * @returns {{ path: string, isDir: boolean, isGlob: boolean, explicitRel: boolean } | null}
 */
export function pathCandidate(raw, { fromCodeSpan }) {
  let t = raw.trim();
  if (!t || /\s/.test(t)) return null;
  t = t.replace(/[.,;:!?]+$/, '');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t) || /^(mailto|tel|data):/i.test(t)) return null;
  if (/^[-$~@/#<>|&=!%^]/.test(t) && !t.startsWith('!')) return null;
  if (t.startsWith('!')) return null;
  if (/[<>|;$=(),`"']/.test(t) && !/[{}]/.test(t)) return null;
  if (/\.\.\.|…|\$\{/.test(t)) return null;
  // template placeholders such as YYYY-MM-DD-slug.md, NNNN-title.md, XXX
  // (also runs such as YYYYMMDD, YYYYMMDDHHMMSS and YYYYMMDDA-name.ts)
  if (/(^|[-_/.])(?:YYYY|MM|DD|HH|SS|NNN+|XXX+|TIMESTAMP|UUID)+[A-Za-z]?(?=[-_/.]|$)/.test(t)) return null;
  t = t.replace(/(?::\d+(?::\d+)?|#L?\d+(?:-L?\d+)?)$/, '');
  if (/^\d+(\.\d+)*$/.test(t) || /^\d+\/\d+$/.test(t)) return null;
  const explicitRel = /^\.{1,2}\//.test(t);
  const isDir = t.endsWith('/');
  const bare = t.replace(/^\.\//, '').replace(/\/+$/, '');
  if (!bare || bare === '.' || bare === '..') return null;
  if (SLASH_WORDS.has(bare.toLowerCase()) || PRODUCT_NAMES.has(bare.toLowerCase())) return null;
  const isGlob = /[*?[{]/.test(bare);
  if (/^[[{]/.test(bare) || (isGlob && /[[]/.test(bare))) return null;
  const segs = bare.split('/');
  const last = segs[segs.length - 1];
  const first = segs[0];
  const ext = extOf(last);
  if (segs.length > 1 && first.includes('.') && !first.startsWith('.') && TLDS.has(first.split('.').pop().toLowerCase())) return null;
  if (!segs.every((s) => /^[\p{L}\p{N}_.@+{},*?-]+$/u.test(s))) return null;
  const hasKnownExt = KNOWN_EXT.has(ext);
  if (segs.length === 1) {
    if (isGlob) return hasKnownExt ? { path: bare, isDir: false, isGlob: true, explicitRel } : null;
    if (isDir) return fromCodeSpan ? { path: bare, isDir: true, isGlob, explicitRel } : null;
    if (!hasKnownExt || !fromCodeSpan) return null;
    return { path: bare, isDir: false, isGlob, explicitRel };
  }
  // multi-segment
  if (!fromCodeSpan && !explicitRel && !hasKnownExt) return null;
  return { path: bare, isDir, isGlob, explicitRel };
}

/**
 * Scan prose + code spans (not fenced blocks) for path references.
 * @returns {{ raw: string, cand: NonNullable<ReturnType<typeof pathCandidate>>, line: number }[]}
 */
export function scanPaths(src) {
  const out = [];
  for (let i = src.bodyStart; i < src.lines.length; i++) {
    if (src.fence[i]) continue;
    const line = stripDirectives(src.lines[i]);
    if (lineIsGuarded(line)) continue;
    const history = lineIsHistory(line);
    const seen = new Set();
    const push = (raw, fromCodeSpan) => {
      const cand = pathCandidate(raw, { fromCodeSpan });
      if (cand && !seen.has(cand.path + (cand.isDir ? '/' : ''))) {
        seen.add(cand.path + (cand.isDir ? '/' : ''));
        out.push({ raw, cand, line: i + 1, history });
      }
    };
    for (const s of codeSpans(line)) push(s.text, true);
    let rest = blankSpans(line);
    // markdown link destinations
    rest = rest.replace(/\]\(([^)\s]+)\)/g, (_m, dest) => {
      if (!/^(https?:|mailto:|#)/i.test(dest)) push(dest.replace(/#.*$/, '').replace(/\?.*$/, ''), true);
      return ' ';
    });
    for (const tok of rest.split(/\s+/)) {
      const t = tok.replace(/^[([{"']+/, '').replace(/[)\]}"',;:]+$/, '');
      if (t.includes('/') || /^\.\.?\//.test(t)) push(t, false);
    }
  }
  return out;
}

// ---------------------------------------------------------------- commands
const NPM_RUN = /^(npm|pnpm|yarn|bun)\s+(?:run|run-script)\s+(.*)$/;
const NO_VERIFY_FLAG = /^(-w|--workspace|--workspaces|-ws|--prefix|-C|--filter|-F|--cwd|--dir|-r|--recursive)(=|$)/;

// https://pnpm.io/cli/add etc.; commands that are NOT package.json scripts. Anything not listed is
// treated as a script name for `pnpm X` / `yarn X`.
const PNPM_BUILTINS = new Set('add audit bin config create dedupe deploy dlx doctor env exec fetch i import init install install-test it licenses link list ln ls outdated pack patch patch-commit patch-remove prune publish rebuild recursive remove rm root run self-update server setup store uninstall unlink up update why view help -v --version -h'.split(' '));
const YARN_BUILTINS = new Set('add audit autoclean bin cache check config constraints create dedupe dlx exec explain generate-lock-entry global help import info init install licenses link list login logout node npm outdated owner pack patch patch-commit plugin policies publish rebuild remove run search set stage tag team unlink unplug up upgrade upgrade-interactive version versions why workspace workspaces -v --version -h --help'.split(' '));

const cleanName = (s) => s.replace(/[.,;:)`'"]+$/, '');
const validScript = (s) => /^[A-Za-z0-9][A-Za-z0-9_:.-]*$/.test(s) && !/^(x|name|script|task|cmd|command|foo|bar)$/i.test(s) && !s.includes('*');

/** Parse one shell-ish segment into a command reference, or null. */
function segmentCommand(seg) {
  let s = seg.trim().replace(/^[$>]\s+/, '');
  for (;;) {
    const n = s.replace(/^(?:sudo|time|command|env)\s+/, '').replace(/^[A-Za-z_][A-Za-z0-9_]*=\S+\s+/, '');
    if (n === s) break;
    s = n;
  }
  let m = NPM_RUN.exec(s);
  if (m) {
    for (const tok of m[2].split(/\s+/)) {
      if (!tok) continue;
      if (tok.startsWith('-')) {
        if (NO_VERIFY_FLAG.test(tok)) return null;
        continue;
      }
      const name = cleanName(tok);
      if (!validScript(name) || /\.\w{1,4}$/.test(name) && m[1] === 'bun') return null;
      if (m[1] === 'bun' && /[/]/.test(name)) return null;
      return { tool: m[1], kind: 'script', name, runForm: m[1] === 'yarn' };
    }
    return null;
  }
  // `(?=\s|$)`, not `\b`: `\b` also matches before `:` and `-`, which made `pnpm test:unit` and
  // `pnpm test-ci` look like plain `pnpm test`.
  m = /^(npm|pnpm|yarn)\s+(test|t)(?=\s|$|[.,)]+$)/.exec(s);
  if (m) return { tool: m[1], kind: 'script', name: 'test' };
  m = /^(pnpm|yarn)\s+([^\s]+)/.exec(s);
  if (m && !m[2].startsWith('-')) {
    const name = cleanName(m[2]);
    const builtins = m[1] === 'pnpm' ? PNPM_BUILTINS : YARN_BUILTINS;
    // bare form: pnpm/yarn fall back to running a dependency's binary when no script has this name
    if (!builtins.has(name) && validScript(name) && !/\.\w{1,4}$/.test(name)) return { tool: m[1], kind: 'script', name, bare: true };
    return null;
  }
  m = /^make\s+(.*)$/.exec(s);
  if (m) {
    const toks = m[1].split(/\s+/).filter(Boolean);
    if (toks.some((t) => /^(-C|-f|--directory|--file|-j\d*|-k|-s|-n)/.test(t) && /^-(C|f|-directory|-file)/.test(t))) return null;
    const goal = toks.find((t) => !t.startsWith('-'));
    if (goal && /^[A-Za-z0-9_.-]+$/.test(cleanName(goal)) && !/^[A-Z_]+=/.test(goal)) return { tool: 'make', kind: 'target', name: cleanName(goal) };
    return null;
  }
  m = /^just\s+(.*)$/.exec(s);
  if (m) {
    const toks = m[1].split(/\s+/).filter(Boolean);
    if (toks[0] && !toks[0].startsWith('-') && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(cleanName(toks[0])) && !toks[0].includes('=')) {
      if (toks.some((t) => /^(-f|--justfile|-d|--working-directory)/.test(t))) return null;
      return { tool: 'just', kind: 'recipe', name: cleanName(toks[0]) };
    }
  }
  return null;
}

/** Split a code string on shell separators, tracking `cd <dir>`. */
export function commandsInCode(text) {
  const out = [];
  let cwd = null;
  for (const seg of text.split(/&&|\|\||;|\|/)) {
    const cd = /^\s*(?:[$>]\s+)?cd\s+(\S+)/.exec(seg);
    if (cd) {
      cwd = cd[1].replace(/^\.\//, '').replace(/\/$/, '');
      continue;
    }
    const c = segmentCommand(seg);
    if (c) out.push({ ...c, cwd });
  }
  return out;
}

/**
 * Find script/target references in code spans, fenced blocks and (for `<tool> run X` only) prose.
 * @returns {{ tool: string, kind: string, name: string, cwd: string|null, line: number }[]}
 */
export function scanCommands(src) {
  const out = [];
  for (let i = src.bodyStart; i < src.lines.length; i++) {
    const line = stripDirectives(src.lines[i]);
    if (EXAMPLE_RE.test(blankSpans(line)) && !src.fence[i]) continue;
    if (NEG_CMD_RE.test(blankSpans(line)) && !src.fence[i]) continue;
    if (src.fence[i]) {
      if (/^ {0,3}[`~]{3,}/.test(line) || EXAMPLE_RE.test(line)) continue;
      for (const c of commandsInCode(line)) out.push({ ...c, line: i + 1 });
      continue;
    }
    for (const s of codeSpans(line)) {
      for (const c of commandsInCode(s.text)) out.push({ ...c, line: i + 1 });
    }
    const prose = blankSpans(line);
    const re = /\b((?:npm|pnpm|yarn|bun)\s+(?:run|run-script)\s+[^\s]+)/g;
    let m;
    while ((m = re.exec(prose))) {
      for (const c of commandsInCode(m[1])) out.push({ ...c, line: i + 1 });
    }
  }
  return out;
}

export function parseMakeTargets(text) {
  const targets = new Set();
  const patterns = [];
  let hasInclude = false;
  for (const line of text.split(/\r?\n/)) {
    // `$(LOCALBIN):` (Kubebuilder, Operator SDK) is an ordinary rule whose target is a path held in
    // a variable, not an include. Other leading `$(...)` lines, eval and foreach can define targets.
    const varRule = /^\$[({][\w.-]+[)}][^:=]*:(?![=:])/.test(line);
    if (/^-?include\s/.test(line) || (/^\$[({]/.test(line) && !varRule) || /\$\((eval|foreach)\b/.test(line)) hasInclude = true;
    if (/^\s/.test(line) || line.startsWith('#')) continue;
    const m = /^\.PHONY\s*:\s*(.*)$/.exec(line) || /^([^\s#:=][^:=]*?)\s*:(?![=:])/.exec(line);
    if (m) {
      for (const t of m[1].split(/\s+/)) {
        if (!t) continue;
        if (t.includes('%')) patterns.push(new RegExp(`^${t.split('%').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+')}$`));
        else if (!t.includes('$')) targets.add(t);
      }
    }
  }
  return { targets, patterns, hasInclude };
}

export function parseJustRecipes(text) {
  const recipes = new Set();
  let hasImport = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^(import|mod)\s/.test(line)) hasImport = true;
    if (/^\s/.test(line) || line.startsWith('#')) continue;
    const m = /^(?:@|\[[^\]]*\]\s*)?([A-Za-z_][\w-]*)(?:\s+[^:]*?)?:(?!=)/.exec(line);
    if (m && !/^(?:@|\[[^\]]*\]\s*)?[A-Za-z_][\w-]*\s*=/.test(line)) recipes.add(m[1]);
    const a = /^alias\s+([\w-]+)\s*:=/.exec(line);
    if (a) recipes.add(a[1]);
  }
  return { recipes, hasImport };
}
