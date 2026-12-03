import { finding } from '../context.js';
import { mask } from '../util.js';

// Severity: provider-prefixed tokens are errors; looser shapes (and JWTs, which docs often quote) are warnings.
const WARN_ONLY = new Set(['JSON web token', 'password in URL', 'credential assignment']);
// Local/dev hosts where a password in a URL is a documented default, not a secret.
const DEV_HOSTS = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|db|postgres|mysql|mariadb|redis|mongo|mongodb|rabbitmq|host\.docker\.internal|[\w-]+\.localhost|[\w-]+\.local)$/i;

// Prefix formats are widely documented by the issuers (AWS AKIA, GitHub ghp_/github_pat_, Slack xox*,
// Stripe sk_live_, Google AIza, Anthropic sk-ant-). Only the shape is checked; nothing is sent anywhere.
const PATTERNS = [
  ['AWS access key id', /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['GitHub token', /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g],
  ['GitHub fine-grained token', /\bgithub_pat_[A-Za-z0-9_]{40,}\b/g],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g],
  ['Stripe secret key', /\b[sr]k_live_[A-Za-z0-9]{16,}\b/g],
  ['Anthropic API key', /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g],
  ['API key (sk- prefix)', /\bsk-(?!ant-)(?:proj-)?[A-Za-z0-9_-]{32,}\b/g],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ['private key block', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY(?: BLOCK)?-----/g],
  ['JSON web token', /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g],
  ['password in URL', /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:([^\s@/]{6,})@[^\s/]+/gi],
  ['credential assignment', /(?<![A-Za-z0-9])(?:[A-Za-z0-9]+[_-])*(?:api[_-]?key|secret|token|passwd|password|access[_-]?key)(?:[_-](?:key|token))?\b["']?\s*[:=]\s*["']?([A-Za-z0-9/+_.-]{20,})["']?/gi],
];

const PLACEHOLDER = /(example|your[-_]|<|>|xxx|\*\*\*|changeme|placeholder|dummy|sample|todo|redacted|\.\.\.|\$\{|\$[A-Z_]+|process\.env|env\.|fake|test[-_]?key)/i;

function entropy(s) {
  const f = new Map();
  for (const c of s) f.set(c, (f.get(c) || 0) + 1);
  let h = 0;
  for (const n of f.values()) h -= (n / s.length) * Math.log2(n / s.length);
  return h;
}

/** secret-like: obvious credentials pasted into memory files (value is masked in output). */
export function checkSecrets(ctx) {
  const out = [];
  for (const src of ctx.sources) {
    src.lines.forEach((line, i) => {
      for (const [label, re] of PATTERNS) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(line))) {
          const value = m[1] && label !== 'private key block' ? m[1] : m[0];
          if (PLACEHOLDER.test(m[0]) || PLACEHOLDER.test(value)) continue;
          if (label === 'credential assignment' && (entropy(value) < 3.2 || /^[a-z_.-]+$/i.test(value))) continue;
          if (label === 'password in URL') {
            const u = /:\/\/([^\s:/@]+):([^\s@/]+)@(\[[^\]]+\]|[^\s/:]+)/.exec(m[0]);
            if (/^(password|pass|secret|pwd|\*+)$/i.test(value)) continue;
            if (u && (u[1] === u[2] || DEV_HOSTS.test(u[3]))) continue;
          }
          out.push(finding('secret-like', WARN_ONLY.has(label) ? 'warn' : 'error', src, i + 1,
            `looks like a ${label}: ${mask(value)} (masked)`,
            'Remove it, rotate the credential if it was ever real, and reference an environment variable instead.'));
        }
      }
    });
  }
  // one finding per line+label
  const seen = new Set();
  return out.filter((f) => {
    const k = `${f.file}:${f.line}:${f.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
