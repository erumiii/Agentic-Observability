import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('README points to the implementation plan and decision directory', () => {
  const readme = readFileSync('README.md', 'utf8');

  assert.match(readme, /docs\/decisions\//);
  assert.match(readme, /docs\/superpowers\/plans\//);
});
