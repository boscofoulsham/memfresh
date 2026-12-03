import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { checkBudget } from './checks/budget.js';
import { CHECK_IDS, runChecks, summarise } from './checks/index.js';
import { DEFAULT_CONFIG, buildContext } from './context.js';
import { computeDiff, diffToJson, renderDiff } from './diff.js';
import { discover } from './discover.js';
import { Git } from './git.js';
import { DEFAULT_MAX_IMPORT_DEPTH } from './imports.js';
import { initCi, WORKFLOW, WORKFLOW_PATH } from './init.js';
import { UserError, parseLimitFlags } from './limits.js';
import { renderList, renderText, toJson, useColour } from './report.js';
import { planSnapshot, writeSnapshot } from './snapshot.js';
import { VERSION } from './version.js';

export { VERSION };

const shown = (cwd, p) => {
  const r = path.relative(cwd, p);
  return r && !r.startsWith('..') && !path.isAbsolute(r) ? r : p;
};

const COMMON = {
  root: { type: 'string' },
  user: { type: 'boolean' },
  'no-user': { type: 'boolean' },
  'claude-memory-dir': { type: 'string' },
  'max-import-depth': { type: 'string' },
  config: { type: 'string' },
  json: { type: 'boolean' },
  debug: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'V' },
};
const COMMANDS = {
  check: { ...COMMON, ci: { type: 'boolean' }, 'fail-on': { type: 'string' }, limit: { type: 'string', multiple: true } },
  list: { ...COMMON, limit: { type: 'string', multiple: true } },
  snapshot: { ...COMMON, 'dry-run': { type: 'boolean' } },
  diff: { ...COMMON, since: { type: 'string' } },
  init: { help: COMMON.help, version: COMMON.version, root: COMMON.root, ci: { type: 'boolean' }, force: { type: 'boolean' }, 'dry-run': { type: 'boolean' } },
};

const HELP = {
  main: `memfresh ${VERSION}
Check coding agents' memory and instruction files for stale facts, contradictions,
duplicates and silent truncation.

Usage:
  memfresh [check] [options]     check files and report findings (default command)
  memfresh list [options]        table of every memory/instruction file found
  memfresh snapshot [options]    copy the files into .memfresh/snapshots/<timestamp>/
  memfresh diff [options]        show what changed in memory (git history or snapshots)
  memfresh init --ci             write a GitHub Actions workflow (see --dry-run, --force)

Run \`memfresh <command> --help\` for options.
Global: -h/--help, -V/--version.

Exit codes: 0 ok; 1 findings at or above --fail-on with --ci; 2 usage or runtime error.`,
  check: `memfresh check [options]
Options:
  --root <dir>              project to check (default: the git top level of the current directory)
  --user / --no-user        include or skip user scope (default: include whatever exists)
  --claude-memory-dir <dir> Claude Code auto-memory directory (overrides the derived path)
  --json                    machine-readable output (schemaVersion 1)
  --ci                      exit 1 when there are findings at or above --fail-on
  --fail-on warn|error      threshold for --ci (default: error; implies --ci when given)
  --limit key=N|off         override a load limit (repeatable; see README)
  --max-import-depth <n>    CLAUDE.md @import depth (default ${DEFAULT_MAX_IMPORT_DEPTH}, from the Claude Code docs)
  --config <file>           JSON config (default: <root>/.memfresh.json if present)
  --debug                   show stack traces for internal errors (also MEMFRESH_DEBUG=1)
  -h, --help  -V, --version`,
  list: `memfresh list [options]
Lists every memory/instruction file, who reads it, scope, size, lines, last modified
(git commit date if tracked, else file mtime) and whether it is over a known load limit.
Options: --root, --user/--no-user, --claude-memory-dir, --limit, --max-import-depth, --config, --json, -h, -V`,
  snapshot: `memfresh snapshot [options]
Copies all discovered memory files, with a manifest, into <root>/.memfresh/snapshots/<timestamp>/.
The .memfresh directory gets its own .gitignore. Existing snapshots are never touched.
Options: --dry-run (list what would be written), --root, --user/--no-user, --claude-memory-dir, --json, -h, -V`,
  diff: `memfresh diff [options]
Shows memory changes as unified diffs grouped by file. Tracked files use git history (and flag
commits that look agent-authored); untracked/user-scope files compare against snapshots.
Options:
  --since <date|snapshot>   2026-11-01, "2 weeks ago", a snapshot name/prefix, or "latest" (default: 30 days ago)
  --root, --user/--no-user, --claude-memory-dir, --json, -h, -V`,
  init: `memfresh init --ci [options]
Writes ${WORKFLOW_PATH.split(path.sep).join('/')} that runs \`memfresh check --ci\`.
Refuses to overwrite an existing file unless --force is given.
Options: --dry-run (print what would be written), --force, --root, -h, -V`,
};

