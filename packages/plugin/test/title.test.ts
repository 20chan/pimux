import assert from 'node:assert/strict';
import { test } from 'node:test';
import { firstUserText } from '../src/mirror.ts';

test("another agent's message titles by who sent it and what it says", () => {
  const text =
    '<agent-message from-host="cindy" from-session="s1" from-title="prep">\nCheck the release notes\n</agent-message>';
  assert.equal(
    firstUserText({ role: 'user', content: [{ type: 'text', text }] }),
    'cindy agent: Check the release notes',
  );
  assert.equal(
    firstUserText({ role: 'user', content: 'plain prompt' }),
    'plain prompt',
  );
});
