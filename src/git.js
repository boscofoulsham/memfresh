import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { posix } from './util.js';

function run(cwd, args, input) {
  // Node warns when a child process inherits both NO_COLOR and FORCE_COLOR; git needs neither.
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
  delete env.NO_COLOR;
  delete env.FORCE_COLOR;
  try {
    const out = execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
      cwd,
      encoding: 'utf8',
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 256 * 1024 * 1024,
      timeout: 60000,
      env,
    });
    return { ok: true, out };
  } catch (e) {
    return { ok: false, out: '', err: String(e.stderr || e.message || '').trim().split('\n')[0] };
  }
}

/** Thin, cached wrapper over the git CLI. Every method degrades to "no data" without git. */
export class Git {
  /** @param {string} dir directory inside (or outside) a work tree */
  constructor(dir) {
    this.dir = dir;
    this.note = null;
    const top = run(dir, ['rev-parse', '--show-toplevel']);
    this.top = top.ok ? top.out.trim() : null;
    if (!top.ok && /dubious ownership|not allowed/i.test(top.err || '')) {
      this.note = `git is unavailable for this directory: ${top.err}`;
    }
    this.available = Boolean(this.top);
    this.cache = new Map();
  }

  rel(abs) {
    return this.top ? posix(path.relative(this.top, abs)) : null;
  }

  /** Root of the main worktree (all worktrees of a repo share one auto-memory directory). */
  get mainRoot() {
    if (!this.available) return null;
    const r = run(this.top, ['rev-parse', '--git-common-dir']);
    if (!r.ok) return this.top;
    const common = path.resolve(this.top, r.out.trim());
    return path.basename(common) === '.git' ? path.dirname(common) : this.top;
  }

  get shallow() {
    if (!this.available) return false;
    return run(this.top, ['rev-parse', '--is-shallow-repository']).out.trim() === 'true';
  }

  tracked() {
    if (!this.available) return new Set();
    if (!this.cache.has('tracked')) {
      const r = run(this.top, ['ls-files', '-z']);
      this.cache.set('tracked', new Set(r.out.split('\0').filter(Boolean)));
    }
    return this.cache.get('tracked');
  }

  /**
   * Files under `root` that git would consider (tracked or untracked, minus .gitignore), as
   * root-relative posix paths; null when git is unavailable.
   */
  listFiles(root) {
    if (!this.available) return null;
    const prefix = this.rel(root);
    const r = run(this.top, ['ls-files', '-co', '--exclude-standard', '-z', '--', prefix || '.']);
    if (!r.ok) return null;
    const cut = prefix ? `${prefix}/` : '';
    return new Set(r.out.split('\0').filter((f) => f && !f.endsWith('/') && f.startsWith(cut)).map((f) => f.slice(cut.length)));
  }

  isTracked(abs) {
    const r = this.rel(abs);
    return r !== null && this.tracked().has(r);
  }

  dirty() {
    if (!this.available) return new Set();
    if (!this.cache.has('dirty')) {
      const r = run(this.top, ['status', '--porcelain=v1', '-z', '--untracked-files=no']);
      const set = new Set();
      const parts = r.out.split('\0');
      for (let i = 0; i < parts.length; i++) {
        if (parts[i].length > 3) {
          set.add(parts[i].slice(3));
          if (/^[RC]/.test(parts[i])) i++;
        }
      }
      this.cache.set('dirty', set);
    }
    return this.cache.get('dirty');
  }

  /** @returns {{ts:number, hash:string}|null} last commit touching the file */
  lastCommit(abs) {
    if (!this.isTracked(abs)) return null;
    const key = `last:${abs}`;
    if (!this.cache.has(key)) {
      const r = run(this.top, ['log', '-1', '--format=%ct%x09%h', '--', this.rel(abs)]);
      const [ts, hash] = r.out.trim().split('\t');
      this.cache.set(key, ts ? { ts: Number(ts), hash } : null);
    }
    return this.cache.get(key);
  }

