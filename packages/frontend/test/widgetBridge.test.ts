import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  bridgeMessage,
  CHANNEL,
  frameHeight,
  widgetSendText,
} from '../src/lib/widgetBridge.ts';

test('bridge messages: only well-formed ones on the channel', () => {
  assert.deepEqual(bridgeMessage({ channel: CHANNEL, kind: 'ready' }), {
    kind: 'ready',
  });
  assert.deepEqual(
    bridgeMessage({
      channel: CHANNEL,
      kind: 'change',
      id: '1-a',
      ops: [['d', ['x']]],
    }),
    { kind: 'change', id: '1-a', ops: [['d', ['x']]] },
  );
  for (const bad of [
    null,
    'ready',
    { kind: 'ready' },
    { channel: 'other', kind: 'ready' },
    { channel: CHANNEL, kind: 'run', code: 'x' },
    { channel: CHANNEL, kind: 'change', id: '1', ops: [] },
    { channel: CHANNEL, kind: 'change', id: 'x'.repeat(65), ops: [1] },
    { channel: CHANNEL, kind: 'send', id: '1', json: '' },
    {
      channel: CHANNEL,
      kind: 'send',
      id: '1',
      json: 'x'.repeat(64 * 1024 + 1),
    },
    { channel: CHANNEL, kind: 'height', px: Number.NaN },
    { channel: CHANNEL, kind: 'presence-set', json: 'x'.repeat(4097) },
    { channel: CHANNEL, kind: 'answer', id: '', ok: true },
    { channel: CHANNEL, kind: 'answer', id: '1', ok: true, json: 5 },
  ]) {
    assert.equal(bridgeMessage(bad), undefined, JSON.stringify(bad));
  }
  const error = bridgeMessage({
    channel: CHANNEL,
    kind: 'error',
    text: 'e'.repeat(5000),
  });
  assert.equal(error?.kind === 'error' && error.text.length, 2000);
  assert.deepEqual(
    bridgeMessage({ channel: CHANNEL, kind: 'answer', id: 'a', ok: true }),
    { kind: 'answer', id: 'a', ok: true, json: undefined },
  );
  assert.deepEqual(
    bridgeMessage({ channel: CHANNEL, kind: 'answer', id: 'a', ok: 1 }),
    { kind: 'answer', id: 'a', ok: false, error: 'failed' },
  );
});

test('a send reads as a tagged prompt; heights stay in bounds', () => {
  assert.equal(
    widgetSendText('poll', 3, '{"choice":"B"}'),
    '<widget-send widget="poll" version="3">\n{"choice":"B"}\n</widget-send>',
  );
  assert.deepEqual(
    [frameHeight(10), frameHeight(300), frameHeight(5000)],
    [80, 300, 640],
  );
});