function parse(command, args) {
  try {
    return parseArgs({ args, options: COMMANDS[command], allowPositionals: false, strict: true }).values;
  } catch (e) {
    throw new UserError(`${e.message.replace(/\. To specify a positional.*$/, '')}. See \`memfresh ${command === 'check' ? '' : command + ' '}--help\`.`.replace('  ', ' '));
  }
}

function loadConfig(root, file) {
  const p = file ? path.resolve(file) : path.join(root, '.memfresh.json');
  if (!fs.existsSync(p)) {
    if (file) throw new UserError(`config file ${file} not found`);
    return {};
  }
  let j;
  try {
    j = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    throw new UserError(`cannot parse ${p}: ${e.message}`);
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new UserError(`${p}: the config must be a JSON object such as {"staleDays": 90}`);
  const allowed = new Set([...Object.keys(DEFAULT_CONFIG), 'limits']);
  for (const k of Object.keys(j)) if (!allowed.has(k)) throw new UserError(`unknown key "${k}" in ${p}. Allowed: ${[...allowed].join(', ')}`);
  validateConfig(j, p);
  return j;
}

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

function validateConfig(j, p) {
  const bad = (m) => {
    throw new UserError(`${p}: ${m}`);
  };
  if (typeof j !== 'object' || j === null || Array.isArray(j)) bad('the config must be a JSON object');
  for (const k of ['staleDays', 'staleCommits']) if (k in j && !(isNum(j[k]) && j[k] >= 0)) bad(`"${k}" must be a number >= 0`);
  if ('duplicateThreshold' in j && !(isNum(j.duplicateThreshold) && j.duplicateThreshold > 0 && j.duplicateThreshold <= 1)) bad('"duplicateThreshold" must be a number above 0 and at most 1');
  if ('ignore' in j && !(Array.isArray(j.ignore) && j.ignore.every((x) => typeof x === 'string'))) bad('"ignore" must be an array of strings');
  if ('ignore' in j) {
    for (const rule of j.ignore) {
      const id = rule.split(':')[0];
      if (id !== '*' && !CHECK_IDS.includes(id)) bad(`"ignore" entry "${rule}" names unknown check id "${id}". Check ids: ${CHECK_IDS.join(', ')}`);
    }
  }
  if ('limits' in j) {
    if (typeof j.limits !== 'object' || j.limits === null || Array.isArray(j.limits)) bad('"limits" must be an object');
    for (const [k, v] of Object.entries(j.limits)) if (!(v === null || (isNum(v) && v >= 0))) bad(`limit "${k}" must be a number >= 0 or null`);
  }
}

function setup(command, v, cwd, env) {
  let root = path.resolve(cwd, v.root || '.');
  if (!v.root) {
    // Claude Code loads CLAUDE.md files from every ancestor, so default to the repository top.
    const top = new Git(root).top;
    if (top) root = top;
  }
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new UserError(`--root ${v.root || root} is not a directory`);
  if (v.user && v['no-user']) throw new UserError('--user and --no-user cannot be combined');
  const depthRaw = v['max-import-depth'];
  if (depthRaw !== undefined && !/^\d+$/.test(depthRaw)) throw new UserError('--max-import-depth must be a whole number');
  const maxImportDepth = depthRaw === undefined ? DEFAULT_MAX_IMPORT_DEPTH : Number(depthRaw);
  const config = loadConfig(root, v.config);
  const limits = { ...(config.limits || {}), ...parseLimitFlags(v.limit) };
  const { limits: _l, ...rest } = config;
  void _l;
  const d = discover({ root, user: v.user ? true : v['no-user'] ? false : undefined, claudeMemoryDir: v['claude-memory-dir'], maxImportDepth, env });
  const ctx = buildContext(d, { limits, config: rest });
  void command;
  return { ctx, d, maxImportDepth };
}

/**
 * Run the CLI. Returns the exit code; never throws for user errors.
 * @param {string[]} argv
 * @param {{ stdout?: any, stderr?: any, env?: NodeJS.ProcessEnv, cwd?: string }} io
 */
export async function main(argv, io = {}) {
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  const env = io.env || process.env;
  const cwd = io.cwd || process.cwd();
  const out = (s) => stdout.write(`${s}\n`);
  try {
    let args = argv;
    let command = 'check';
    if (args[0] && !args[0].startsWith('-')) {
      if (!COMMANDS[args[0]]) throw new UserError(`unknown command "${args[0]}". Commands: ${Object.keys(COMMANDS).join(', ')}. See \`memfresh --help\`.`);
      command = args[0];
      args = args.slice(1);
    } else if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
      out(HELP.main);
      return 0;
    } else if (args.length === 1 && (args[0] === '--version' || args[0] === '-V')) {
      out(VERSION);
      return 0;
    }
    const v = parse(command, args);
    if (v.help) {
      out(HELP[command]);
      return 0;
    }
    if (v.version) {
      out(VERSION);
      return 0;
    }
    const colour = useColour(stdout, env) && !v.json;
    if (command === 'check' && v['fail-on'] !== undefined && v['fail-on'] !== 'warn' && v['fail-on'] !== 'error') {
      throw new UserError('--fail-on must be "warn" or "error"');
    }

    if (command === 'init') {
      if (!v.ci) throw new UserError('nothing to do: use `memfresh init --ci`');
      const root = path.resolve(cwd, v.root || '.');
      if (v['dry-run']) {
        const r = initCi(root, { dryRun: true, force: v.force });
        out(`Would write ${shown(cwd, r.target)}${r.exists ? ' (exists: would need --force)' : ''}:\n\n${WORKFLOW}`);
        return 0;
      }
      const r = initCi(root, { force: v.force });
      out(`Wrote ${shown(cwd, r.target)}`);
      return 0;
    }

    const { ctx, d, maxImportDepth } = setup(command, v, cwd, env);

    if (command === 'check') {
      const debug = v.debug || env.MEMFRESH_DEBUG;
      const extraNotes = [];
      const findings = runChecks(ctx, {
        maxImportDepth,
        onNote: (n) => extraNotes.push(n),
        onInternalError: (e, s) => { if (debug) stderr.write(`memfresh: internal error in ${s ? s.display : 'a check'}:\n${e && e.stack ? e.stack : e}\n`); },
      });
      const summary = summarise(findings);
      const notes = [...d.notes, ...extraNotes];
      if (!d.git.available) notes.push('not a git repository (or git is missing): stale-reference and stale-age were skipped');
      else if (d.git.shallow) notes.push('shallow clone: stale-reference and stale-age only see the history that was fetched');
      if (v.json) out(JSON.stringify(toJson({ version: VERSION, root: d.root, sources: d.sources, findings, summary, notes }), null, 2));
      else out(renderText({ sources: d.sources, findings, summary, notes }, { colour }));
      const fail = v['fail-on'];
      if (v.ci || fail !== undefined) {
        const threshold = fail === 'warn' ? ['error', 'warn'] : ['error'];
        if (findings.some((f) => threshold.includes(f.severity))) return 1;
      }
      return 0;
    }

    if (command === 'list') {
      const over = new Set(checkBudget(ctx).filter((f) => f.severity !== 'info').map((f) => f.file));
      const rows = d.sources.map((s) => {
        const c = d.git.lastCommit(s.abs);
        const dirty = d.git.dirty().has(d.git.rel(s.abs));
        const modified = c && !dirty ? new Date(c.ts * 1000).toISOString().slice(0, 10) : new Date(s.mtimeMs).toISOString().slice(0, 10);
        return { path: s.display, tools: s.tools, scope: s.scope, kind: s.kind, bytes: s.bytes, lines: s.lineCount, modified, modifiedFrom: c && !dirty ? 'git' : 'mtime', overBudget: over.has(s.display), aliases: s.aliases, importedFrom: s.importedFrom ? s.importedFrom.display : null };
      });
      if (v.json) out(JSON.stringify({ schemaVersion: 1, tool: 'memfresh', version: VERSION, root: d.root, files: rows, notes: d.notes }, null, 2));
      else {
        out(rows.length ? renderList(rows, { colour }) : 'No memory or instruction files found.');
        for (const n of d.notes) out(`note: ${n}`);
      }
      return 0;
    }

    if (command === 'snapshot') {
      const plan = planSnapshot(d);
      if (v['dry-run']) {
        if (v.json) out(JSON.stringify({ dryRun: true, dir: plan.dir, files: plan.files.map((f) => f.key) }, null, 2));
        else out([`Would write ${plan.files.length} file(s) to ${shown(cwd, plan.dir)}:`, ...plan.files.map((f) => `  ${f.key}`)].join('\n'));
        return 0;
      }
      if (!plan.files.length) throw new UserError('no memory files found, nothing to snapshot');
      const manifest = writeSnapshot(d, plan);
      if (v.json) out(JSON.stringify({ dir: plan.dir, name: plan.name, manifest }, null, 2));
      else out(`Snapshot ${plan.name}: ${manifest.files.length} file(s) copied to ${shown(cwd, plan.dir)}`);
      return 0;
    }

    if (command === 'diff') {
      const result = computeDiff(d, { since: v.since });
      if (v.json) out(JSON.stringify(diffToJson(VERSION, d.root, result), null, 2));
      else out(renderDiff(result));
      return 0;
    }
    return 0;
  } catch (e) {
    if (e instanceof UserError) {
      stderr.write(`memfresh: error: ${e.message}\n`);
      return 2;
    }
    stderr.write(`memfresh: unexpected error: ${e && e.message ? e.message : e}\n${(env.MEMFRESH_DEBUG || argv.includes('--debug')) && e && e.stack ? `${e.stack}\n` : 'Run with --debug (or MEMFRESH_DEBUG=1) for a stack trace.\n'}`);
    return 2;
  }
}
