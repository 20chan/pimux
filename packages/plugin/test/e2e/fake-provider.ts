import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

// Loaded with -e in e2e runs: points pi at fake-llm.ts, and /asktest opens a dialog.
export default function (pi: ExtensionAPI) {
  pi.registerCommand('asktest', {
    handler: async (_args, ctx) => {
      const ok = await ctx.ui.confirm('Proceed?', 'from the e2e test');
      pi.sendMessage({
        customType: 'asktest',
        content: `answer: ${ok}`,
        display: true,
      });
    },
  });
  // What @pi-plugins/fast-mode does on /fast: its "fast-mode" footer segment in the shared registry, and a notice.
  pi.registerCommand('fasttest', {
    handler: async (_args, ctx) => {
      const store = globalThis as Record<symbol, Map<string, unknown>>;
      const key = Symbol.for('@pi-plugins/statusline-registry');
      store[key] ??= new Map();
      const on = !store[key].has('fast-mode');
      if (on) {
        store[key].set('fast-mode', { text: '[fast mode]', align: 'right' });
      } else {
        store[key].delete('fast-mode');
      }
      ctx.ui.notify(`Fast mode is ${on ? 'on' : 'off'}.`, 'info');
    },
  });
  // What pi-subagents does when a background run ends: its result as a hidden message that wakes the session.
  pi.registerCommand('subagenttest', {
    handler: async () => {
      pi.sendMessage(
        {
          customType: 'subagent-notify',
          content:
            'Background task completed: **worker**\n\nworker:\nThe subagent did the work.',
          display: false,
          details: {
            runs: [{ agent: 'worker', status: 'completed', durationMs: 65000 }],
          },
        },
        { triggerTurn: true },
      );
    },
  });
  pi.registerProvider('fake', {
    baseUrl: `http://127.0.0.1:${process.env.FAKE_LLM_PORT ?? 5499}/v1`,
    apiKey: 'fake',
    api: 'openai-completions',
    models: [
      {
        id: 'echo',
        name: 'Echo',
        reasoning: false,
        input: ['text', 'image'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 100_000,
        maxTokens: 4096,
      },
    ],
  });
}