  /**
   * Map of old path -> latest deletion/rename event, from history (newest first).
   * @returns {Map<string, {kind:'deleted'|'renamed', to:string|null, hash:string, date:string}>}
   */
  history(limit = 20000) {
    if (!this.available) return new Map();
    if (!this.cache.has('history')) {
      const r = run(this.top, [
        'log', '-M', '--diff-filter=DR', '--name-status', `-n${limit}`, '--format=@@%h%x09%cs',
      ]);
      const map = new Map();
      let cur = null;
      for (const line of r.out.split('\n')) {
        if (line.startsWith('@@')) {
          const [hash, date] = line.slice(2).split('\t');
          cur = { hash, date };
        } else if (line && cur) {
          const f = line.split('\t');
          if (f[0] === 'D' && !map.has(f[1])) map.set(f[1], { kind: 'deleted', to: null, ...cur });
          else if (f[0].startsWith('R') && !map.has(f[1])) map.set(f[1], { kind: 'renamed', to: f[2], ...cur });
        }
      }
      this.cache.set('history', map);
    }
    return this.cache.get('history');
  }

  /** Number of distinct commits touching any of `relPaths` after `sinceTs` (seconds). */
  commitsTouching(relPaths, sinceTs) {
    if (!this.available || !relPaths.length) return 0;
    const r = run(this.top, ['log', `--since=@${sinceTs + 1}`, '--format=%h', '--', ...relPaths.slice(0, 300)]);
    return r.out.split('\n').filter(Boolean).length;
  }

  /** Which of `relPaths` are ignored by .gitignore. */
  ignored(relPaths) {
    if (!this.available || !relPaths.length) return new Set();
    const r = run(this.top, ['check-ignore', '-z', '--stdin'], relPaths.join('\0') + '\0');
    return new Set(r.out.split('\0').filter(Boolean));
  }

  /** Commits touching one file since a date, oldest first, with patches. */
  fileLog(abs, since) {
    if (!this.isTracked(abs)) return [];
    const args = ['log', '--reverse', '-p', '--no-color', '--format=@@COMMIT%x09%h%x09%cI%x09%an%x09%ae%x09%B%x1e', '--follow'];
    if (since) args.push(`--since=${since}`);
    args.push('--', this.rel(abs));
    const r = run(this.top, args);
    return parseFileLog(r.out);
  }

  workingDiff(abs) {
    if (!this.isTracked(abs)) return '';
    return run(this.top, ['diff', '--no-color', 'HEAD', '--', this.rel(abs)]).out;
  }
}

/** Parse the custom `git log -p` format used by fileLog. */
export function parseFileLog(out) {
  const commits = [];
  for (const chunk of out.split('@@COMMIT\t').slice(1)) {
    const [head, ...rest] = chunk.split('\x1e');
    const firstFields = head.split('\t');
    const hash = firstFields[0];
    const date = firstFields[1];
    const author = firstFields[2];
    const email = firstFields[3];
    const message = firstFields.slice(4).join('\t');
    const patchText = rest.join('\x1e');
    const di = patchText.indexOf('diff --git');
    commits.push({ hash, date, author, email, message: message.trim(), patch: di >= 0 ? patchText.slice(di) : '' });
  }
  return commits;
}

const AGENT_NAME_RE = /(claude|anthropic|codex|openai|copilot|cursor|gemini|aider|devin|\[bot\])/i;
const AGENT_MSG_RE = /(co-authored-by:[^\n]*(claude|codex|copilot|cursor|gemini|aider|devin)|generated with \[?claude code|generated by (codex|copilot|cursor|gemini))/i;

/** Heuristic: does this commit look agent-authored? */
export function looksAgentAuthored(c) {
  return AGENT_NAME_RE.test(c.author || '') || AGENT_NAME_RE.test(c.email || '') || AGENT_MSG_RE.test(c.message || '');
}
