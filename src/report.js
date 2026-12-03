import { plural } from './util.js';

export const SCHEMA_VERSION = 1;

export function useColour(stream, env) {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return false;
  if (env.FORCE_COLOR && env.FORCE_COLOR !== '0') return true;
  return Boolean(stream && stream.isTTY);
}

const paint = (on) => (code, s) => (on ? `\u001b[${code}m${s}\u001b[0m` : s);

/** @returns {object} stable JSON document (schemaVersion 1) */
export function toJson({ version, root, sources, findings, summary, notes }) {
  return {
    schemaVersion: SCHEMA_VERSION,
    tool: 'memfresh',
    version,
    root,
    files: sources.map((s) => ({
      path: s.display,
      scope: s.scope,
      kind: s.kind,
      tools: s.tools,
      bytes: s.bytes,
      lines: s.lineCount,
      importedFrom: s.importedFrom ? s.importedFrom.display : null,
    })),
    findings: findings.map((f) => ({
      id: f.id,
      severity: f.severity,
      file: f.file,
      line: f.line,
      message: f.message,
      fix: f.fix,
      related: f.related,
    })),
    summary,
    notes,
  };
}

export function renderText({ sources, findings, summary, notes }, { colour }) {
  const c = paint(colour);
  const lines = [];
  const project = sources.filter((s) => s.scope === 'project').length;
  const user = sources.length - project;
  lines.push(c(1, `memfresh: checked ${plural(sources.length, 'file')} (${project} project, ${user} user scope)`));
  lines.push('');
  if (!sources.length) lines.push('No memory or instruction files found.');
  else if (!findings.length) lines.push(c(32, 'No findings.'));
  let current;
  for (const f of findings) {
    if (f.file !== current) {
      current = f.file;
      const src = sources.find((s) => s.display === f.file);
      lines.push(c(4, f.file ?? '(general)') + (src && src.scope === 'user' ? c(2, '  [user scope]') : ''));
    }
    const sev = f.severity === 'error' ? c(31, 'error') : f.severity === 'warn' ? c(33, 'warn ') : c(36, 'info ');
    lines.push(`  ${f.line ? `${f.line}`.padStart(4) : '   -'}  ${sev}  ${c(2, f.id.padEnd(17))} ${f.message}`);
    if (f.fix) lines.push(`        ${c(2, `fix: ${f.fix}`)}`);
  }
  lines.push('');
  lines.push(`${plural(summary.total, 'finding')}: ${plural(summary.errors, 'error')}, ${plural(summary.warnings, 'warning')}, ${summary.info} info`);
  for (const n of notes) lines.push(`note: ${n}`);
  return lines.join('\n');
}

export function renderList(rows, { colour }) {
  const c = paint(colour);
  const head = ['FILE', 'READ BY', 'SCOPE', 'BYTES', 'LINES', 'MODIFIED', 'BUDGET'];
  const body = rows.map((r) => [r.aliases && r.aliases.length ? `${r.path} (also ${r.aliases.join(', ')})` : r.path, r.tools.join(', '), r.scope, String(r.bytes), String(r.lines), r.modified, r.overBudget ? 'OVER' : 'ok']);
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
  const fmt = (row) => row.map((cell, i) => (i === 3 || i === 4 ? cell.padStart(widths[i]) : cell.padEnd(widths[i]))).join('  ').trimEnd();
  return [c(1, fmt(head)), ...body.map(fmt)].join('\n');
}
