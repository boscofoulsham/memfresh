import fs from 'node:fs';
import path from 'node:path';
import { blankSpans, codeSpans } from '../text.js';
import { finding } from '../context.js';
import { splitPatterns } from '../glob.js';
import { exists, posix } from '../util.js';

// High precision over recall. Each detector extracts "claims" from instruction lines; claims only
// conflict when they share a topic key: same directory group, same rule scope (globs/paths
// frontmatter), and same qualifier (language/ecosystem words, scope words, a path in backticks).

const NEG = String.raw`(?:not|never|no|than|over|instead of|rather than|don'?t use|do not use|don'?t|do not|avoid|stop using|without)`;
const PM_LIST = ['npm', 'pnpm', 'yarn', 'bun'];
const SCOPE_WORDS = /\b(frontend|front-end|backend|back-end|api|server|client|web|ui|e2e|end-to-end|integration|unit|mobile|cli|docs|legacy)\b/gi;
const LANG_WORDS = /\b(python|javascript|typescript|js|ts|rust|go|golang|java|kotlin|swift|ruby|php|css|html|c\+\+|c#)\b/gi;
// "go" is also a verb ("where things go"): only the capitalised language name counts.
const isGoVerb = (m, plain) => m[1] === 'go' || (m[1] === 'Go' && /^\s+(?:to|through|back|ahead|here|there|into|over|on|and|for)\b/i.test(plain.slice(m.index + 2)));
const SKIP_CONTEXT = /\b(migrat\w*|switch\w*|moving|used to|previously|formerly|deprecated|no longer|dropp\w*|eol|end of life|legacy|was|were)\b/i;

// File kinds and tools that make a rule specific to some files ("Makefiles use tabs", "YAML uses 2
// spaces", "SQL keywords are upper case"). A rule that names one is scoped and never contradicts a
// general rule.
const KIND_WORDS = /\b(makefiles?|gnumakefiles?|dockerfiles?|yaml|yml|toml|json|jsonc|markdown|sql|shell|bash|zsh|sh|ini|xml|csv|proto|protobuf|graphql|terraform|hcl|nix|lua|cmake|gradle|ruby|erb|haml|scss|sass|svelte|vue|jsx|tsx|mdx|rst|tex|html)\b/gi;
const PURPOSE_AFTER = /^\s+(?:parsing|parsers?|serialis\w*|serializ\w*|encoding|decoding|handling|responses?|payloads?|requests?|bodies|body|data|output|input)\b/i;
// Words that, in "The X uses Y", name the whole project rather than a part of it.
const GENERIC_SUBJECT = new Set(['project', 'repo', 'repository', 'codebase', 'code', 'tests', 'test', 'suite', 'monorepo', 'workspace', 'app', 'application', 'package', 'library', 'lib', 'source', 'team', 'we', 'it', 'this', 'that', 'default', 'rule', 'rules', 'build', 'ci', 'style', 'formatter', 'linter', 'repo’s']);
const SUBJECT_NOUN = '(?:app|apps|package|packages|service|services|worker|workers|module|modules|crate|crates|library|plugin|extension|site|backend|frontend|dashboard|server|client|cli|sdk|api|lambda|function)';

/** Qualifier text for a line: languages, file kinds, scope words, named packages and paths, sorted. */
function qualifierOf(line) {
  const words = new Set();
  const plain = blankSpans(line).replace(/\b[\w-]+\.js\b/gi, ' ');
  for (const m of plain.matchAll(LANG_WORDS)) if (!isGoVerb(m, plain)) words.add(m[1].toLowerCase().replace('golang', 'go').replace(/^js$/, 'javascript').replace(/^ts$/, 'typescript'));
  for (const m of plain.matchAll(SCOPE_WORDS)) words.add(m[1].toLowerCase());
  for (const m of plain.matchAll(KIND_WORDS)) {
    // "Always use Gson for JSON parsing": a purpose ("for <kind> parsing"), not a rule about JSON files
    if (/\bfor\s+(?:the\s+)?$/i.test(plain.slice(0, m.index)) && PURPOSE_AFTER.test(plain.slice(m.index + m[0].length))) continue;
    words.add(`kind:${m[1].toLowerCase().replace(/^(gnu)?makefiles?$/, 'makefile').replace(/^yml$/, 'yaml').replace(/s$/, '')}`);
  }
  const spans = codeSpans(line);
  for (const s of spans) {
    const t = s.text.trim();
    if (/^[\w.@-]+\/[\w./*@-]*$/.test(t)) {
      // an example after a colon or "e.g." says where something lives; it does not scope the rule
      if (!/(?::|e\.g\.|for example|such as|see|like)\s*$/i.test(line.slice(0, s.start))) words.add(`path:${t}`);
    }
    // a bare file name or extension: `Makefile`, `Dockerfile`, `*.sql`, `.yml`
    else if (/^(?:makefile|dockerfile|gnumakefile|justfile)$/i.test(t)) words.add(`kind:${t.toLowerCase()}`.replace('gnumakefile', 'makefile'));
    else if (/^\*?\.[a-z0-9]{1,6}$/i.test(t)) words.add(`kind:${t.replace(/^\*?\./, '').toLowerCase()}`);
    // inside a command: `pnpm -F @acme/worker test`, `yarn workspace web test`, `cd apps/web && ...`
    for (const m of t.matchAll(/(?:^|\s)(?:-F|--filter|-w|--workspace|--prefix|-C|--cwd|--dir|workspace|cd)[\s=]+(?:\.\/)?([@\w./-]+)/g)) {
      if (m[1] && m[1] !== '.' && m[1] !== '..') words.add(`pkg:${m[1].replace(/\/+$/, '')}`);
    }
    for (const m of t.matchAll(/(?:^|\s)(@[\w-]+\/[\w-]+)(?=\s|$)/g)) words.add(`pkg:${m[1]}`);
  }
  // prose subject naming a part of the project: "The worker uses Jest", "the web app runs ..."
  const subj = new RegExp(`^\\W*(?:the|our)\\s+([\\w-]+)(?:\\s+${SUBJECT_NOUN})?\\s+(?:uses?|runs?|is|are|has|needs|requires|relies|tests?|builds?|keeps?|follows?|must|should)\\b`, 'i').exec(plain.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, ''));
  if (subj && !GENERIC_SUBJECT.has(subj[1].toLowerCase()) && !/^(?:\d|use|run)/i.test(subj[1])) words.add(`subject:${subj[1].toLowerCase()}`);
  const noun = new RegExp(`\\b([\\w-]+)\\s+${SUBJECT_NOUN}\\b`, 'i').exec(plain);
  if (noun && !GENERIC_SUBJECT.has(noun[1].toLowerCase()) && !/^(?:the|our|a|an|this|each|every|all|any|your|that|these|those|per|and|or|of|in|for|to|new|existing|shared|other)$/i.test(noun[1])) words.add(`subject:${noun[1].toLowerCase()}`);
  return [...words].sort().join(',');
}

const mergeQuals = (...qs) => [...new Set(qs.flatMap((q) => (q ? q.split(',') : [])))].sort().join(',');

/** Split a line into clauses at ";" and sentence ends, never inside a code span. */
function clausesOf(line) {
  const masked = line.replace(/`[^`]*`/g, (m) => 'x'.repeat(m.length));
  const cuts = [];
  for (const m of masked.matchAll(/;\s+|[.!?]\s+(?=[A-Z`])/g)) cuts.push(m.index + m[0].length);
  if (!cuts.length) return [line];
  const out = [];
  let from = 0;
  for (const c of [...cuts, line.length]) {
    const part = line.slice(from, c).trim();
    if (part) out.push(part);
    from = c;
  }
  return out;
}

/** Qualifier of the headings above each line: a rule under "## Python" is a Python rule. */
function headingQualifiers(src) {
  const out = new Array(src.lines.length).fill('');
  // A heading scopes the rules under it only when the file is partitioned by such headings (at
  // least two different scoped headings: "## Python" and "## TypeScript"). A lone "# Java" title
  // does not turn the whole file into a niche.
  const distinct = new Set();
  for (let i = src.bodyStart; i < src.lines.length; i++) {
    const m = !src.fence[i] && /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(src.lines[i]);
    const q = m && qualifierOf(m[1]);
    if (q) distinct.add(q);
  }
  if (distinct.size < 2) return out;
  const stack = [];
  for (let i = src.bodyStart; i < src.lines.length; i++) {
    const m = !src.fence[i] && /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(src.lines[i]);
    if (m) {
      const level = m[1].length;
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
      stack.push({ level, qual: qualifierOf(m[2]) });
    }
    out[i] = mergeQuals(...stack.map((h) => h.qual));
  }
  return out;
}

/**
 * Cursor rules that are not always on (no globs, alwaysApply not true) apply only when the agent
 * picks them from their description, or when invoked by hand. They are scoped: they get their own
 * scope token plus whatever the description and file name say.
 */
function ruleQualifier(src) {
  if (src.kind !== 'cursor-rule') return '';
  const fm = src.frontmatter || {};
  if (splitPatterns([].concat(fm.globs || [], fm.paths || [])).length) return '';
  if (String(fm.alwaysApply).toLowerCase() === 'true') return '';
  const stem = posix(src.display).split('/').pop().replace(/\.mdc$/, '');
  return mergeQuals(`rule:${src.display}`, qualifierOf(`${fm.description || ''} ${stem.replace(/[-_]/g, ' ')}`));
}

function negBefore(text, idx) {
  return new RegExp(`${NEG}\\s+(?:use\\s+|using\\s+)?(?:\\d+[\\s-]*)?$`, 'i').test(text.slice(Math.max(0, idx - 30), idx).replace(/`/g, ''));
}

/** Directory group a source applies to (so nested configs are not compared with root ones). */
function groupOf(src) {
  if (src.importedFrom) return groupOf(src.importedFrom);
  if (src.scope === 'user') return '';
  let dir = posix(path.dirname(src.display));
  if (dir === '.') dir = '';
  dir = dir.replace(/(^|\/)(\.claude\/rules|\.claude|\.cursor\/rules|\.github|\.clinerules)$/, '');
  return dir;
}

function scopeKeyOf(src) {
  const fm = src.frontmatter || {};
  const g = splitPatterns([].concat(fm.globs || [], fm.paths || [])).sort();
  return g.join('|');
}

// ------------------------------------------------------------------ detectors
const PM_CMD = new RegExp(String.raw`\b(npm|pnpm|yarn|bun)\s+(install|i|ci|add|remove|rm|run|test|t|start|dev|build|lint|exec)\b(?![^\n\`]*\s(?:-g|--global)\b)(?:\s+([^\s\`]+))?`, 'gi');
const PM_PROSE = /\b(?:use|using|uses|prefer|package manager(?: is|:)?|managed (?:with|by)|installed? (?:with|using|via)|always use|run with)\s+(?:`)?(npm|pnpm|yarn|bun)\b/gi;

function pmClaims(line) {
  const pos = new Set();
  const neg = new Set();
  for (const re of [PM_CMD, PM_PROSE]) {
    re.lastIndex = 0;
    for (const m of line.matchAll(re)) {
      // Bun is also a script runtime, test runner and bundler: `bun run scripts/x.ts`, `bun test`,
      // `bun build` say nothing about the package manager. Only install/add/remove/ci and
      // `bun run <script-name>` count.
      if (re === PM_PROSE && m[1].toLowerCase() === 'bun' && /^\s+(?:test|build|x|pm|run\s+[\w./-]+\.\w)/i.test(line.slice(m.index + m[0].length))) continue;
      if (re === PM_PROSE && m[1].toLowerCase() === 'bun' && /\bbunx?\s+(?:run\s+)?[\w./-]+\.(?:[cm]?[jt]sx?)\b/i.test(line)) continue;
      if (re === PM_CMD && m[1].toLowerCase() === 'bun') {
        const verb = m[2].toLowerCase();
        if (!['install', 'i', 'ci', 'add', 'remove', 'rm', 'run'].includes(verb)) continue;
        if (verb === 'run' && (!m[3] || /[/\\]|\.[a-z]{1,4}$/i.test(m[3]))) continue;
      }
      (negBefore(line, m.index) ? neg : pos).add(m[1].toLowerCase());
    }
  }
  for (const pm of PM_LIST) {
    for (const m of line.matchAll(new RegExp(`\\b${NEG}\\s+(?:use\\s+|using\\s+)?\`?${pm}\\b`, 'gi'))) {
      void m;
      neg.add(pm);
    }
    if (new RegExp(`\\binstead of\\s+\`?${pm}\\b|,\\s*not\\s+\`?${pm}\\b`, 'i').test(line)) neg.add(pm);
  }
  for (const n of neg) pos.delete(n);
  return pos.size === 1 ? [{ value: [...pos][0] }] : [];
}

const JS_RUNNERS = ['jest', 'vitest', 'mocha', 'node:test', 'karma'];
const PY_RUNNERS = ['pytest', 'unittest'];
const RUN_RE = /(?:(?:npx|pnpm exec|pnpm dlx|yarn|bunx|npm exec --)\s+|^\s*(?:[$>]\s+)?|`)(jest|vitest|mocha|pytest|karma|jasmine)(?![\w-]|\.\w)/gi;
const RUN_PROSE = /\b(?:use|using|uses|run|runs|test runner(?: is|:)?|testing framework(?: is|:)?|tests? (?:with|using|via)|tests? (?:are|is) (?:written|run) (?:in|with|using))\s+(?:the\s+)?`?(jest|vitest|mocha|pytest|unittest|node:test|karma|jasmine)(?![\w-]|\.\w)/gi;
// "Unit tests (Karma + Jasmine)", as written in tables
const RUN_PAREN = /\btests?\s*\(\s*(?:the\s+)?(jest|vitest|mocha|pytest|unittest|karma|jasmine)\b/gi;

// "`npm test` - Vitest unit tests", "`yarn test` (Jest, via Turbo)": the runner named right after the command
const RUN_AFTER_CMD = /`(?:npm|pnpm|yarn|bun)(?:\s+run)?\s+test[^`]*`\s*(?:[-\u2013\u2014:]\s+|\(\s*)(?:the\s+)?(jest|vitest|mocha|pytest|karma|jasmine)(?![\w-]|\.\w)/gi;

function testClaims(line) {
  if (SKIP_CONTEXT.test(line)) return [];
  const pos = new Set();
  const neg = new Set();
  const add = (re) => {
    re.lastIndex = 0;
    // Jasmine is the assertion half of Karma + Jasmine: one runner setup, not two claims.
    for (const m of line.matchAll(re)) (negBefore(line, m.index + (m[0].length - m[1].length)) ? neg : pos).add(m[1].toLowerCase().replace(/^jasmine$/, 'karma'));
  };
  add(RUN_RE);
  add(RUN_PROSE);
  add(RUN_PAREN);
  add(RUN_AFTER_CMD);
  if (/\bnode\s+--test\b/.test(line)) pos.add('node:test');
  if (/\bpython3?\s+-m\s+unittest(?![\w-]|\.\w)/.test(line)) pos.add('unittest');
  if (/\bnode:test\b/.test(line)) pos.add('node:test');
  for (const r of [...JS_RUNNERS, ...PY_RUNNERS]) {
    if (new RegExp(`\\b${NEG}\\s+(?:use\\s+|using\\s+)?\`?${r}\\b|,\\s*not\\s+\`?${r}\\b`, 'i').test(line)) neg.add(r);
  }
  for (const n of neg) pos.delete(n);
  if (pos.size !== 1) return [];
  const v = [...pos][0];
  return [{ value: v, eco: JS_RUNNERS.includes(v) ? 'js-tests' : 'py-tests' }];
}

