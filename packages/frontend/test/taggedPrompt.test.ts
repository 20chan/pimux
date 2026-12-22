import assert from 'node:assert/strict';
import { test } from 'node:test';
import { taggedPrompt, untag } from '../src/lib/taggedPrompt.ts';
import { widgetSendText } from '../src/lib/widgetBridge.ts';

const agent =
  '<agent-message from-host="cindy" from-session="s1" from-title="a &quot;b&quot; &lt;c&gt;" reply="true">\nhi\nthere\n</agent-message>';

test('agent messages and widget sends parse; other text does not', () => {
  assert.deepEqual(taggedPrompt(agent), {
    kind: 'agent',
    fromHost: 'cindy',
    fromSession: 's1',
    fromTitle: 'a "b" <c>',
    reply: true,
    body: 'hi\nthere',
  });
  assert.deepEqual(taggedPrompt(widgetSendText('poll', 3, '{"a":1}')), {
    kind: 'widget',
    widget: 'poll',
    version: 3,
    json: '{"a":1}',
  });
  assert.equal(
    taggedPrompt('<agent-message from-host="x">\nno end'),
    undefined,
  );
  assert.equal(taggedPrompt('plain'), undefined);
});

test('previews say who sent it, also when clipped', () => {
  assert.equal(untag(agent), 'cindy agent: hi\nthere');
  assert.equal(
    untag(
      '<agent-message from-host="cindy" from-session="s1">\nHi, this is ano',
    ),
    'cindy agent: Hi, this is ano',
  );
  assert.equal(
    untag('<agent-message from-host="cindy" from-session="01a29d3e-abb8-71bd'),
    'cindy agent: …',
  );
  assert.equal(untag(widgetSendText('poll', 3, '{}')), 'widget poll: {}');
  assert.equal(untag('plain'), 'plain');
});
