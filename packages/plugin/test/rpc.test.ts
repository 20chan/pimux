import assert from 'node:assert/strict';
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { RpcProcess } from '../src/rpc.ts';

test('a keeper whose socket file exists but does not listen yet is retried, not given up on', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pimux-rpc-'));
  const path = join(dir, 'k.sock');
  // A file that isn't listening yet: connecting to it is refused, as in the keeper's bind-to-listen gap.
  await writeFile(path, '');
  const server = createServer((socket) =>
    socket.write(`${JSON.stringify({ type: 'keeper', pid: 4242 })}\n`),
  );
  setTimeout(async () => {
    await unlink(path);
    server.listen(path);
  }, 300);
  try {
    const rpc = await RpcProcess.attachListening(
      path,
      () => {},
      Date.now() + 5000,
    );
    assert.equal(rpc.pid, 4242);
    rpc.detach();
    await assert.rejects(
      RpcProcess.attachListening(join(dir, 'none.sock'), () => {}, Date.now()),
      /ENOENT/,
    );
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
