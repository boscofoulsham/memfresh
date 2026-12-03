/** Minimal unified diff (LCS over lines, 3 lines of context). */
export function unifiedDiff(aText, bText, labelA, labelB, context = 3) {
  const a = aText === '' ? [] : aText.replace(/\n$/, '').split('\n');
  const b = bText === '' ? [] : bText.replace(/\n$/, '').split('\n');
  const n = a.length;
  const m = b.length;
  if (n * m > 25_000_000) return { text: `--- ${labelA}\n+++ ${labelB}\n(files too large to diff here)\n`, added: 0, removed: 0 };
  // LCS table (Uint32 rows)
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { ops.push([' ', a[i]]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push(['-', a[i]]); i++; }
    else { ops.push(['+', b[j]]); j++; }
  }
  while (i < n) ops.push(['-', a[i++]]);
  while (j < m) ops.push(['+', b[j++]]);
  const added = ops.filter((o) => o[0] === '+').length;
  const removed = ops.filter((o) => o[0] === '-').length;
  if (!added && !removed) return { text: '', added: 0, removed: 0 };
  // hunks
  const keep = new Array(ops.length).fill(false);
  ops.forEach((o, k) => {
    if (o[0] !== ' ') for (let x = Math.max(0, k - context); x <= Math.min(ops.length - 1, k + context); x++) keep[x] = true;
  });
  let out = `--- ${labelA}\n+++ ${labelB}\n`;
  let aLine = 1;
  let bLine = 1;
  let k = 0;
  while (k < ops.length) {
    if (!keep[k]) {
      if (ops[k][0] !== '+') aLine++;
      if (ops[k][0] !== '-') bLine++;
      k++;
      continue;
    }
    const startA = aLine;
    const startB = bLine;
    const body = [];
    let ca = 0;
    let cb = 0;
    while (k < ops.length && keep[k]) {
      const [t, line] = ops[k];
      body.push(`${t}${line}`);
      if (t !== '+') { ca++; aLine++; }
      if (t !== '-') { cb++; bLine++; }
      k++;
    }
    out += `@@ -${ca ? startA : startA - 1},${ca} +${cb ? startB : startB - 1},${cb} @@\n${body.join('\n')}\n`;
  }
  return { text: out, added, removed };
}
