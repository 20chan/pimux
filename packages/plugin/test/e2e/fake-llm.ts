import { createServer, type Server } from 'node:http';

/**
 * Minimal OpenAI-compatible chat completions stream. Replies "echo: <last user text>" in small
 * chunks with `delayMs` between them, so tests can observe a busy agent.
 * A prompt "read <path>" makes it call pi's read tool on that path first (image tool output), and
 * "tool <name> <json>" calls any tool with those arguments.
 */
export function startFakeLlm(port: number, delayMs = 100): Promise<Server> {
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) {
      body += chunk;
    }
    if (!req.url?.endsWith('/chat/completions')) {
      res.writeHead(404).end();
      return;
    }
    const request = JSON.parse(body) as {
      messages: { role: string; content: unknown }[];
    };
    const last = [...request.messages].reverse().find((m) => m.role === 'user');
    const text =
      typeof last?.content === 'string'
        ? last.content
        : ((last?.content as { type: string; text?: string }[]) ?? [])
            .map((c) => (c.type === 'text' ? c.text : `[${c.type}]`))
            .join(' ');
    const reply = `echo: ${text}`;

    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (data: unknown) =>
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    const id = `chatcmpl-${Date.now()}`;

    // "tool <name> <json>" calls that tool once with those arguments.
    const toolCall = /^tool (\w+) (\{.*\})$/s.exec(text.trim());
    const readPath = /^read (\S+)$/.exec(text.trim())?.[1];
    const call = toolCall
      ? { name: toolCall[1], arguments: toolCall[2] }
      : readPath
        ? { name: 'read', arguments: JSON.stringify({ path: readPath }) }
        : null;
    if (call && request.messages.at(-1)?.role === 'user') {
      send({
        id,
        object: 'chat.completion.chunk',
        model: 'echo',
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: `call_${Date.now()}`,
                  type: 'function',
                  function: call,
                },
              ],
            },
          },
        ],
      });
      send({
        id,
        object: 'chat.completion.chunk',
        model: 'echo',
        choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
      });
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    const chunks = reply.match(/.{1,6}/gs) ?? [''];
    for (const piece of chunks) {
      send({
        id,
        object: 'chat.completion.chunk',
        model: 'echo',
        choices: [{ index: 0, delta: { content: piece } }],
      });
      await new Promise((r) => setTimeout(r, delayMs));
    }
    send({
      id,
      object: 'chat.completion.chunk',
      model: 'echo',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    });
    send({
      id,
      object: 'chat.completion.chunk',
      model: 'echo',
      choices: [],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
    res.write('data: [DONE]\n\n');
    res.end();
  });
  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}