const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, eight: 8 };
function indentClaims(line) {
  if (!/\b(indent\w*|format\w*|style|tabs?|spaces?|code)\b/i.test(line)) return [];
  if (SKIP_CONTEXT.test(line)) return [];
  const pos = new Set();
  for (const m of line.matchAll(/\b(\d+|one|two|three|four|five|six|eight)[\s-]*spaces?\b/gi)) {
    if (!negBefore(line, m.index) && /\b(indent\w*|format\w*|style|tabs?)\b/i.test(line)) pos.add(`spaces:${NUMBER_WORDS[m[1].toLowerCase()] ?? m[1]}`);
  }
  for (const m of line.matchAll(/(?<!\b(?:browser|editor|open|terminal|new|split)\s)\btabs?\b/gi)) {
    // "Prettier: tabs, single quotes", "gofmt (tabs)": a formatter or style word is enough context
    if (!/\b(indent\w*|spaces?|prettier|gofmt|biome|dprint|rustfmt|editorconfig|formatt\w*)\b/i.test(line)) continue;
    const trailingNeg = negBefore(line, m.index);
    if (trailingNeg) pos.add('spaces');
    else pos.add('tabs');
  }
  if (/\bspaces?\b/i.test(line) && !pos.size && /\bindent/i.test(line) && !/\d/.test(line)) {
    const m = /\bspaces?\b/i.exec(line);
    if (!negBefore(line, m.index)) pos.add('spaces');
  }
  // "tabs, not spaces" => tabs only; "spaces, not tabs" handled by trailingNeg above.
  if (/\btabs?\b[^.]*(?:,|\s)(?:not|never|instead of|rather than)\s+(?:\d+[\s-]*)?spaces?\b/i.test(line)) {
    pos.clear();
    pos.add('tabs');
  }
  return pos.size === 1 ? [{ value: [...pos][0] }] : [];
}

