import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatBytes } from '../src/lib/utils/bytes.ts';

test('formatBytes: binary units, one decimal below 10', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(812), '812 B');
  assert.equal(formatBytes(1023), '1023 B');
  assert.equal(formatBytes(1024), '1 KB');
  assert.equal(formatBytes(4300), '4.2 KB');
  assert.equal(formatBytes(87 * 1024 ** 2 + 5000), '87 MB');
  assert.equal(formatBytes(1.34 * 1024 ** 3), '1.3 GB');
});
