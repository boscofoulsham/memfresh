import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { REPO, makeDemo, run } from './helpers.js';

const readme = fs.readFileSync(path.join(REPO, 'README.md'), 'utf8');

/** Return the output part of the README code block whose first line is the given command. */
function block(commandPrefix) {
  const re = /```text\n(\$ [^\n]*)\n([\s\S]*?)```/g;
  for (const m of readme.matchAll(re)) if (m[1].startsWith(commandPrefix)) return m[2].replace(/\n$/, '');
  throw new Error(`README has no block for ${commandPrefix}`);
}

test('README "Real output" for the dirty demo matches a real run, byte for byte', () => {
  const d = makeDemo('dirty');
  const actual = run(['--root', d.repo, '--claude-memory-dir', d.memory, '--no-user']).stdout.replace(/\n$/, '');
  assert.equal(actual, block('$ memfresh --root /tmp/memfresh-demo/repo'));
});

test('README clean-demo block matches a real run', () => {
  const d = makeDemo('clean');
  const actual = run(['--root', d.repo, '--no-user', '--ci']).stdout.replace(/\n$/, '');
  assert.equal(actual, block('$ memfresh --root /tmp/memfresh-demo-clean/repo'));
});

test('README states the facts the code enforces', () => {
  assert.match(readme, /MIT\. Copyright \(c\) 2026 Bosco Foulsham/);
  for (const s of ['## Why', '## Real output', '## Quickstart', '## Usage', '## Configuration', '## How it works', '## Limits', '## Contributing', '## License']) assert.ok(readme.includes(s), s);
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
  assert.ok(readme.includes(`memfresh-${pkg.version}.tgz`));
  assert.ok(fs.readFileSync(path.join(REPO, 'CHANGELOG.md'), 'utf8').includes(`## ${pkg.version}`));
});