const QUOTE_SKIP = /\b(json|yaml|yml|toml|shell|bash|sql|html|attributes?|jsx|css|markdown|docstrings?|commit messages?|csv|interpolation|template)\b/i;
function quoteClaims(line) {
  if (QUOTE_SKIP.test(line) || SKIP_CONTEXT.test(line)) return [];
  const pos = new Set();
  for (const m of line.matchAll(/\b(single|double)[\s-]quotes?\b/gi)) {
    const v = m[1].toLowerCase();
    if (!/\b(use|prefer|always|quote style|strings?|quotes? for|require)\b/i.test(line) && !negBefore(line, m.index)) continue;
    const opp = v === 'single' ? 'double' : 'single';
    if (negBefore(line, m.index) || /,\s*not\s*$/i.test(line.slice(0, m.index))) pos.add(opp);
    else pos.add(v);
  }
  return pos.size === 1 ? [{ value: [...pos][0] }] : [];
}

function formatterClaims(line) {
  if (SKIP_CONTEXT.test(line)) return [];
  const pos = new Set();
  const neg = new Set();
  const re = /(?:(?:npx|pnpm exec|pnpm dlx|yarn|bunx|npm exec --)\s+|`|^\s*|\b(?:use|using|run|format(?:ted)? with|formatter is|formatting:)\s+`?)(prettier|biome)\b/gi;
  for (const m of line.matchAll(re)) (negBefore(line, m.index + (m[0].length - m[1].length)) ? neg : pos).add(m[1].toLowerCase());
  for (const f of ['prettier', 'biome']) {
    if (new RegExp(`\\b${NEG}\\s+(?:use\\s+)?\`?${f}\\b|,\\s*not\\s+\`?${f}\\b`, 'i').test(line)) neg.add(f);
  }
  for (const n of neg) pos.delete(n);
  return pos.size === 1 ? [{ value: [...pos][0] }] : [];
}

