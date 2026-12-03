import assert from 'node:assert/strict';
import test from 'node:test';
import { blankSpans, codeSpans, fenceMap, ignoreDirectives, normalise, parseFrontmatter, splitLines } from '../src/text.js';

test('splitLines handles CRLF', () => {
  assert.deepEqual(splitLines('a\r\nb\nc'), ['a', 'b', 'c']);
});

test('parseFrontmatter reads scalars, lists, inline arrays and quotes', () => {
  const lines = splitLines('---\ndescription: "Style rules"\nglobs:\n  - src/**/*.ts\n  - lib/*.js\nalwaysApply: false\npaths: [a/*.md, b/*.md]\n---\nbody');
  const fm = parseFrontmatter(lines);
  assert.equal(fm.bodyStart, 8);
  assert.equal(fm.data.description, 'Style rules');
  assert.deepEqual(fm.data.globs, ['src/**/*.ts', 'lib/*.js']);
  assert.equal(fm.data.alwaysApply, 'false');
  assert.deepEqual(fm.data.paths, ['a/*.md', 'b/*.md']);
  assert.equal(fm.keyLines.globs, 3);
});

test('parseFrontmatter: no frontmatter, or unterminated, means none', () => {
  assert.equal(parseFrontmatter(['# hi', '---']).bodyStart, 0);
  assert.equal(parseFrontmatter(['---', 'a: b']).bodyStart, 0);
  assert.equal(parseFrontmatter([]).bodyStart, 0);
});

test('fenceMap marks fenced blocks, including ~~~ and longer fences', () => {
  const lines = ['text', '```bash', 'npm run x', '```', 'after', '~~~', 'inner ``` not close', '~~~', 'end', '````', '```', '````', 'z'];
  assert.deepEqual(fenceMap(lines), [false, true, true, true, false, true, true, true, false, true, true, true, false]);
});

test('codeSpans handles multi-backtick spans and unmatched backticks', () => {
  assert.deepEqual(codeSpans('use `a b` and ``c ` d``').map((s) => s.text), ['a b', 'c ` d']);
  assert.deepEqual(codeSpans('a ` b'), []);
  assert.equal(blankSpans('x `abc` y'), 'x       y');
  assert.equal(blankSpans('plain'), 'plain');
});

test('normalise strips bullets, emphasis and punctuation', () => {
  assert.equal(normalise('- **Always** run `tests`!'), 'always run tests');
  assert.equal(normalise('1. See [the docs](http://x.y) now'), 'see the docs now');
});

test('ignoreDirectives: same-line, next-line, with and without ids', () => {
  const m = ignoreDirectives(['a <!-- memfresh-ignore -->', '<!-- memfresh-ignore-next-line missing-path, duplicate -->', 'b', 'c']);
  assert.equal(m.get(1), null);
  assert.deepEqual([...m.get(3)], ['missing-path', 'duplicate']);
  assert.equal(m.has(4), false);
});
