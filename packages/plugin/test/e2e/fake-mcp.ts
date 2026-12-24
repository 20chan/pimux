// A stdio MCP server with one tool, for the e2e: just what pi's client asks (initialize, tools/list, ping).
import { createInterface } from 'node:readline';

const reply = (id: unknown, result: unknown) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) {
    continue;
  }
  const m = JSON.parse(line) as {
    id?: unknown;
    method: string;
    params?: { protocolVersion?: string };
  };
  if (m.id === undefined) {
    continue; // notifications
  }
  switch (m.method) {
    case 'initialize':
      reply(m.id, {
        protocolVersion: m.params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'fake-mcp', version: '1.0.0' },
      });
      break;
    case 'tools/list':
      reply(m.id, {
        tools: [
          {
            name: 'echo',
            description: 'Says it back',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      });
      break;
    default:
      if (m.method === 'ping' || m.method.endsWith('/list')) {
        reply(
          m.id,
          m.method === 'ping' ? {} : { [m.method.split('/')[0]]: [] },
        );
      } else {
        process.stdout.write(
          `${JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'not found' } })}\n`,
        );
      }
  }
}