const AFTER_VERSION = String.raw`(?:\.(?:x|\*))?(?:\s+(?:LTS|\(LTS\)))?(\+|\s*(?:\(?or (?:newer|higher|later|above|greater|more recent)\)?|and (?:up|above|newer|later)|\u2192|\bLTS or (?:newer|later)))?`;
// "minimum Node 20", "requires Node 20", "at least Node 20" are lower bounds even without "or later".
const MIN_BEFORE = /(?:minimum|min\.?|at least|requires?|required|needs?|>=|\u2265)\s*(?:version\s+)?(?:of\s+)?$/i;
const isMinBefore = (line, idx, end) => MIN_BEFORE.test(line.slice(Math.max(0, idx - 24), idx)) || (end !== undefined && /^\W*(?:is |are )?(?:required|needed|the minimum|at least)\b/i.test(line.slice(end)));
function nodeClaims(line) {
  if (SKIP_CONTEXT.test(line) || /\bmatrix\b/i.test(line)) return [];
  const found = [];
  for (const m of line.matchAll(new RegExp(String.raw`\bnode(?:\.?js)?\s*(?:version\s*)?(>=|≥|v|@|=)?\s*(\d{1,2})(?:\.\d+)*${AFTER_VERSION}`, 'gi'))) {
    const min = m[1] === '>=' || m[1] === '≥' || Boolean(m[3]) || isMinBefore(line, m.index, m.index + m[0].length);
    found.push({ value: `node ${min ? '>=' : ''}${m[2]}`, ver: { op: min ? 'min' : 'exact', n: [Number(m[2])] }, topic: 'node' });
  }
  return new Set(found.map((f) => f.value)).size === 1 ? [found[0]] : [];
}
function pythonClaims(line) {
  if (SKIP_CONTEXT.test(line) || /\bmatrix\b/i.test(line)) return [];
  const found = [];
  for (const m of line.matchAll(new RegExp(String.raw`\bpython\s*(>=|≥|v|=)?\s*(3)\.(\d{1,2})(?:\.\d+)*${AFTER_VERSION}`, 'gi'))) {
    const min = m[1] === '>=' || m[1] === '≥' || Boolean(m[4]) || isMinBefore(line, m.index, m.index + m[0].length);
    found.push({ value: `python ${min ? '>=' : ''}3.${m[3]}`, ver: { op: min ? 'min' : 'exact', n: [3, Number(m[3])] }, topic: 'python' });
  }
  return new Set(found.map((f) => f.value)).size === 1 ? [found[0]] : [];
}

