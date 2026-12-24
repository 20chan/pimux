import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  describe,
  isMcpStatus,
  mcpConfig,
  parseStatus,
  saveServer,
  toolPrefix,
} from '../src/mcp.ts';

test("parseStatus reads pi's /mcp status lines", () => {
  const { states, errors } = parseStatus(
    [
      'github: connected, 38 tools (deferred)',
      'sentry: needs sign-in, run /mcp login sentry (codemode)',
      'pg: failed (codemode)',
      '    spawn uvx ENOENT',
      '    stderr: uvx: not found',
      'jira: disabled (codemode)',
      'docs: disconnected, reconnects on next call (direct)',
      'config error: ~/.pi/agent/mcp.json: "x": sse is not supported',
    ].join('\n'),
  );
  assert.deepEqual(states.get('github'), {
    state: 'connected',
    tools: 38,
    enabled: true,
  });
  assert.equal(states.get('sentry')?.state, 'needs-auth');
  assert.equal(
    states.get('pg')?.error,
    'spawn uvx ENOENT\nstderr: uvx: not found',
  );
  assert.deepEqual(states.get('jira'), {
    state: undefined,
    tools: 0,
    enabled: false,
  });
  assert.equal(states.get('docs')?.state, 'disconnected');
  assert.equal(errors.length, 1);
  assert.equal(
    parseStatus('No MCP servers configured. Add them to x or .pi/mcp.json.')
      .states.size,
    0,
  );
  assert.equal(toolPrefix('dev-radius'), 'mcp__dev_radius__');
});

test('mcpConfig: a project entry replaces the user one, or only overrides enabled and exposure; saves keep the rest', async () => {
  const agent = await mkdtemp(join(tmpdir(), 'pimux-mcp-'));
  const cwd = join(agent, 'project');
  await mkdir(join(cwd, '.pi'), { recursive: true });
  await writeFile(
    join(agent, 'mcp.json'),
    JSON.stringify({
      other: 1,
      mcpServers: {
        docs: {
          url: 'https://example.com/mcp',
          // biome-ignore lint/suspicious/noTemplateCurlyInString: mcp.json's own variable syntax
          headers: { Authorization: 'Bearer ${T}' },
        },
        tools: { command: 'uvx', args: ['tools-mcp'], env: { KEY: 'secret' } },
      },
    }),
  );
  await writeFile(
    join(cwd, '.pi', 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        tools: { enabled: false },
        sentry: { url: 'https://mcp.sentry.dev/mcp' },
      },
    }),
  );
  const untrusted = await mcpConfig(agent, cwd, false);
  assert.deepEqual([...untrusted.keys()], ['docs', 'tools']);
  const servers = await mcpConfig(agent, cwd, true);
  const tools = servers.get('tools');
  assert.ok(tools);
  const shown = describe('tools', tools);
  assert.deepEqual(
    [shown.enabled, shown.source, shown.transport, shown.kind],
    [false, 'user', 'uvx tools-mcp', 'stdio'],
  );
  assert.ok(!JSON.stringify(shown).includes('secret'), 'env is never shown');
  assert.equal(
    tools.file,
    join(cwd, '.pi', 'mcp.json'),
    'saved to the override',
  );
  const docs = servers.get('docs');
  const sentry = servers.get('sentry');
  assert.ok(docs && sentry);
  assert.equal(
    describe('docs', docs).oauth,
    false,
    'an Authorization header: no sign-in',
  );
  assert.equal(describe('sentry', sentry).oauth, true);
  assert.equal(describe('sentry', sentry).source, 'project');

  await saveServer(join(agent, 'mcp.json'), 'docs', { exposure: 'direct' });
  const saved = JSON.parse(await readFile(join(agent, 'mcp.json'), 'utf8'));
  assert.equal(saved.other, 1);
  assert.deepEqual(saved.mcpServers.docs.exposure, 'direct');
  assert.equal(saved.mcpServers.docs.url, 'https://example.com/mcp');
});

test("isMcpStatus takes pi's /mcp status, not other notices", () => {
  assert.ok(isMcpStatus('github: connected, 38 tools (deferred)'));
  assert.ok(isMcpStatus('No MCP servers configured. Add them to x.'));
  assert.ok(!isMcpStatus('Fast mode is on for Coder.'));
  assert.ok(!isMcpStatus('Reconnected to MCP server "x" (connected, 1 tool).'));
});