const STOP = new Set(['the', 'a', 'an', 'any', 'your', 'our', 'this', 'that', 'these', 'those', 'please', 'ever', 'also', 'to']);
function alwaysNever(line) {
  const m = /\b(always|never|do not ever|don'?t ever)\s+(.+?)\s*[.!]?\s*$/i.exec(blankSpansKeep(line));
  if (!m) return [];
  const polarity = m[1].toLowerCase() === 'always' ? 'always' : 'never';
  const x = m[2].toLowerCase().replace(/[^a-z0-9:@./\s-]/g, ' ').split(/\s+/).filter((w) => w && !STOP.has(w)).join(' ');
  if (x.split(' ').length < 2 && x.length < 4) return [];
  // "Always use default exports for screens" meets "Never use default exports": compare the object
  // without its trailing "for/in ..." scope. Two different scopes ("tabs for alignment" vs "tabs
  // for indentation") do not conflict.
  const sm = /^(.*?)\s+(?:for|in|on|within|inside)\s+(.+)$/.exec(x);
  return [{ value: sm ? sm[1] : x, polarity, topic: 'rule', forq: sm ? sm[2] : '' }];
}
function blankSpansKeep(line) {
  return line.replace(/`/g, '');
}
const DOES_NOT_ALWAYS = /\b(not always|almost always|nearly always|as always|not never)\b/i;

// ------------------------------------------------------------------ version evidence
function parseVerExpr(expr, depth) {
  const e = String(expr).trim();
  let m = /^v?(\d+)(?:\.(\d+|x|\*))?(?:\.[\dx*]+)?$/.exec(e);
  if (m) return { op: 'exact', n: depth === 2 ? [Number(m[1]), m[2] && /^\d+$/.test(m[2]) ? Number(m[2]) : 0] : [Number(m[1])] };
  m = /^\^v?(\d+)/.exec(e);
  if (m && depth === 1) return { op: 'exact', n: [Number(m[1])] };
  m = /^>=\s*v?(\d+)(?:\.(\d+))?(?:\.\d+)?$/.exec(e);
  if (m) return { op: 'min', n: depth === 2 ? [Number(m[1]), Number(m[2] || 0)] : [Number(m[1])] };
  return null;
}

function geq(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}
function eq(a, b) {
  const l = Math.min(a.length, b.length);
  return a.slice(0, l).every((x, i) => x === b[i]);
}
function versionsConflict(a, b) {
  if (a.op === 'exact' && b.op === 'exact') return !eq(a.n, b.n);
  if (a.op === 'exact' && b.op === 'min') return !geq(a.n, b.n);
  if (a.op === 'min' && b.op === 'exact') return !geq(b.n, a.n);
  return false;
}

function readFirstLine(abs) {
  try {
    return (readFileSyncSafe(abs).split(/\r?\n/)[0] || '').trim();
  } catch {
    return '';
  }
}
function readFileSyncSafe(abs) {
  return fs.readFileSync(abs, 'utf8');
}

/** Facts about the project that claims can be checked against, for a directory group. */
function evidenceFor(ctx, group) {
  const key = `evidence:${group}`;
  if (ctx.cache.has(key)) return ctx.cache.get(key);
  const ev = { lockfiles: [], packageManager: null, node: [], python: [], formatter: [], indent: null };
  const dirs = [];
  let cur = group;
  for (;;) {
    dirs.push(cur);
    if (!cur) break;
    cur = cur.includes('/') ? cur.slice(0, cur.lastIndexOf('/')) : '';
  }
  const rel = (d, f) => (d ? `${d}/${f}` : f);
  const abs = (d, f) => path.join(ctx.root, rel(d, f));
  // nearest ancestor that has any lockfile / package.json decides
  const locks = { 'package-lock.json': 'npm', 'npm-shrinkwrap.json': 'npm', 'pnpm-lock.yaml': 'pnpm', 'yarn.lock': 'yarn', 'bun.lock': 'bun', 'bun.lockb': 'bun' };
  for (const d of dirs) {
    const here = Object.keys(locks).filter((f) => exists(abs(d, f)));
    if (here.length) {
      ev.lockfiles = here.map((f) => ({ file: rel(d, f), pm: locks[f] }));
      break;
    }
  }
  for (const d of dirs) {
    const pj = exists(abs(d, 'package.json')) ? ctx.readJson(abs(d, 'package.json')) : null;
    if (pj && pj.packageManager && !ev.packageManager) {
      const m = /^(npm|pnpm|yarn|bun)@/.exec(pj.packageManager);
      if (m) ev.packageManager = { file: rel(d, 'package.json'), pm: m[1] };
    }
    if (pj && pj.engines && pj.engines.node && !ev.node.length) {
      const v = parseVerExpr(pj.engines.node, 1);
      if (v) ev.node.push({ file: rel(d, 'package.json'), ver: v, label: `engines.node ${pj.engines.node}` });
    }
    if (pj && !ev.formatter.length) {
      const deps = { ...(pj.dependencies || {}), ...(pj.devDependencies || {}) };
      const f = new Set();
      if (deps.prettier) f.add('prettier');
      if (deps['@biomejs/biome']) f.add('biome');
      if (f.size) ev.formatter.push({ file: rel(d, 'package.json'), set: f });
    }
    for (const f of ['.nvmrc', '.node-version']) {
      if (exists(abs(d, f)) && !ev.node.length) {
        const v = parseVerExpr(readFirstLine(abs(d, f)), 1);
        if (v) ev.node.push({ file: rel(d, f), ver: v, label: `${f} ${readFirstLine(abs(d, f))}` });
      }
    }
    if (exists(abs(d, '.tool-versions'))) {
      for (const l of readFileSyncSafe(abs(d, '.tool-versions')).split('\n')) {
        const m = /^(nodejs|node|python)\s+(\S+)/.exec(l.trim());
        if (!m) continue;
        const isNode = m[1] !== 'python';
        const v = parseVerExpr(m[2], isNode ? 1 : 2);
        const list = isNode ? ev.node : ev.python;
        if (v && !list.length) list.push({ file: rel(d, '.tool-versions'), ver: v, label: `.tool-versions ${l.trim()}` });
      }
    }
    if (exists(abs(d, 'pyproject.toml')) && !ev.python.length) {
      const m = /^\s*requires-python\s*=\s*["']([^"']+)["']/m.exec(readFileSyncSafe(abs(d, 'pyproject.toml')));
      const v = m && parseVerExpr(m[1].replace(/\s+/g, ''), 2);
      if (v) ev.python.push({ file: rel(d, 'pyproject.toml'), ver: v, label: `requires-python ${m[1]}` });
    }
    if (exists(abs(d, '.python-version')) && !ev.python.length) {
      const v = parseVerExpr(readFirstLine(abs(d, '.python-version')), 2);
      if (v) ev.python.push({ file: rel(d, '.python-version'), ver: v, label: `.python-version ${readFirstLine(abs(d, '.python-version'))}` });
    }
    const hasPrettier = ['.prettierrc', '.prettierrc.json', '.prettierrc.yml', '.prettierrc.yaml', '.prettierrc.js', '.prettierrc.cjs', '.prettierrc.mjs', 'prettier.config.js', 'prettier.config.mjs', 'prettier.config.cjs'].find((f) => exists(abs(d, f)));
    if (!ev.indent) ev.indent = indentEvidence(ctx, d, rel, abs, pj);
    const hasBiome = ['biome.json', 'biome.jsonc'].find((f) => exists(abs(d, f)));
    if ((hasPrettier || hasBiome) && !ev.formatter.length) {
      const set = new Set();
      if (hasPrettier) set.add('prettier');
      if (hasBiome) set.add('biome');
      ev.formatter.push({ file: rel(d, hasPrettier || hasBiome), set });
    }
  }
  ctx.cache.set(key, ev);
  return ev;
}

/**
 * Indentation the tooling enforces: Prettier `useTabs`, Biome `indentStyle`, and `indent_style` in the
 * `[*]` section of .editorconfig. Returns { file, style: 'tabs' | 'spaces' } or null.
 * https://prettier.io/docs/options#tabs  https://biomejs.dev/reference/configuration/#formatterindentstyle
 * https://spec.editorconfig.org/#supported-pairs
 */
function indentEvidence(ctx, d, rel, abs, pj) {
  const fromBool = (file, v) => (v === true || v === 'true' ? { file, style: 'tabs' } : v === false || v === 'false' ? { file, style: 'spaces' } : null);
  for (const f of ['.prettierrc', '.prettierrc.json', '.prettierrc.yml', '.prettierrc.yaml']) {
    if (!exists(abs(d, f))) continue;
    const text = readFileSyncSafe(abs(d, f));
    let v;
    try {
      v = JSON.parse(text).useTabs;
    } catch {
      v = /^useTabs\s*:\s*(true|false)\b/m.exec(text)?.[1];
    }
    const e = fromBool(rel(d, f), v);
    if (e) return e;
  }
  if (pj && pj.prettier && typeof pj.prettier === 'object') {
    const e = fromBool(rel(d, 'package.json'), pj.prettier.useTabs);
    if (e) return e;
  }
  for (const f of ['biome.json', 'biome.jsonc']) {
    if (!exists(abs(d, f))) continue;
    const m = /"indentStyle"\s*:\s*"(tab|space)"/.exec(readFileSyncSafe(abs(d, f)));
    if (m) return { file: rel(d, f), style: m[1] === 'tab' ? 'tabs' : 'spaces' };
  }
  if (exists(abs(d, '.editorconfig'))) {
    let inStar = true;
    for (const l of readFileSyncSafe(abs(d, '.editorconfig')).split(/\r?\n/)) {
      const sec = /^\s*\[(.*)\]\s*$/.exec(l);
      if (sec) inStar = sec[1] === '*';
      const m = inStar && /^\s*indent_style\s*=\s*(tab|space)\s*(?:[#;].*)?$/i.exec(l);
      if (m) return { file: rel(d, '.editorconfig'), style: m[1].toLowerCase() === 'tab' ? 'tabs' : 'spaces' };
    }
  }
  return null;
}

// ------------------------------------------------------------------ driver
const LINE_DETECTORS = [
  { id: 'package-manager', label: 'package manager', fn: pmClaims, fenceOk: true },
  { id: 'test-runner', label: 'test runner', fn: testClaims, fenceOk: true },
  { id: 'indentation', label: 'indentation', fn: indentClaims },
  { id: 'quotes', label: 'quote style', fn: quoteClaims },
  { id: 'formatter', label: 'formatter', fn: formatterClaims, fenceOk: true },
  { id: 'node-version', label: 'Node version', fn: nodeClaims },
  { id: 'python-version', label: 'Python version', fn: pythonClaims },
  { id: 'always-never', label: 'always/never rule', fn: (l) => (DOES_NOT_ALWAYS.test(l) ? [] : alwaysNever(l)) },
];

const loc = (c) => `${c.src.display}:${c.line}`;

/** contradiction: rule-based detectors across all files. */
export function checkContradictions(ctx) {
  /** @type {Map<string, any[]>} */
  const topics = new Map();
  for (const src of ctx.sources) {
    if (src.kind === 'codex-memory') continue;
    const group = groupOf(src);
    const scopeKey = scopeKeyOf(src);
    const ruleQual = ruleQualifier(src);
    const headings = headingQualifiers(src);
    for (let i = src.bodyStart; i < src.lines.length; i++) {
      const raw = src.lines[i];
      const inFence = src.fence[i];
      if (inFence && /^ {0,3}[`~]{3,}/.test(raw)) continue;
      let line = raw.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '');
      // Table rows ("| Unit tests (Karma + Jasmine) | `npm test` |") are read for test runners only.
      const tableRow = /^\s*\|/.test(line) && !/^\s*\|[\s:|-]*$/.test(line);
      if (tableRow) line = line.replace(/^\s*\||\|\s*$/g, '').split('|').join('; ');
      if (!line.trim() || (!tableRow && /^\s*(#|\||>)/.test(line) && !/^\s*>\s*\S/.test(line))) continue;
      // Compound lines are judged clause by clause ("Unit tests use Vitest; they sit in `app/x.ts`").
      for (const clause of clausesOf(line)) {
        const fullQual = mergeQuals(qualifierOf(clause), headings[i], ruleQual);
        for (const det of LINE_DETECTORS) {
          // "Unit tests use Vitest" and "Tests use Jest" are about the same thing: unit tests are what
          // an unqualified "tests" rule means, so "unit" does not scope a test-runner claim.
          const lineQual = det.id === 'test-runner' ? fullQual.split(',').filter((w) => w !== 'unit').join(',') : fullQual;
          if (inFence && !det.fenceOk) continue;
          if (tableRow && det.id !== 'test-runner') continue;
          for (const claim of det.fn(clause)) {
            // "Python 3.9+ (`requires-python` in libs/core/pyproject.toml)": a path that only says where
            // the version comes from does not make the claim about that path.
            const dq = det.id === 'node-version' || det.id === 'python-version' ? lineQual.split(',').filter((w) => !w.startsWith('path:')).join(',') : lineQual;
            const qual = [claim.eco, dq].filter(Boolean).join(';');
            const key = [det.id, claim.topic || '', group, scopeKey, qual, det.id === 'always-never' ? claim.value : ''].join('\u0000');
            if (!topics.has(key)) topics.set(key, []);
            topics.get(key).push({ ...claim, src, line: i + 1, det, group, qual });
          }
        }
      }
    }
  }
  const out = [];
  for (const claims of topics.values()) {
    const det = claims[0].det;
    claims.sort((a, b) => (a.src.display === b.src.display ? a.line - b.line : a.src.display < b.src.display ? -1 : 1));
    const group = claims[0].group;
    const evidence = [];
    let conflicting = [];
    let note = '';
    const firstPer = (arr, keyFn) => {
      const m = new Map();
      for (const c of arr) if (!m.has(keyFn(c))) m.set(keyFn(c), c);
      return [...m.values()];
    };
    if (det.id === 'always-never') {
      const pair = [];
      for (const a of claims.filter((c) => c.polarity === 'always')) {
        for (const b of claims.filter((c) => c.polarity === 'never')) if (!pair.length && !(a.forq && b.forq && a.forq !== b.forq)) pair.push(a, b);
      }
      conflicting = pair.sort((x, y) => claims.indexOf(x) - claims.indexOf(y));
    } else if (det.id === 'node-version' || det.id === 'python-version') {
      const ev = evidenceFor(ctx, group);
      const evs = det.id === 'node-version' ? ev.node : ev.python;
      const bad = new Set();
      for (let a = 0; a < claims.length; a++) {
        for (let b = a + 1; b < claims.length; b++) if (versionsConflict(claims[a].ver, claims[b].ver)) { bad.add(claims[a]); bad.add(claims[b]); }
        for (const e of evs) if (versionsConflict(claims[a].ver, e.ver)) { bad.add(claims[a]); evidence.push(e); }
      }
      conflicting = firstPer([...bad].sort((x, y) => claims.indexOf(x) - claims.indexOf(y)), (c) => c.value);
      if (evidence.length) note = ` (${evidence[0].label} in ${evidence[0].file})`;
    } else if (det.id === 'indentation') {
      const bad = new Set();
      for (let a = 0; a < claims.length; a++) for (let b = a + 1; b < claims.length; b++) {
        const x = claims[a].value;
        const y = claims[b].value;
        const conflict = (x === 'tabs') !== (y === 'tabs') || (x.startsWith('spaces:') && y.startsWith('spaces:') && x !== y);
        if (x !== y && conflict) { bad.add(claims[a]); bad.add(claims[b]); }
      }
      conflicting = firstPer([...bad], (c) => c.value);
      // An unqualified project rule against what the formatter config enforces.
      const ind = evidenceFor(ctx, group).indent;
      if (!conflicting.length && ind) {
        const off = claims.filter((c) => !c.qual && c.src.scope !== 'user' && (c.value === 'tabs') !== (ind.style === 'tabs'));
        if (off.length) {
          conflicting = firstPer(off, (c) => c.value);
          note = ` (${ind.file} sets ${ind.style === 'tabs' ? 'tabs' : 'spaces'})`;
          evidence.push({ file: ind.file });
        }
      }
    } else {
      const values = new Set(claims.map((c) => c.value));
      if (values.size > 1) conflicting = firstPer(claims, (c) => c.value);
      if (det.id === 'package-manager') {
        const ev = evidenceFor(ctx, group);
        const lockPms = new Set(ev.lockfiles.map((l) => l.pm));
        const authority = ev.packageManager ? ev.packageManager.pm : lockPms.size === 1 ? [...lockPms][0] : null;
        if (authority) {
          const off = claims.filter((c) => c.value !== authority);
          if (conflicting.length === 0 && off.length) conflicting = firstPer(off, (c) => c.value);
          const file = ev.packageManager ? ev.packageManager.file : ev.lockfiles[0].file;
          if (conflicting.length) {
            note = ev.packageManager ? ` (package.json packageManager says ${authority})` : ` (${file} is present, which is ${authority}'s lockfile)`;
            evidence.push({ file });
          }
        }
      } else if (det.id === 'formatter') {
        const ev = evidenceFor(ctx, group);
        const e = ev.formatter[0];
        if (e && e.set.size === 1) {
          const only = [...e.set][0];
          const off = claims.filter((c) => c.value !== only);
          if (conflicting.length === 0 && off.length) conflicting = firstPer(off, (c) => c.value);
          if (conflicting.length) {
            note = ` (${e.file} only configures ${only})`;
            evidence.push({ file: e.file });
          }
        }
      }
    }
    if (!conflicting.length) continue;
    const crossScope = new Set(conflicting.map((c) => c.src.scope)).size > 1;
    const first = conflicting[0];
    // Two claims from one line ("Node 18 or newer; CI runs Node 20") agree with each other: show them
    // together, so the message does not say they conflict.
    const byLoc = new Map();
    for (const c of conflicting) {
      const label = det.id === 'always-never' ? `"${c.polarity} ${c.value}"` : c.value;
      byLoc.set(loc(c), [...(byLoc.get(loc(c)) || []), label]);
    }
    const desc = [...byLoc].map(([where, labels]) => `${labels.join(' / ')} (${where})`).join(' vs ');
    const topic = det.id === 'always-never' ? `${det.label} conflict` : `conflicting ${det.label}`;
    out.push(finding('contradiction', crossScope ? 'info' : 'warn', first.src, first.line,
      `${topic}: ${desc}${note}${crossScope ? ' [user scope vs project: the project may be meant to override]' : ''}`,
      det.id === 'always-never' ? 'Keep one of the two rules and delete or reword the other.' : 'Decide which is right, then update every file to say the same thing (ideally keep it in one file and import it).',
      [...new Map(conflicting.slice(1).map((c) => [loc(c), { file: c.src.display, line: c.line }])).entries()].filter(([where]) => where !== loc(first)).map(([, r]) => r).concat(evidence.map((e) => ({ file: e.file, line: null })))));
  }
  return out;
}
