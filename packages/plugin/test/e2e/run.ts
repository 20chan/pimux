// End-to-end: real Aggregator.Api + real pi (RPC mode) + fake LLM.
// Usage: dotnet build && node packages/plugin/test/e2e/run.ts
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import { MAYBE_OPEN } from '@pi-aggregator/protocol';
import { piProcessesIn } from '../../src/sessions.ts';
import { startFakeLlm } from './fake-llm.ts';
import {
  HOST_ENTRY,
  makeAgentDir,
  REPO,
  type Rpc,
  serverCli,
  sleep,
  startPi,
  startServer,
  stopKept,
  Web,
  waitFor,
} from './harness.ts';

type Summary = {
  id: string;
  hostId: string;
  connected: boolean;
  live: { busy: boolean } | null;
  status: string;
  name: string | null;
  cwd: string;
  model: string | null;
  updatedAt?: string;
};
type EntryRow = {
  seq: number;
  entry: {
    id: string;
    type: string;
    message?: { role: string; content: unknown; stopReason?: string };
  };
};

const text = (content: unknown) =>
  typeof content === 'string'
    ? content
    : (content as { type: string; text?: string }[])
        .map((c) => c.text ?? '')
        .join('');

const llm = await startFakeLlm(5499, 60);
const server = await startServer(5401);
const web = new Web(server.url);
const failures: string[] = [];

async function step(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    console.log(`✔ ${name}`);
  } catch (e) {
    failures.push(name);
    console.log(`✘ ${name}\n  ${e instanceof Error ? e.stack : e}`);
  }
}

let pi: Awaited<ReturnType<typeof startPi>> | undefined;
let dirs: Awaited<ReturnType<typeof makeAgentDir>> | undefined;
let daemon: ChildProcess | undefined;
let daemonLog = '';
let session: Summary | undefined;
const entriesOf = async () =>
  web.req<EntryRow[]>(
    'GET',
    `/api/hosts/${session?.hostId}/sessions/${session?.id}/entries`,
  );

let hostToken = '';
// AUTH_USERNAME / AUTH_PASSWORD from the harness: the admin from the first start.
const admin = new Web(server.url);

try {
  await web.login('alice');
  assert.equal(await admin.passwordLogin('admin', 'admin-password'), 204);

  await step('pair a host with a one-time code', async () => {
    const { code } = await web.req<{ code: string }>(
      'POST',
      '/api/hosts/pairing-codes',
    );
    const paired = await web.req<{ hostId: string; token: string }>(
      'POST',
      '/api/hosts/pair',
      { code, hostName: 'e2e' },
    );
    assert.ok(paired.token.length > 30);
    hostToken = paired.token;
    await assert.rejects(
      web.req('POST', '/api/hosts/pair', { code, hostName: 'again' }),
      /invalid or expired/,
    );
    dirs = await makeAgentDir({
      url: server.url,
      hostId: paired.hostId,
      hostName: 'e2e',
      token: paired.token,
    });
    pi = await startPi(dirs);
  });

  await step('session appears live with metadata', async () => {
    session = await waitFor('session', async () =>
      (await web.req<Summary[]>('GET', '/api/sessions')).find(
        (s) => s.connected,
      ),
    );
    assert.equal(session.model, 'fake/echo');
    assert.ok(session.cwd.includes('agg-e2e-pi-'));
  });

  await step('a prompt is mirrored: entries, deltas, busy state', async () => {
    assert.ok(pi && session);
    const sse = web.sse(
      `/api/hosts/${session.hostId}/sessions/${session.id}/events`,
    );
    await waitFor('sse state', async () =>
      sse.events.some((e) => e.event === 'state'),
    );

    await pi.request({ type: 'prompt', message: 'hello there' });
    await waitFor('settled', async () => pi?.count('agent_settled'));

    const entries = await waitFor('entries', async () => {
      const rows = await entriesOf();
      return rows.some((r) => r.entry.message?.role === 'assistant') && rows;
    });
    const user = entries.find((r) => r.entry.message?.role === 'user');
    const assistant = entries.find(
      (r) => r.entry.message?.role === 'assistant',
    );
    assert.equal(text(user?.entry.message?.content), 'hello there');
    assert.equal(text(assistant?.entry.message?.content), 'echo: hello there');

    await waitFor(
      'sse entries',
      async () => sse.events.filter((e) => e.event === 'entry').length >= 2,
    );
    assert.ok(
      sse.events.some((e) => e.event === 'delta'),
      'streamed deltas',
    );
    // The reply's saved entry comes before its live copy is cleared: no moment shows neither.
    const reply = sse.events.findIndex(
      (e) =>
        e.event === 'entry' &&
        (e.data as { entry: { message?: { role?: string } } }).entry.message
          ?.role === 'assistant',
    );
    // The clear after the reply streamed (the prompt's own message end clears too, earlier).
    const lastLive = sse.events.findLastIndex(
      (e) => e.event === 'delta' && (e.data as { message?: unknown }).message,
    );
    const cleared = sse.events.findIndex(
      (e, i) =>
        i > lastLive &&
        e.event === 'delta' &&
        (e.data as { message?: unknown }).message === null,
    );
    assert.ok(
      reply >= 0 && cleared > reply,
      `entry ${reply} before the live copy is cleared ${cleared}`,
    );
    const busy = sse.events
      .filter((e) => e.event === 'state')
      .map((e) => (e.data as Summary).live?.busy);
    assert.ok(
      busy.includes(true) && busy.at(-1) === false,
      `busy went true then false: ${busy}`,
    );
    // pi's context estimate reaches the web (the fake model has a 100k window).
    const last = sse.events.filter((e) => e.event === 'state').at(-1);
    const context = (
      last?.data as { live?: { context?: { window: number } } } | undefined
    )?.live?.context;
    assert.equal(context?.window, 100_000);
    sse.stop();
  });

  await step('SSE resumes after Last-Event-ID without duplicates', async () => {
    const all = await entriesOf();
    const sse = web.sse(
      `/api/hosts/${session?.hostId}/sessions/${session?.id}/events?after=${all[0].seq}`,
    );
    await waitFor('backlog', async () =>
      sse.events.some((e) => e.event === 'state'),
    );
    const seqs = sse.events
      .filter((e) => e.event === 'entry')
      .map((e) => Number(e.id));
    assert.deepEqual(
      seqs,
      all.slice(1).map((r) => r.seq),
    );
    sse.stop();
  });

  await step(
    'entries page from the end, from a start, and as a prompt index',
    async () => {
      const all = await entriesOf();
      const page = (q: string) =>
        web.req<EntryRow[]>(
          'GET',
          `/api/hosts/${session?.hostId}/sessions/${session?.id}/entries?${q}`,
        );
      const seqs = (rows: EntryRow[]) => rows.map((r) => r.seq);
      assert.deepEqual(seqs(await page('limit=2')), seqs(all.slice(-2)));
      assert.deepEqual(
        seqs(await page(`before=${all.at(-1)?.seq}&limit=2`)),
        seqs(all.slice(-3, -1)),
      );
      assert.deepEqual(
        seqs(await page(`after=${all[0].seq}&limit=2&first=true`)),
        seqs(all.slice(1, 3)),
      );
      const prompts = await page('role=user');
      assert.ok(
        prompts.length > 0 &&
          prompts.every((r) => r.entry.message?.role === 'user'),
      );
      await assert.rejects(page('limit=0'), /400/);
    },
  );

  await step('transcripts are encrypted at rest', async () => {
    const { execFileSync } = await import('node:child_process');
    const { readdirSync } = await import('node:fs');
    const file = readdirSync(`${server.dbDir}/users`).find((f) =>
      f.endsWith('.db'),
    );
    const dump = execFileSync('sqlite3', [
      `${server.dbDir}/users/${file}`,
      '.dump',
    ]).toString();
    assert.ok(
      !dump.includes('hello there') && !dump.includes('agg-e2e-pi-'),
      'plaintext found in user db',
    );
  });

  const base = () => `/api/hosts/${session?.hostId}/sessions/${session?.id}`;
  const userTexts = async () =>
    (await entriesOf())
      .filter((r) => r.entry.message?.role === 'user')
      .map((r) => text(r.entry.message?.content));
  const waitIdle = async () =>
    await waitFor('idle', async () => {
      const s = await web.req<Summary>('GET', base());
      return s.live && !s.live.busy;
    });

  type Queue = { mode: string; text: string }[];
  const state = () =>
    web.req<
      Summary & {
        live: { busy: boolean; queue?: Queue; queuePaused?: boolean } | null;
      }
    >('GET', base());
  const waitBusy = () =>
    waitFor('busy', async () => (await state()).live?.busy);
  const prompt = (t: string, deliverAs: 'steer' | 'followUp') =>
    web.req<{ delivered: string }>('POST', `${base()}/prompt`, {
      text: t,
      deliverAs,
    });
  // What pi itself reports as queued (RPC queue_update): the list its terminal UI shows.
  const piQueued = () =>
    (pi?.records ?? [])
      .filter((r) => r.type === 'queue_update')
      .flatMap((r) => [
        ...(r.steering as string[]),
        ...(r.followUp as string[]),
      ]);

  await step('web prompt starts a run when idle', async () => {
    await prompt('from the phone', 'followUp');
    await waitFor('reply', async () =>
      (await entriesOf()).some(
        (r) => text(r.entry.message?.content ?? '') === 'echo: from the phone',
      ),
    );
    await waitIdle();
  });

  type QItem = { mode: string; text: string; id?: string };
  const queueOf = async () => ((await state()).live?.queue ?? []) as QItem[];
  const op = (id: string, name: string, t?: string) =>
    web.req('POST', `${base()}/queue/${id}`, { op: name, text: t });
  // What the terminal shows for the plugin's queue: the last widget pi was asked to draw.
  const terminalWidget = () =>
    (pi?.records ?? [])
      .filter(
        (r) =>
          r.type === 'extension_ui_request' &&
          r.method === 'setWidget' &&
          r.widgetKey === 'agg-queue',
      )
      .at(-1)?.widgetLines as string[] | undefined;

  await step(
    'follow-ups wait in the plugin queue, show in the terminal widget, run in order',
    async () => {
      const long = `slow ${'x'.repeat(90)}`;
      await prompt(long, 'followUp');
      await waitBusy();
      for (const t of ['q1', 'q2']) {
        assert.equal((await prompt(t, 'followUp')).delivered, 'followUp');
      }
      const shown = await waitFor('web shows the queue', async () => {
        const q = await queueOf();
        return q.length === 2 && q;
      });
      assert.deepEqual(
        shown.map((q) => [q.mode, q.text, Boolean(q.id)]),
        [
          ['followUp', 'q1', true],
          ['followUp', 'q2', true],
        ],
      );
      await waitFor('terminal widget', async () =>
        ['Follow-up: q1', 'Follow-up: q2'].every((l) =>
          terminalWidget()?.includes(l),
        ),
      );
      assert.ok(!piQueued().includes('q1'), "not in pi's own queue");
      await waitFor(
        'drained',
        async () => (await userTexts()).includes('q2'),
        30_000,
      );
      await waitIdle();
      assert.deepEqual((await userTexts()).slice(-3), [long, 'q1', 'q2']);
      await waitFor('queue empty', async () => (await queueOf()).length === 0);
      await waitFor(
        'widget cleared',
        async () => terminalWidget() === undefined,
      );
    },
  );

  await step(
    'manage the queue from the web: edit, reorder, remove, send now',
    async () => {
      await prompt(`busy ${'m'.repeat(260)}`, 'followUp');
      await waitBusy();
      for (const t of ['one', 'two', 'three', 'four']) {
        await prompt(t, 'followUp');
      }
      let q = await waitFor('queued', async () => {
        const list = await queueOf();
        return list.length === 4 && list;
      });
      const id = (t: string) => q.find((i) => i.text === t)?.id as string;
      await op(id('two'), 'edit', 'two edited');
      await op(id('three'), 'up');
      await op(id('one'), 'remove');
      await op(id('four'), 'steer');
      q = await queueOf();
      assert.deepEqual(
        q.filter((i) => i.id).map((i) => i.text),
        ['three', 'two edited'],
      );
      // "send now" hands it to pi as steering, until pi delivers it.
      assert.ok(
        q.some((i) => i.mode === 'steer' && i.text === 'four' && !i.id) ||
          (await userTexts()).includes('four'),
      );
      await assert.rejects(op(id('one'), 'remove'), /already sent or removed/);
      await waitFor(
        'steered before the follow-ups',
        async () => (await userTexts()).includes('four'),
        30_000,
      );
      await waitFor(
        'drained',
        async () => (await userTexts()).includes('two edited'),
        30_000,
      );
      await waitIdle();
      const texts = await userTexts();
      assert.deepEqual(texts.slice(-3), ['four', 'three', 'two edited']);
      assert.ok(!texts.includes('one') && !texts.includes('two'));
    },
  );

  await step(
    'prompts queued on the pi side (terminal / RPC) are managed the same way',
    async () => {
      await prompt(`busy ${'w'.repeat(90)}`, 'followUp');
      await waitBusy();
      pi?.send({
        type: 'prompt',
        message: 'typed in the terminal',
        streamingBehavior: 'followUp',
      });
      const item = await waitFor('web sees it', async () =>
        (await queueOf()).find(
          (q) => q.text === 'typed in the terminal' && q.id,
        ),
      );
      await op(
        item.id as string,
        'edit',
        'typed in the terminal, edited on the web',
      );
      await waitFor(
        'delivered',
        async () =>
          (await userTexts()).includes(
            'typed in the terminal, edited on the web',
          ),
        30_000,
      );
      await waitIdle();
    },
  );

  await step('steer goes into the running turn', async () => {
    await prompt(`steer-me ${'y'.repeat(90)}`, 'followUp');
    await waitBusy();
    assert.equal((await prompt('steered', 'steer')).delivered, 'steer');
    await waitFor(
      'steered reply',
      async () =>
        (await entriesOf()).some(
          (r) => text(r.entry.message?.content ?? '') === 'echo: steered',
        ),
      30_000,
    );
    await waitIdle();
  });

  await step(
    'stop takes the queued follow-ups back for the composer (Esc in pi)',
    async () => {
      await prompt(`abort-me ${'z'.repeat(200)}`, 'followUp');
      await waitBusy();
      await prompt('take me back', 'followUp');
      await waitFor('queued', async () =>
        (await queueOf()).some((q) => q.text === 'take me back'),
      );
      const restored = await web.req<{ followUp: string[] }>(
        'POST',
        `${base()}/abort`,
        { restoreQueue: true },
      );
      assert.deepEqual(restored.followUp, ['take me back']);
      await waitIdle();
      await new Promise((r) => setTimeout(r, 1500));
      assert.deepEqual(await queueOf(), []);
      assert.ok(!(await userTexts()).includes('take me back'));
    },
  );

  await step(
    'a stop from the terminal pauses the queue until resumed, as in pi',
    async () => {
      await prompt(`abort-me-too ${'z'.repeat(200)}`, 'followUp');
      await waitBusy();
      await prompt('after the stop', 'followUp');
      await waitFor('queued', async () =>
        (await queueOf()).some((q) => q.text === 'after the stop'),
      );
      await pi?.request({ type: 'abort' });
      await waitIdle();
      await waitFor(
        'paused',
        async () => (await state()).live?.queuePaused === true,
      );
      await new Promise((r) => setTimeout(r, 2000));
      assert.ok(
        !(await userTexts()).includes('after the stop'),
        'not sent while paused',
      );
      await op('all', 'resume');
      await waitFor(
        'resumed and ran',
        async () => (await userTexts()).includes('after the stop'),
        30_000,
      );
      await waitIdle();
      const assistants = (await entriesOf()).filter(
        (r) => r.entry.message?.role === 'assistant',
      );
      assert.ok(
        assistants.some((r) => r.entry.message?.stopReason === 'aborted'),
      );
    },
  );

  await step('models are listed from the host', async () => {
    const { models } = await web.req<{ models: { id: string }[] }>(
      'GET',
      `${base()}/models`,
    );
    assert.ok(models.some((m) => m.id === 'fake/echo'));
    await web.req('POST', `${base()}/model`, { model: 'fake/echo' });
  });

  let firstCreatedAt = '';
  await step(
    'session summary: title, header creation time, prompt count',
    async () => {
      const s = await web.req<
        Summary & {
          title: string;
          createdAt: string;
          prompts: number;
          activeMs: number;
        }
      >('GET', base());
      assert.equal(s.title, 'hello there');
      assert.equal(s.prompts, (await userTexts()).length);
      // Prompt → last reply, summed: well under the time since the session started.
      const span = Date.now() - new Date(s.createdAt).getTime();
      assert.ok(
        s.activeMs > 0 && s.activeMs < span,
        `${s.activeMs} of ${span}`,
      );
      const state = (await pi?.request({ type: 'get_state' })) as {
        data: { sessionFile: string };
      };
      const { readFile } = await import('node:fs/promises');
      const header = JSON.parse(
        (await readFile(state.data.sessionFile, 'utf8')).split('\n')[0],
      );
      assert.equal(new Date(s.createdAt).toISOString(), header.timestamp);
      firstCreatedAt = header.timestamp;
    },
  );

  const summaryName = async () => (await web.req<Summary>('GET', base())).name;
  const piName = async () =>
    (
      (await (pi as Rpc).request({ type: 'get_state' })) as {
        data: { sessionName?: string };
      }
    ).data.sessionName;

  await step(
    'renaming on the web sets the name in pi itself (like /name)',
    async () => {
      await web.req('POST', `${base()}/name`, {
        name: '  payment\nrefactor  ',
      });
      assert.equal(await piName(), 'payment refactor');
      await waitFor(
        'web name',
        async () => (await summaryName()) === 'payment refactor',
      );
      const row = (await web.req<Summary[]>('GET', '/api/sessions')).find(
        (x) => x.id === session?.id,
      );
      assert.equal(row?.name, 'payment refactor');
    },
  );

  await step(
    '/name in pi shows on the web; an empty name clears it',
    async () => {
      await pi?.request({
        type: 'set_session_name',
        name: 'named in the terminal',
      });
      await waitFor(
        'terminal name on the web',
        async () => (await summaryName()) === 'named in the terminal',
      );
      await web.req('POST', `${base()}/name`, { name: '' });
      await waitFor('cleared', async () => (await summaryName()) === null);
      assert.equal(await piName(), undefined);
    },
  );

  await step('retention is server-wide and admin-only', async () => {
    await assert.rejects(
      web.req('PUT', '/api/admin/retention', { days: 30 }),
      /403/,
    );
    await assert.rejects(
      admin.req('PUT', '/api/admin/retention', { days: 0 }),
      /400/,
    );
    await admin.req('PUT', '/api/admin/retention', { days: 30 });
    assert.deepEqual(await admin.req('GET', '/api/admin/retention'), {
      days: 30,
    });
    await admin.req('PUT', '/api/admin/retention', { days: null });
    await assert.rejects(web.req('DELETE', base()), /409/);
  });

  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );

  await step(
    'image prompt: upload, send, stored as an encrypted artifact',
    async () => {
      const { id } = await web.upload(
        `${base()}/artifacts`,
        PNG,
        'image/png',
        'dot.png',
      );
      await web.req('POST', `${base()}/prompt`, {
        text: 'look',
        artifactIds: [id],
        deliverAs: 'followUp',
      });
      const row = await waitFor('image entry', async () =>
        (await entriesOf()).find(
          (r) =>
            r.entry.message?.role === 'user' &&
            Array.isArray(r.entry.message.content) &&
            text(r.entry.message.content) === 'look',
        ),
      );
      const image = (
        (row.entry.message?.content ?? []) as {
          type: string;
          artifactId?: string;
          data?: string;
        }[]
      ).find((c) => c.type === 'image');
      assert.ok(
        image?.artifactId && !image.data,
        'image moved out of the entry',
      );
      assert.deepEqual(
        await web.bytes(`${base()}/artifacts/${image.artifactId}`),
        PNG,
      );
      const { readdirSync, readFileSync } = await import('node:fs');
      const files = readdirSync(`${server.dbDir}/artifacts`, {
        recursive: true,
        withFileTypes: true,
      }).filter((f) => f.isFile());
      assert.ok(files.length > 0);
      for (const f of files) {
        assert.ok(
          !readFileSync(`${f.parentPath}/${f.name}`).includes(
            PNG.subarray(0, 8),
          ),
          'artifact stored in plaintext',
        );
      }
      await waitIdle();
    },
  );

  await step(
    'file prompt: a non-image attachment is written on the machine and named in the prompt',
    async () => {
      const notes = Buffer.from('line one\nline two\n');
      const { id } = await web.upload(
        `${base()}/artifacts`,
        notes,
        'text/plain',
        'notes.txt',
      );
      await web.req('POST', `${base()}/prompt`, {
        text: 'read this',
        artifactIds: [id],
        deliverAs: 'followUp',
      });
      const row = await waitFor('file prompt entry', async () =>
        (await entriesOf()).find(
          (r) =>
            r.entry.message?.role === 'user' &&
            text(r.entry.message.content ?? '').includes('Attached files'),
        ),
      );
      const prompt = text(row.entry.message?.content ?? '');
      assert.match(
        prompt,
        /^read this\n\nAttached files \(on this machine\):\n- /,
      );
      const path = /- (\S+) \(notes\.txt, 18 bytes\)/.exec(prompt)?.[1];
      assert.ok(path, prompt);
      const { readFileSync } = await import('node:fs');
      assert.deepEqual(readFileSync(path), notes);
      await waitIdle();
    },
  );

  await step(
    'images from the agent (read tool on a real PNG) are stored as artifacts and served',
    async () => {
      const icon = join(REPO, 'packages/frontend/public/icon-512.png');
      await web.req('POST', `${base()}/prompt`, {
        text: `read ${icon}`,
        deliverAs: 'followUp',
      });
      const row = await waitFor('tool image', async () =>
        (await entriesOf()).find(
          (r) =>
            r.entry.message?.role === 'toolResult' &&
            JSON.stringify(r.entry.message.content).includes('"artifactId"'),
        ),
      );
      const image = (
        (row.entry.message?.content ?? []) as {
          type: string;
          artifactId?: string;
          data?: string;
        }[]
      ).find((c) => c.type === 'image');
      assert.ok(image?.artifactId && !image.data);
      const served = await web.bytes(`${base()}/artifacts/${image.artifactId}`);
      const { readFile } = await import('node:fs/promises');
      assert.deepEqual(served, await readFile(icon));
      await waitIdle();
    },
  );

  await step(
    'files tab: an upload shows once a prompt sent it; one taken out of the composer is deleted',
    async () => {
      const listed = async () =>
        (await web.req<{ id: string }[]>('GET', `${base()}/artifacts`)).map(
          (a) => a.id,
        );
      const dropped = await web.upload(
        `${base()}/artifacts`,
        Buffer.from('a draft file'),
        'text/plain',
        'draft.txt',
      );
      assert.ok(!(await listed()).includes(dropped.id), 'unsent: not listed');
      await web.req('DELETE', `${base()}/artifacts/${dropped.id}`);
      await assert.rejects(
        web.bytes(`${base()}/artifacts/${dropped.id}`),
        /404/,
      );
      const kept = await web.upload(
        `${base()}/artifacts`,
        Buffer.from('a sent file'),
        'text/plain',
        'sent.txt',
      );
      await web.req('POST', `${base()}/prompt`, {
        text: 'with a file',
        artifactIds: [kept.id],
        deliverAs: 'followUp',
      });
      assert.ok((await listed()).includes(kept.id), 'sent: listed');
      await assert.rejects(
        web.req('DELETE', `${base()}/artifacts/${kept.id}`),
        /404/,
      );
      await waitIdle();
    },
  );

  await step('fetch a file from the host', async () => {
    const { writeFile } = await import('node:fs/promises');
    await writeFile(`${session?.cwd}/notes.txt`, 'hello from the host');
    const file = await web.req<{ id: string; name: string }>(
      'POST',
      `${base()}/files`,
      { path: 'notes.txt' },
    );
    assert.equal(file.name, 'notes.txt');
    assert.equal(
      (await web.bytes(`${base()}/artifacts/${file.id}`)).toString(),
      'hello from the host',
    );
    await assert.rejects(
      web.req('POST', `${base()}/files`, { path: 'missing.txt' }),
      /502/,
    );
    const list = await web.req<{ id: string }[]>('GET', `${base()}/artifacts`);
    assert.ok(list.some((a) => a.id === file.id));
  });

  await step(
    'subagent children are tailed as read-only nested sessions',
    async () => {
      const state = await pi?.request({ type: 'get_state' });
      const parentFile = (state as { data: { sessionFile: string } }).data
        .sessionFile;
      const { mkdir, writeFile } = await import('node:fs/promises');
      const dir = `${parentFile.replace(/\.jsonl$/, '')}/run-abc/run-0`;
      await mkdir(dir, { recursive: true });
      const lines = [
        {
          type: 'session',
          version: 3,
          id: 'child-1',
          timestamp: '',
          cwd: session?.cwd,
          parentSession: parentFile,
        },
        {
          type: 'message',
          id: 'c1',
          parentId: null,
          timestamp: '',
          message: { role: 'user', content: 'child task', timestamp: 1 },
        },
        {
          type: 'message',
          id: 'c2',
          parentId: 'c1',
          timestamp: '',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'child done' }],
            timestamp: 2,
          },
        },
      ];
      await writeFile(
        `${dir}/session.jsonl`,
        `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`,
      );

      const child = await waitFor('child session', async () =>
        (
          await web.req<
            (Summary & {
              parentSessionId: string;
              readOnly: boolean;
              runId: string;
            })[]
          >('GET', '/api/sessions')
        ).find((s) => s.id === 'child-1'),
      );
      assert.equal(child.parentSessionId, session?.id);
      assert.equal(child.runId, 'run-abc');
      assert.ok(child.readOnly);
      const childBase = `/api/hosts/${session?.hostId}/sessions/child-1`;
      const rows = await waitFor('child entries', async () => {
        const r = await web.req<EntryRow[]>('GET', `${childBase}/entries`);
        return r.length === 2 && r;
      });
      assert.equal(text(rows[1].entry.message?.content), 'child done');
      await assert.rejects(
        web.req('POST', `${childBase}/prompt`, {
          text: 'x',
          deliverAs: 'steer',
        }),
        /409/,
      );
    },
  );

  await step('two pi on one session: closing one keeps it live', async () => {
    const state = (await pi?.request({ type: 'get_state' })) as {
      data: { sessionFile: string };
    };
    // The second one announces last, so it owns the session on the server.
    const second = await startPi({
      ...(dirs as NonNullable<typeof dirs>),
      extraArgs: ['--session', state.data.sessionFile],
    });
    try {
      await second.request({ type: 'get_state' });
      await sleep(1500);
    } finally {
      second.stop();
    }
    await sleep(1500);
    const s = (await web.req<Summary[]>('GET', '/api/sessions')).find(
      (x) => x.id === session?.id,
    );
    assert.equal(s?.connected, true);
    // The remaining pi took over: the web can still prompt it.
    await web.req('POST', `${base()}/prompt`, {
      text: 'still here',
      deliverAs: 'followUp',
    });
    await waitFor('prompt reached the remaining pi', async () =>
      (pi?.records ?? []).some(
        (r) =>
          r.type === 'message_end' &&
          JSON.stringify(r).includes('echo: still here'),
      ),
    );
  });

  await step('session goes offline when pi exits', async () => {
    pi?.stop();
    await waitFor('offline', async () => {
      const s = (await web.req<Summary[]>('GET', '/api/sessions')).find(
        (x) => x.id === session?.id,
      );
      return s && !s.connected && s.status === 'offline';
    });
  });

  await step('an offline mirror can be deleted', async () => {
    await web.req('DELETE', base());
    assert.ok(
      !(await web.req<Summary[]>('GET', '/api/sessions')).some(
        (s) => s.id === session?.id,
      ),
    );
    // Deleting also hides it; the daemon steps below need it back on the disk list.
    await web.req('PUT', `${base()}/hidden`, { hidden: false });
  });
  // Headless sessions through the pi-agg host daemon (M5).
  const hostId = () => session?.hostId as string;
  const firstSession = () => session?.id as string;
  let managed = '';
  const managedBase = () => `/api/hosts/${hostId()}/sessions/${managed}`;
  const get = () =>
    web.req<Summary & { daemon: boolean; uiRequest: { id: string } | null }>(
      'GET',
      managedBase(),
    );
  const managedTexts = async (id = managed) =>
    (
      await web.req<EntryRow[]>(
        'GET',
        `/api/hosts/${hostId()}/sessions/${id}/entries`,
      )
    ).map((r) => [
      r.entry.type,
      r.entry.message?.role ?? '',
      text(
        r.entry.message?.content ??
          (r.entry as { content?: unknown }).content ??
          '',
      ),
    ]);

  const startDaemon = () => {
    const d = spawn(
      process.execPath,
      [
        HOST_ENTRY,
        'host',
        '--',
        '-ne',
        '-ns',
        '-e',
        join(REPO, 'packages/plugin/test/e2e/fake-provider.ts'),
        // pi's MCP support, which -ne leaves out (the MCP step below).
        '-e',
        'builtin:mcp',
        '--model',
        'fake/echo',
      ],
      {
        env: {
          ...process.env,
          PI_CODING_AGENT_DIR: dirs?.agentDir,
          PI_OFFLINE: '1',
          PI_AGG_PI_BIN: join(process.env.HOME ?? '', '.pi/agent/bin/pi'),
          // The sync step below has its own machine; here it would import files mid-test.
          PI_AGG_SYNC: '0',
          // Keepers detached only: the tests make no systemd scopes on the machine.
          PI_AGG_SCOPE: '0',
        },
      },
    );
    d.stdout?.on('data', (chunk) => (daemonLog += chunk));
    d.stderr?.on('data', (chunk) => (daemonLog += chunk));
    return d;
  };
  const daemonOnline = async () =>
    (
      await web.req<{ id: string; daemon: boolean }[]>('GET', '/api/hosts')
    ).some((h) => h.id === hostId() && h.daemon);

  await step('daemon connects', async () => {
    daemon = startDaemon();
    await waitFor('daemon online', daemonOnline);
  });

  await step('spawn rejects a missing cwd', async () => {
    await assert.rejects(
      web.req('POST', `/api/hosts/${hostId()}/spawn`, {
        cwd: '/definitely/missing',
      }),
      /502.*not a directory/,
    );
  });

  await step(
    'spawn a headless session from the web and prompt it',
    async () => {
      const r = await web.req<{ sessionId: string }>(
        'POST',
        `/api/hosts/${hostId()}/spawn`,
        { cwd: dirs?.cwd },
      );
      managed = r.sessionId;
      await waitFor('managed session live', async () => {
        const s = await get().catch(() => null);
        return s?.connected && s.daemon;
      });
      await web.req('POST', `${managedBase()}/prompt`, {
        text: 'from daemon',
        deliverAs: 'followUp',
      });
      await waitFor('reply', async () =>
        (await managedTexts()).some(([, , t]) => t === 'echo: from daemon'),
      );
    },
  );

  await step(
    "a daemon-run session's footer statuses (setStatus over RPC) reach the web",
    async () => {
      const statuses = await waitFor(
        'statuses',
        async () =>
          (
            await web.req<{ statuses?: Record<string, string> | null }>(
              'GET',
              managedBase(),
            )
          ).statuses,
        30_000,
      );
      assert.match(statuses.pimux ?? '', /pimux/);
    },
  );

  await step('extension dialogs are answered from the web', async () => {
    await waitFor('idle', async () => !(await get()).live?.busy);
    await web.req('POST', `${managedBase()}/prompt`, {
      text: '/asktest',
      deliverAs: 'followUp',
    });
    const request = await waitFor(
      'dialog',
      async () => (await get()).uiRequest,
    );
    await web.req('POST', `${managedBase()}/ui`, {
      requestId: request.id,
      response: { confirmed: true },
    });
    await waitFor('answer', async () =>
      (await managedTexts()).some(([, , t]) => t === 'answer: true'),
    );
    await waitFor(
      'dialog closed',
      async () => (await get()).uiRequest === null,
    );
  });

  await step("the agent's questions are answered from the web", async () => {
    type Asking = {
      live: {
        busy: boolean;
        waitingUi: { title?: string } | null;
        ask?: { id: string; questions: unknown[] } | null;
      } | null;
    };
    const live = async () => (await web.req<Asking>('GET', managedBase())).live;
    const questions = [
      {
        header: 'Rows',
        question: 'Which rows?',
        options: [{ label: 'All' }, { label: 'Some', description: 'filtered' }],
      },
      {
        header: 'Columns',
        question: 'Which columns?',
        options: [{ label: 'Email' }, { label: 'Code' }],
        multi: true,
      },
    ];
    const ask = async () => {
      await waitFor('idle', async () => !(await live())?.busy);
      await web.req('POST', `${managedBase()}/prompt`, {
        text: `tool ask_user ${JSON.stringify({ questions })}`,
        deliverAs: 'followUp',
      });
      return waitFor('question', async () => (await live())?.ask);
    };
    const answer = (askId: string, answers: unknown) =>
      web.req('POST', `${managedBase()}/answer`, { askId, answers });

    const first = await ask();
    assert.deepEqual(first.questions, questions);
    assert.equal((await live())?.waitingUi?.title, 'Which rows?');
    await assert.rejects(answer('other', [['All'], []]), /already answered/);
    await assert.rejects(
      answer(first.id, [['All']]),
      /one answer per question/,
    );
    await assert.rejects(answer(first.id, [['All'], [null]]), /400/);
    await answer(first.id, [['Some'], ['Code', 'and the id']]);
    await waitFor('answer', async () =>
      (await managedTexts()).some(
        ([, role, t]) =>
          role === 'toolResult' &&
          t ===
            "Which rows?\n- Some\n\nWhich columns?\n- Code\n- (in the user's own words) and the id",
      ),
    );
    // The transcript matches the open question to its call by this id.
    const rows = await web.req<EntryRow[]>('GET', `${managedBase()}/entries`);
    assert.ok(
      rows.some((r) =>
        (r.entry.message?.content as { id?: string }[] | undefined)?.some?.(
          (c) => c.id === first.id,
        ),
      ),
    );
    await waitFor('closed', async () => !(await live())?.ask);
    assert.equal((await live())?.waitingUi, null);

    const second = await ask();
    await web.req('POST', `${managedBase()}/abort`, {});
    await waitFor('closed by stop', async () => !(await live())?.ask);
    await assert.rejects(answer(second.id, [[], []]), /already answered/);
  });

  await step(
    "an extension's fast mode shows in the state, its notices reach open pages",
    async () => {
      const page = web.sse(`${managedBase()}/events`);
      try {
        await waitFor('page open', async () =>
          page.events.some((e) => e.event === 'state'),
        );
        const fast = async () =>
          (await get()).live as { fast?: boolean } | null;
        const notices = () =>
          page.events
            .filter((e) => e.event === 'notify')
            .map((e) => (e.data as { message: string }).message);
        for (const on of [true, false]) {
          await web.req('POST', `${managedBase()}/prompt`, {
            text: '/fasttest',
            deliverAs: 'followUp',
          });
          await waitFor('notice', async () =>
            notices().includes(`Fast mode is ${on ? 'on' : 'off'}.`),
          );
          await waitFor(
            `fast ${on}`,
            async () => Boolean((await fast())?.fast) === on,
          );
        }
        assert.deepEqual(
          (
            page.events.find((e) => e.event === 'notify')?.data as
              | { level: string }
              | undefined
          )?.level,
          'info',
        );
      } finally {
        page.stop();
      }
      assert.ok(
        !(await managedTexts()).some(([, , t]) => t.includes('Fast mode')),
        'a notice is not part of the session',
      );
    },
  );

  await step(
    "a subagent's result wakes the session; its notifications can be muted",
    async () => {
      const get = () =>
        web.req<Summary & { muteSubagents?: boolean }>('GET', managedBase());
      assert.equal((await get()).muteSubagents, false);
      await web.req('PUT', `${managedBase()}/notifications`, {
        muteSubagents: true,
      });
      assert.equal((await get()).muteSubagents, true);
      await web.req('POST', `${managedBase()}/prompt`, {
        text: '/subagenttest',
        deliverAs: 'followUp',
      });
      await waitFor('the result and the reply to it', async () => {
        const texts = await managedTexts();
        const at = texts.findIndex(
          ([type, , t]) =>
            type === 'custom_message' &&
            t.includes('The subagent did the work'),
        );
        return (
          at >= 0 && texts.slice(at).some(([, role]) => role === 'assistant')
        );
      });
      await web.req('PUT', `${managedBase()}/notifications`, {
        muteSubagents: false,
      });
    },
  );

  await step('edit a sent prompt by forking before it', async () => {
    const rows = await web.req<(EntryRow & { entry: { id: string } })[]>(
      'GET',
      `${managedBase()}/entries`,
    );
    const target = rows.find(
      (r) =>
        r.entry.message?.role === 'user' &&
        text(r.entry.message.content) === 'from daemon',
    );
    assert.ok(target);
    const forked = await web.req<{ sessionId: string; text: string }>(
      'POST',
      `${managedBase()}/fork`,
      { entryId: target.entry.id },
    );
    assert.equal(forked.text, 'from daemon');
    assert.notEqual(forked.sessionId, managed);
    managed = forked.sessionId;
    await waitFor(
      'fork live',
      async () => (await get().catch(() => null))?.connected,
    );
    await web.req('POST', `${managedBase()}/prompt`, {
      text: 'edited prompt',
      deliverAs: 'followUp',
    });
    await waitFor('edited reply', async () =>
      (await managedTexts()).some(([, , t]) => t === 'echo: edited prompt'),
    );
    assert.ok(!(await managedTexts()).some(([, , t]) => t === 'from daemon'));
  });

  await step(
    'closed sessions on disk: listed with titles, imported without starting pi',
    async () => {
      const list = await web.req<
        {
          file: string;
          id: string;
          title?: string;
          createdAt?: string;
          prompts?: number;
        }[]
      >('GET', `/api/hosts/${hostId()}/resumable`);
      const old = list.find((s) => s.id === firstSession());
      assert.equal(old?.title, 'hello there');
      assert.equal(old?.createdAt, firstCreatedAt);
      assert.ok((old?.prompts ?? 0) >= 5, `prompts on disk: ${old?.prompts}`);
      await assert.rejects(
        web.req('POST', `/api/hosts/${hostId()}/import`, {
          sessionFile: '/etc/passwd',
        }),
        /502.*not a pi session file/,
      );
      const r = await web.req<{ sessionId: string }>(
        'POST',
        `/api/hosts/${hostId()}/import`,
        {
          sessionFile: old?.file,
        },
      );
      assert.equal(r.sessionId, firstSession());
      const s = await web.req<Summary & { title: string }>(
        'GET',
        `/api/hosts/${hostId()}/sessions/${firstSession()}`,
      );
      assert.ok(
        !s.connected && s.status === 'offline',
        'import does not start pi',
      );
      assert.equal(s.title, 'hello there');
      assert.ok(
        (await managedTexts(firstSession())).some(
          ([, , t]) => t === 'echo: hello there',
        ),
      );
      await web.req(
        'POST',
        `/api/hosts/${hostId()}/sessions/${firstSession()}/name`,
        { name: 'renamed offline' },
      );
      const renamed = await web.req<Summary>(
        'GET',
        `/api/hosts/${hostId()}/sessions/${firstSession()}`,
      );
      assert.equal(renamed.name, 'renamed offline');
    },
  );

  await step(
    'a session file over the frame limit imports in pages',
    async () => {
      const { mkdir, writeFile } = await import('node:fs/promises');
      const dir = join(dirs?.agentDir as string, 'sessions', '--big--');
      await mkdir(dir, { recursive: true });
      const file = join(dir, '2026-01-01T00-00-00-000Z_big.jsonl');
      const COUNT = 360;
      const filler = 'y'.repeat(100_000);
      const lines = [
        { type: 'session', id: 'big-session', cwd: dirs?.cwd },
        ...Array.from({ length: COUNT }, (_, i) => ({
          type: 'message',
          id: `b${i}`,
          parentId: i ? `b${i - 1}` : null,
          timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
          message: {
            role: i % 2 ? 'assistant' : 'user',
            content: [{ type: 'text', text: `part ${i} ${filler}` }],
          },
        })),
      ];
      await writeFile(file, lines.map((l) => JSON.stringify(l)).join('\n'));

      const r = await web.req<{ sessionId: string }>(
        'POST',
        `/api/hosts/${hostId()}/import`,
        { sessionFile: file },
      );
      assert.equal(r.sessionId, 'big-session');
      const entries = await web.req<EntryRow[]>(
        'GET',
        `/api/hosts/${hostId()}/sessions/big-session/entries?limit=1000`,
      );
      assert.equal(entries.length, COUNT);
      assert.deepEqual(
        entries.map((e) => e.entry.id),
        Array.from({ length: COUNT }, (_, i) => `b${i}`),
      );
      await web.req('DELETE', `/api/hosts/${hostId()}/sessions/big-session`);
    },
  );

  await step(
    'stop on a headless session takes the queued prompts back, like Esc in pi',
    async () => {
      const send = (t: string) =>
        web.req('POST', `${managedBase()}/prompt`, {
          text: t,
          deliverAs: 'followUp',
        });
      await send(`long ${'v'.repeat(200)}`);
      await waitFor('busy', async () => (await get()).live?.busy);
      await send('take me back');
      await waitFor('queued', async () =>
        (
          (await get()) as { live: { queue?: { text: string }[] } }
        ).live.queue?.some((q) => q.text === 'take me back'),
      );
      const restored = await web.req<{ followUp: string[] }>(
        'POST',
        `${managedBase()}/abort`,
        { restoreQueue: true },
      );
      assert.deepEqual(restored.followUp, ['take me back']);
      await waitFor('idle', async () => !(await get()).live?.busy);
      await new Promise((r) => setTimeout(r, 1000));
      assert.ok(
        !(await managedTexts()).some(([, , t]) => t === 'take me back'),
        'restored prompt must not run',
      );
    },
  );

  await step(
    'resume refuses while another pi runs in that directory (it may have the session open)',
    async () => {
      const list = await web.req<{ file: string; id: string }[]>(
        'GET',
        `/api/hosts/${hostId()}/resumable`,
      );
      const old = list.find((s) => s.id === firstSession());
      assert.ok(old && dirs);
      // A terminal pi without the plugin, in the same directory.
      const bystander = await startPi({
        ...dirs,
        env: { PI_AGG_PLUGIN: '/nonexistent' },
      });
      try {
        await bystander.request({ type: 'get_state' });
        await assert.rejects(
          web.req('POST', `/api/hosts/${hostId()}/spawn`, {
            cwd: dirs.cwd,
            sessionFile: old.file,
            sessionId: old.id,
          }),
          (e: Error) =>
            e.message.includes(MAYBE_OPEN) &&
            e.message.includes(String(bystander.proc.pid)),
        );
      } finally {
        bystander.stop();
      }
    },
  );

  await step('resume a closed session file from the web', async () => {
    const list = await web.req<{ file: string; id: string }[]>(
      'GET',
      `/api/hosts/${hostId()}/resumable`,
    );
    const old = list.find((s) => s.id === firstSession());
    assert.ok(old, 'first (terminal) session is resumable');
    const r = await web.req<{ sessionId: string }>(
      'POST',
      `/api/hosts/${hostId()}/spawn`,
      { cwd: dirs?.cwd, sessionFile: old.file, sessionId: old.id },
    );
    assert.equal(r.sessionId, firstSession());
    const texts = await waitFor('mirror rebuilt', async () => {
      const t = await managedTexts(firstSession()).catch(() => []);
      return t.some(([, , x]) => x === 'echo: hello there') && t;
    });
    assert.ok(texts.length > 3);
    // The offline name was handed to pi: it's in the session file now, as if typed with /name.
    const { readFile } = await import('node:fs/promises');
    await waitFor('pi adopted the offline name', async () =>
      (await readFile(old.file, 'utf8'))
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
        .some((e) => e.type === 'session_info' && e.name === 'renamed offline'),
    );
    const resumed = await web.req<Summary>(
      'GET',
      `/api/hosts/${hostId()}/sessions/${firstSession()}`,
    );
    assert.equal(resumed.name, 'renamed offline');
  });

  await step(
    'resuming a session that is already live starts no second pi',
    async () => {
      const list = await web
        .req<{ file: string; id: string }[]>(
          'GET',
          `/api/hosts/${hostId()}/resumable`,
        )
        .catch(() => []);
      const before = await piProcessesIn(dirs?.cwd as string, new Set());
      const r = await web.req<{ sessionId: string }>(
        'POST',
        `/api/hosts/${hostId()}/spawn`,
        {
          cwd: dirs?.cwd,
          sessionFile:
            list.find((s) => s.id === firstSession())?.file ?? '/unused.jsonl',
          sessionId: firstSession(),
        },
      );
      assert.equal(r.sessionId, firstSession());
      assert.deepEqual(
        await piProcessesIn(dirs?.cwd as string, new Set()),
        before,
      );
    },
  );

  await step(
    'a daemon restart leaves its sessions running and takes them back',
    async () => {
      await waitFor('idle', async () => !(await get()).live?.busy);
      await web.req('POST', `${managedBase()}/prompt`, {
        text: '/asktest',
        deliverAs: 'followUp',
      });
      const request = await waitFor(
        'dialog',
        async () => (await get()).uiRequest,
      );

      daemon?.kill('SIGTERM');
      await waitFor('daemon gone', async () => !(await daemonOnline()));
      await sleep(1500);
      assert.ok((await get()).connected, 'the session outlives its daemon');

      daemon = startDaemon();
      await waitFor('daemon back', daemonOnline);
      // The new daemon answers the dialog the old one saw open.
      await web.req('POST', `${managedBase()}/ui`, {
        requestId: request.id,
        response: { confirmed: true },
      });
      await waitFor('answer', async () =>
        (await managedTexts()).some(([, , t]) => t === 'answer: true'),
      );
      await waitFor(
        'dialog closed',
        async () => (await get()).uiRequest === null,
      );
    },
  );

  await step('stop a headless session', async () => {
    await web.req('POST', `${managedBase()}/stop`);
    await waitFor('stopped', async () => !(await get()).connected);
  });

  await step(
    'a prompt to an offline session starts pi on it again',
    async () => {
      // Two at once: they must share one start, not launch two pi on one session file.
      const before = await piProcessesIn(dirs?.cwd as string, new Set());
      const [first] = await Promise.all([
        web.req('POST', `${managedBase()}/prompt`, {
          text: 'back again',
          deliverAs: 'steer',
        }),
        web.req('POST', `${managedBase()}/prompt`, {
          text: 'and again',
          deliverAs: 'followUp',
        }),
      ]);
      assert.ok(first !== undefined);
      assert.ok((await get()).connected);
      await waitFor(
        'replies mirrored',
        async () => {
          const t = await managedTexts();
          return (
            t.some(([, , x]) => x === 'echo: back again') &&
            t.some(([, , x]) => x === 'echo: and again')
          );
        },
        60_000,
      );
      const after = await piProcessesIn(dirs?.cwd as string, new Set());
      assert.equal(after.length, before.length + 1, 'exactly one pi started');
      await web.req('POST', `${managedBase()}/stop`);
      await waitFor('stopped again', async () => !(await get()).connected);
    },
  );
  await step(
    'opening an offline session warms it (nothing written, last active kept); its commands stay known offline; a machine keeps its idle cap',
    async () => {
      assert.ok(!(await get()).connected);
      const entries = async () =>
        (await web.req<EntryRow[]>('GET', `${managedBase()}/entries?limit=200`))
          .length;
      const before = await entries();
      const updatedAt = (await get()).updatedAt;
      type Row = Summary & { daemon: boolean };
      // Another daemon-run pi, idle and not open: the cap of 1 stops it for the warmed one.
      const extra = (
        await web.req<{ sessionId: string }>(
          'POST',
          `/api/hosts/${hostId()}/spawn`,
          { cwd: dirs?.cwd },
        )
      ).sessionId;
      const connected = async (id: string) =>
        (await web.req<Row[]>('GET', '/api/sessions')).find((r) => r.id === id)
          ?.connected;
      await waitFor('extra live', () => connected(extra));
      await web.req('PUT', '/api/me/idle', {
        warmMinutes: 5,
        idleMinutes: 30,
        maxIdle: 1,
      });
      // Its page is open: an open session is never stopped.
      const page = web.sse(`${managedBase()}/events`);
      try {
        await waitFor('page open', async () =>
          page.events.some((e) => e.event === 'state'),
        );
        await web.req('POST', `${managedBase()}/warm`);
        assert.ok((await get()).connected, 'warm returns once pi runs');
        await waitFor(
          'the cap stopped the other',
          async () => !(await connected(extra)),
        );
        assert.ok((await get()).connected, 'the open one stays');
        await sleep(1500);
        assert.equal(await entries(), before, 'starting pi writes nothing');
        assert.equal((await get()).updatedAt, updatedAt, 'last active kept');

        const commands = await web.req<{ commands: { name: string }[] }>(
          'GET',
          `${managedBase()}/complete?kind=command&q=`,
        );
        assert.ok(commands.commands.some((c) => c.name === 'asktest'));
        await web.req('POST', `${managedBase()}/stop`);
        await waitFor('stopped', async () => !(await get()).connected);
        const offline = await web.req<{
          commands: { name: string }[];
          note: string | null;
        }>('GET', `${managedBase()}/complete?kind=command&q=`);
        assert.deepEqual(offline, { ...commands, note: null });
      } finally {
        page.stop();
        await web.req('PUT', '/api/me/idle', {
          warmMinutes: 5,
          idleMinutes: 30,
          maxIdle: 6,
        });
      }
      assert.deepEqual(
        (await web.req<{ idle: unknown }>('GET', '/api/me')).idle,
        {
          warmMinutes: 5,
          idleMinutes: 30,
          maxIdle: 6,
        },
      );
      await assert.rejects(
        web.req('PUT', '/api/me/idle', {
          warmMinutes: -1,
          idleMinutes: 30,
          maxIdle: 6,
        }),
        /400/,
      );
    },
  );
  await step(
    "an offline session's model list starts pi on it, so model and thinking can change",
    async () => {
      assert.ok(!(await get()).connected);
      const models = await web.req<{ models: { id: string }[] }>(
        'GET',
        `${managedBase()}/models`,
      );
      assert.ok(models.models.length > 0, JSON.stringify(models));
      assert.ok((await get()).connected, 'pi started on it');
      await web.req('POST', `${managedBase()}/stop`);
      await waitFor('offline again', async () => !(await get()).connected);
    },
  );
  await step(
    'a terminal pi opened on a session the daemon runs takes it over when the run ends',
    async () => {
      // While it is offline: running sessions are not in the resumable list.
      const list = await web.req<{ file: string; id: string }[]>(
        'GET',
        `/api/hosts/${hostId()}/resumable`,
      );
      const file = list.find((s) => s.id === managed)?.file;
      assert.ok(file && dirs);
      // A long reply in the daemon's pi (the fake LLM streams it slowly).
      await web.req('POST', `${managedBase()}/prompt`, {
        text: `long ${'w'.repeat(300)}`,
        deliverAs: 'steer',
      });
      await waitFor('busy', async () => (await get()).live?.busy);
      const terminal = await startPi({
        ...dirs,
        extraArgs: ['--session', file],
      });
      try {
        await terminal.request({ type: 'get_state' });
        await sleep(1500);
        assert.ok((await get()).daemon, 'the web keeps driving the daemon pi');

        await terminal.request({ type: 'prompt', message: 'stale input' });
        await sleep(500);
        assert.equal(
          terminal.count('agent_start'),
          0,
          'stale copy must not run',
        );

        await waitFor(
          'terminal took over',
          async () => {
            const s = await get();
            return s.connected && !s.daemon;
          },
          60_000,
        );
        // It reloaded the file: the daemon pi's whole reply is in the terminal now.
        const messages = (await terminal.request({
          type: 'get_messages',
        })) as { data: { messages: unknown[] } };
        assert.ok(
          JSON.stringify(messages.data.messages).includes(
            `echo: long ${'w'.repeat(300)}`,
          ),
        );
        await web.req('POST', `${managedBase()}/prompt`, {
          text: 'after attach',
          deliverAs: 'steer',
        });
        await waitFor('terminal replies', async () =>
          terminal.records.some(
            (r) =>
              r.type === 'message_end' &&
              JSON.stringify(r).includes('echo: after attach'),
          ),
        );
      } finally {
        terminal.stop();
      }
    },
  );
  await step(
    'deleting a mirror hides the session; hidden sessions leave the disk list until unhidden',
    async () => {
      const onDisk = async () =>
        (
          await web.req<{ id: string }[]>(
            'GET',
            `/api/hosts/${hostId()}/resumable`,
          )
        ).some((s) => s.id === managed);
      await waitFor(
        'managed session closed',
        async () => !(await get()).connected,
      );
      await web.req('DELETE', managedBase());
      assert.ok(
        !(await onDisk()),
        'deleted mirror must not come back as on disk',
      );
      const hidden = await web.req<{ id: string }[]>(
        'GET',
        '/api/hosts/hidden',
      );
      assert.ok(hidden.some((h) => h.id === managed));

      await web.req('PUT', `${managedBase()}/hidden`, { hidden: false });
      assert.ok(await onDisk(), 'unhidden: on disk again');
      await web.req('PUT', `${managedBase()}/hidden`, {
        hidden: true,
        title: 'on disk only',
      });
      assert.ok(!(await onDisk()));
      await web.req('PUT', `${managedBase()}/hidden`, { hidden: false });
    },
  );
  await step(
    'a daemon copies sessions only on disk to the server and catches them up',
    async () => {
      const { appendFile, mkdir, writeFile } = await import('node:fs/promises');
      const { code } = await web.req<{ code: string }>(
        'POST',
        '/api/hosts/pairing-codes',
      );
      const paired = await web.req<{ hostId: string; token: string }>(
        'POST',
        '/api/hosts/pair',
        { code, hostName: 'sync-box' },
      );
      const box = await makeAgentDir({
        url: server.url,
        hostId: paired.hostId,
        hostName: 'sync-box',
        token: paired.token,
      });
      const dir = join(box.agentDir, 'sessions', '--sync--');
      await mkdir(dir, { recursive: true });
      const line = (o: object) => `${JSON.stringify(o)}\n`;
      const msg = (
        id: string,
        parentId: string | null,
        role: string,
        text: string,
      ) =>
        line({
          type: 'message',
          id,
          parentId,
          timestamp: new Date().toISOString(),
          message: { role, content: [{ type: 'text', text }] },
        });
      const file = join(dir, '2026-02-01T00-00-00-000Z_sync-a.jsonl');
      await writeFile(
        file,
        line({ type: 'session', id: 'sync-a', cwd: box.cwd }) +
          msg('a1', null, 'user', 'synced prompt') +
          msg('a2', 'a1', 'assistant', 'synced reply'),
      );
      await writeFile(
        join(dir, '2026-02-01T00-00-00-000Z_sync-hidden.jsonl'),
        line({ type: 'session', id: 'sync-hidden', cwd: box.cwd }) +
          msg('h1', null, 'user', 'keep me out'),
      );
      await web.req(
        'PUT',
        `/api/hosts/${paired.hostId}/sessions/sync-hidden/hidden`,
        { hidden: true },
      );

      const boxDaemon = spawn(process.execPath, [HOST_ENTRY, 'host'], {
        env: {
          ...process.env,
          PI_CODING_AGENT_DIR: box.agentDir,
          PI_OFFLINE: '1',
          PI_AGG_SYNC_EVERY: '1',
        },
      });
      const texts = async () =>
        (
          await web
            .req<EntryRow[]>(
              'GET',
              `/api/hosts/${paired.hostId}/sessions/sync-a/entries`,
            )
            .catch(() => [] as EntryRow[])
        ).map((r) => text(r.entry.message?.content ?? ''));
      try {
        await waitFor(
          'copied without opening it',
          async () => (await texts()).includes('synced reply'),
          30_000,
        );
        const mirrored = await web.req<Summary>(
          'GET',
          `/api/hosts/${paired.hostId}/sessions/sync-a`,
        );
        assert.ok(!mirrored.connected && mirrored.status === 'offline');

        await appendFile(file, msg('a3', 'a2', 'user', 'added later'));
        await waitFor(
          'caught up with the file',
          async () => (await texts()).includes('added later'),
          30_000,
        );
        assert.equal((await texts()).length, 3, 'nothing copied twice');
        await assert.rejects(
          web.req('GET', `/api/hosts/${paired.hostId}/sessions/sync-hidden`),
          /404/,
        );
      } finally {
        boxDaemon.kill('SIGTERM');
      }
    },
  );

  // Team sharing (M6). The resumed first session is still live.
  const bob = new Web(server.url);
  const firstBase = () => `/api/hosts/${hostId()}/sessions/${firstSession()}`;

  await step('other users see nothing until shared', async () => {
    await bob.login('bob');
    assert.deepEqual(await bob.req('GET', '/api/sessions'), []);
    await assert.rejects(bob.req('GET', firstBase()), /404/);
    await assert.rejects(
      web.req('PUT', `/api/hosts/${hostId()}/shares`, {
        email: 'nobody@dev.local',
        level: 'read',
      }),
      /404/,
    );
  });

  await step('read share: watch, but not drive or manage', async () => {
    await web.req('PUT', `/api/hosts/${hostId()}/shares`, {
      email: 'bob@dev.local',
      level: 'read',
    });
    const list = await bob.req<(Summary & { access: string })[]>(
      'GET',
      '/api/sessions',
    );
    assert.ok(list.some((s) => s.id === firstSession() && s.access === 'read'));
    assert.ok(
      (await bob.req<EntryRow[]>('GET', `${firstBase()}/entries`)).length > 0,
    );
    await assert.rejects(
      bob.req('POST', `${firstBase()}/prompt`, {
        text: 'x',
        deliverAs: 'steer',
      }),
      /403/,
    );
    await assert.rejects(
      bob.req('POST', `${firstBase()}/files`, { path: 'notes.txt' }),
      /403/,
    );
    await assert.rejects(
      bob.req('GET', `/api/hosts/${hostId()}/shares`),
      /403/,
    );
    await assert.rejects(
      bob.req('POST', `/api/hosts/${hostId()}/spawn`, { cwd: '/' }),
      /403/,
    );
  });

  await step(
    'drive share: prompts work and land in the owner audit log',
    async () => {
      await web.req('PUT', `/api/hosts/${hostId()}/shares`, {
        email: 'bob@dev.local',
        level: 'drive',
      });
      await bob.req('POST', `${firstBase()}/prompt`, {
        text: 'from bob',
        deliverAs: 'followUp',
      });
      await waitFor('bob reply', async () =>
        (await managedTexts(firstSession())).some(
          ([, , t]) => t === 'echo: from bob',
        ),
      );
      await assert.rejects(
        bob.req('POST', `${firstBase()}/files`, { path: 'notes.txt' }),
        /403/,
      );
      const audit = await web.req<{ userName: string; action: string }[]>(
        'GET',
        `/api/hosts/${hostId()}/audit`,
      );
      assert.ok(
        audit.some(
          (a) => a.userName === 'bob' && a.action === 'prompt.followUp',
        ),
      );
      assert.ok(
        !JSON.stringify(audit).includes('from bob'),
        'audit must not hold prompt text',
      );
      await assert.rejects(
        bob.req('GET', `/api/hosts/${hostId()}/audit`),
        /403/,
      );
    },
  );

  await step('unsharing cuts an open stream and hides the host', async () => {
    const sse = bob.sse(`${firstBase()}/events`);
    await waitFor('bob stream', async () =>
      sse.events.some((e) => e.event === 'state'),
    );
    const shares = await web.req<{ userId: string }[]>(
      'GET',
      `/api/hosts/${hostId()}/shares`,
    );
    await web.req(
      'DELETE',
      `/api/hosts/${hostId()}/shares/${shares[0].userId}`,
    );
    await assert.rejects(bob.req('GET', firstBase()), /404/);
    await waitFor('stream closed', async () => sse.done, 30_000);
  });

  await step(
    'password login: CLI account, change password, share by username',
    async () => {
      assert.deepEqual(
        await new Web(server.url).req('GET', '/api/auth/config'),
        {
          oidc: false,
          password: true,
          dev: true,
          baseUrl: null,
        },
      );
      const cli = serverCli(
        server.dbDir,
        ['user', 'set-password', 'Carol'],
        'first-password\n',
      );
      assert.equal(cli.status, 0, cli.stderr);
      const login = (username: string, password: string) =>
        fetch(`${server.url}/api/auth/password`, {
          method: 'POST',
          headers: {
            'X-Requested-With': 'agg',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ username, password }),
        });
      assert.equal((await login('carol', 'wrong-password')).status, 401);
      assert.equal((await login('nobody', 'first-password')).status, 401);
      const ok = await login('carol', 'first-password');
      assert.equal(ok.status, 204);
      const carol = new Web(server.url);
      carol.cookie = (ok.headers.get('set-cookie') ?? '').split(';')[0];
      const me = await carol.req<{ name: string; password: boolean }>(
        'GET',
        '/api/me',
      );
      assert.deepEqual([me.name, me.password], ['Carol', true]);

      await assert.rejects(
        carol.req('PUT', '/api/me/password', {
          current: 'not-it-at-all',
          next: 'second-password',
        }),
        /400/,
      );
      await carol.req('PUT', '/api/me/password', {
        current: 'first-password',
        next: 'second-password',
      });
      assert.equal((await login('carol', 'first-password')).status, 401);
      assert.equal((await login('CAROL', 'second-password')).status, 204);

      await web.req('PUT', `/api/hosts/${hostId()}/shares`, {
        email: 'carol',
        level: 'read',
      });
      const shared = await carol.req<{ access: string }[]>(
        'GET',
        '/api/sessions',
      );
      assert.ok(shared.some((s) => s.access === 'read'));

      // AUTH_USERNAME / AUTH_PASSWORD: created at startup, password owned by the environment.
      const adminLogin = await login('admin', 'admin-password');
      assert.equal(adminLogin.status, 204);
      const admin = new Web(server.url);
      admin.cookie = (adminLogin.headers.get('set-cookie') ?? '').split(';')[0];
      assert.equal(
        (await admin.req<{ password: boolean }>('GET', '/api/me')).password,
        false,
      );
      await assert.rejects(
        admin.req('PUT', '/api/me/password', {
          current: 'admin-password',
          next: 'something-else',
        }),
        /409/,
      );
      const cliAdmin = serverCli(
        server.dbDir,
        ['user', 'set-password', 'admin'],
        'something-else\n',
      );
      assert.equal(cliAdmin.status, 1, cliAdmin.stderr);
      assert.equal((await login('admin', 'admin-password')).status, 204);
    },
  );

  await step(
    'revoke hides the host; pairing the machine again restores it and its pi reconnect',
    async () => {
      type Host = { id: string; name: string; daemon: boolean };
      const own = async () =>
        (await web.req<Summary[]>('GET', '/api/sessions'))
          .filter((s) => s.hostId === hostId())
          .map((s) => s.id)
          .sort();
      const before = await own();
      assert.ok(before.length > 1);

      await web.req('DELETE', `/api/hosts/${hostId()}`);
      assert.ok(
        !(await web.req<Host[]>('GET', '/api/hosts')).some(
          (h) => h.id === hostId(),
        ),
      );
      assert.deepEqual(await own(), []);

      const { code } = await web.req<{ code: string }>(
        'POST',
        '/api/hosts/pairing-codes',
      );
      const paired = await web.req<{ hostId: string; token: string }>(
        'POST',
        '/api/hosts/pair',
        { code, hostName: 'e2e' },
      );
      assert.equal(paired.hostId, hostId(), 'same host, not a new one');
      assert.deepEqual(await own(), before, 'sessions back, none duplicated');

      // What /pimux login in one pi does: save the new token for every pi on the machine.
      const { readFile, writeFile } = await import('node:fs/promises');
      const file = join(dirs?.agentDir as string, 'aggregator.json');
      const config = JSON.parse(await readFile(file, 'utf8'));
      await writeFile(file, JSON.stringify({ ...config, token: paired.token }));
      hostToken = paired.token;
      await waitFor(
        'daemon and its pi reconnect with the saved token',
        async () =>
          (await web.req<Host[]>('GET', '/api/hosts')).find(
            (h) => h.id === hostId(),
          )?.daemon &&
          (await web.req<Summary[]>('GET', '/api/sessions')).some(
            (s) => s.id === firstSession() && s.connected,
          ),
        30_000,
      );
      assert.equal(
        (await web.req<Host[]>('GET', '/api/hosts')).filter(
          (h) => h.name === 'e2e',
        ).length,
        1,
      );
    },
  );

  await step(
    'widgets: files become versions, the agent shows and fills them, the frame is sandboxed',
    async () => {
      const { mkdir, writeFile } = await import('node:fs/promises');
      const agent = dirs?.agentDir as string;
      const cwd = dirs?.cwd as string;
      const demo = join(agent, 'widgets', 'demo');
      await mkdir(demo, { recursive: true });
      await mkdir(join(cwd, '.pi', 'widgets', 'proj'), { recursive: true });
      await writeFile(join(demo, 'widget.html'), '<!doctype html><p>one</p>');
      await writeFile(
        join(demo, 'widget.json'),
        JSON.stringify({ title: 'Demo' }),
      );
      await writeFile(
        join(cwd, '.pi', 'widgets', 'proj', 'widget.html'),
        '<p>project</p>',
      );
      type W = {
        id: string;
        name: string;
        scope: string;
        title: string | null;
        latest: number;
        pinned: boolean;
      };
      const list = () => web.req<W[]>('GET', `${firstBase()}/widgets`);
      const find = async (name: string) =>
        (await list()).find((w) => w.name === name);
      await waitFor(
        'both synced',
        async () =>
          (await find('demo'))?.title === 'Demo' &&
          (await find('demo'))?.scope === 'global' &&
          (await find('proj'))?.scope === 'project',
        30_000,
      );

      await writeFile(join(demo, 'widget.html'), '<!doctype html><p>two</p>');
      await waitFor(
        'a save is a version',
        async () => (await find('demo'))?.latest === 2,
        30_000,
      );
      await writeFile(join(demo, 'widget.html'), '<!doctype html><p>two</p>');
      await sleep(1500);
      assert.equal((await find('demo'))?.latest, 2, 'the same content again');
      const id = (await find('demo'))?.id as string;
      const widget = `/api/hosts/${hostId()}/widgets/${id}`;

      const prompt = (text: string) =>
        web.req('POST', `${firstBase()}/prompt`, { text, deliverAs: 'steer' });
      const results = async () =>
        JSON.stringify(
          (
            await web.req<EntryRow[]>('GET', `${firstBase()}/entries?limit=40`)
          ).filter((r) => r.entry.message?.role === 'toolResult'),
        );
      await prompt('tool widget_show {"name":"demo","pin":true}');
      await waitFor(
        'shown and pinned',
        async () =>
          (await find('demo'))?.pinned === true &&
          (await results()).includes(id),
        30_000,
      );

      await web.req('PUT', `${widget}/state`, {
        ops: [['s', ['done:a'], true]],
      });
      await prompt(
        'tool widget_set_state {"name":"demo","ops":[["s",["note"],"from the agent"]]}',
      );
      await waitFor(
        "the agent's change and the person's, both kept",
        async () => {
          const d = await web.req<{ state: Record<string, unknown> }>(
            'GET',
            widget,
          );
          return (
            d.state.note === 'from the agent' && d.state['done:a'] === true
          );
        },
        30_000,
      );
      const before = (await results()).split('from the agent').length;
      await prompt('tool widget_state {"name":"demo"}');
      await waitFor(
        'the agent reads the state',
        async () => (await results()).split('from the agent').length > before,
        30_000,
      );
      await assert.rejects(
        web.req('PUT', `${widget}/state`, { ops: [['s', ['x', 'y'], 1]] }),
        /400/,
      );
      await prompt('tool widget_read {"name":"demo","version":1}');
      await waitFor(
        'the agent reads an older version',
        async () => {
          const r = await results();
          return r.includes('Version 1 of 2') && r.includes('<p>one</p>');
        },
        30_000,
      );

      const { url } = await web.req<{ url: string }>(
        'POST',
        `${widget}/frame`,
        {
          version: 1,
        },
      );
      // As the frame loads it: no cookie, the token is the permission.
      const page = await fetch(server.url + url);
      assert.equal(page.status, 200);
      const csp = page.headers.get('content-security-policy') ?? '';
      assert.match(csp, /sandbox allow-scripts/);
      assert.doesNotMatch(csp, /allow-same-origin/);
      const body = await page.text();
      assert.ok(body.includes('<p>one</p>') && body.includes('pimux-widget'));
      // The bridge must at least compile: a syntax error there (a duplicate declaration, say) breaks every widget.
      const bridge = /<script>([\s\S]*?)<\/script>/.exec(body)?.[1] ?? '';
      assert.ok(bridge.includes('pimux-widget'));
      assert.doesNotThrow(
        () => new Function(bridge),
        'the widget bridge compiles',
      );
      assert.equal((await fetch(`${server.url}${url}x`)).status, 404);
    },
  );

  await step(
    'widgets: presence, the agent runs code in a frame, frame errors reach it, a deleted folder hides its widget',
    async () => {
      const { rm, mkdir, writeFile } = await import('node:fs/promises');
      type W = { id: string; name: string };
      type Person = { frame: string; name: string; value: unknown };
      const list = () => web.req<W[]>('GET', `${firstBase()}/widgets`);
      const id = (await list()).find((w) => w.name === 'demo')?.id as string;
      const widget = `/api/hosts/${hostId()}/widgets/${id}`;
      const sessionId = firstBase().split('/').at(-1) as string;
      const prompt = (text: string) =>
        web.req('POST', `${firstBase()}/prompt`, { text, deliverAs: 'steer' });
      const entries = async () =>
        JSON.stringify(
          await web.req<EntryRow[]>('GET', `${firstBase()}/entries?limit=60`),
        );
      const events = web.sse('/api/events');
      try {
        await sleep(300);
        const people = await web.req<Person[]>('PUT', `${widget}/frames/f1`, {
          version: 2,
          visible: true,
          value: '{"tab":"b"}',
          sessionId,
        });
        assert.deepEqual(
          people.map((p) => [p.frame, p.name, p.value]),
          [['f1', 'alice', { tab: 'b' }]],
        );
        await waitFor('others see it open', async () =>
          events.events.some((e) => e.event === 'presence'),
        );
        await assert.rejects(
          bob.req('PUT', `${widget}/frames/f1`, {
            version: 2,
            visible: true,
          }),
          /404|409/,
        );

        await prompt('tool widget_frames {"name":"demo"}');
        await waitFor(
          'the agent lists the frame',
          async () => (await entries()).includes('\\"tab\\":\\"b\\"'),
          30_000,
        );

        await prompt(
          'tool widget_run {"name":"demo","frame":"f1","code":"return 1 + 1"}',
        );
        const run = await waitFor(
          'the code reaches the page',
          async () =>
            events.events.find((e) => e.event === 'widget-run')?.data as
              | { frame: string; askId: string; code: string }
              | undefined,
          30_000,
        );
        assert.equal(run.frame, 'f1');
        assert.equal(run.code, 'return 1 + 1');
        await web.req('POST', `${widget}/frames/f1/answer`, {
          askId: run.askId,
          ok: true,
          json: '{"answered":2}',
        });
        await waitFor(
          "the agent gets the frame's answer",
          async () => (await entries()).includes('answered'),
          30_000,
        );

        const error = {
          version: 2,
          sessionId,
          texts: ['TypeError: boom'],
        };
        await web.req('POST', `${widget}/errors`, error);
        await web.req('POST', `${widget}/errors`, error);
        await prompt('after the error');
        await waitFor(
          'the error reaches the session',
          async () => (await entries()).includes('pimux-widget-errors'),
          30_000,
        );
        assert.equal(
          (await entries()).split('TypeError: boom').length - 1,
          1,
          'reported once, though sent twice',
        );

        await web.req('DELETE', `${widget}/frames/f1`);
        assert.deepEqual(
          (await web.req<{ people: Person[] }>('GET', widget)).people,
          [],
        );
      } finally {
        events.stop();
      }

      const proj = join(dirs?.cwd as string, '.pi', 'widgets', 'proj');
      const hostList = () =>
        web.req<W[]>('GET', `/api/hosts/${hostId()}/widgets`);
      assert.ok((await hostList()).some((w) => w.name === 'proj'));
      await rm(proj, { recursive: true });
      await waitFor(
        'a deleted folder hides its widget',
        async () => !(await list()).some((w) => w.name === 'proj'),
        30_000,
      );
      assert.ok(!(await hostList()).some((w) => w.name === 'proj'));
      await mkdir(proj);
      await writeFile(join(proj, 'widget.html'), '<p>project</p>');
      await waitFor(
        'it comes back with its folder',
        async () => (await list()).some((w) => w.name === 'proj'),
        30_000,
      );
    },
  );

  await step(
    "built-in widgets: the plugin's Git widget is in every session, and pi.git reads the session's repository",
    async () => {
      const { execFileSync } = await import('node:child_process');
      const { writeFile } = await import('node:fs/promises');
      type W = { id: string; name: string; scope: string };
      const builtin = await waitFor(
        'the built-in Git widget',
        async () =>
          (await web.req<W[]>('GET', `${firstBase()}/widgets`)).find(
            (w) => w.name === 'git' && w.scope === 'builtin',
          ),
        30_000,
      );
      assert.ok(builtin);
      await assert.rejects(
        web.req('POST', `${firstBase()}/git`, { op: 'log', args: {} }),
        /not a git repository/,
      );
      await assert.rejects(
        web.req('POST', `${firstBase()}/git`, { op: 'push', args: {} }),
        /400/,
      );

      const cwd = dirs?.cwd as string;
      const sh = (...args: string[]) =>
        execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' });
      sh('init', '-q', '-b', 'main');
      sh('config', 'user.name', 'e2e');
      sh('config', 'user.email', 'e2e@example.com');
      await writeFile(join(cwd, 'notes.md'), 'hello\n');
      sh('add', 'notes.md');
      sh('commit', '-q', '-m', 'add notes');
      await writeFile(join(cwd, 'notes.md'), 'hello\nworld\n');

      const log = await web.req<{
        branch: string;
        commits: { hash: string; subject: string }[];
      }>('POST', `${firstBase()}/git`, { op: 'log', args: { limit: 10 } });
      assert.equal(log.branch, 'main');
      assert.equal(log.commits[0].subject, 'add notes');
      const shown = await web.req<{ patch: string }>(
        'POST',
        `${firstBase()}/git`,
        {
          op: 'show',
          args: { hash: log.commits[0].hash },
        },
      );
      assert.match(shown.patch, /\+hello/);
      const status = await web.req<{
        files: { path: string }[];
        patch: string;
      }>('POST', `${firstBase()}/git`, { op: 'status', args: {} });
      assert.ok(status.files.some((f) => f.path === 'notes.md'));
      assert.match(status.patch, /\+world/);
      await waitFor(
        'the branch in the session state',
        async () =>
          (await web.req<{ branch?: string | null }>('GET', firstBase()))
            .branch === 'main',
        30_000,
      );

      // The composer's completions: files for @, pi's commands for /.
      const files = await web.req<{ path: string; dir: boolean }[]>(
        'GET',
        `${firstBase()}/complete?kind=file&q=note`,
      );
      assert.equal(files[0]?.path, 'notes.md');
      const { commands, note } = await web.req<{
        commands: { name: string; source: string }[];
        note: string | null;
      }>('GET', `${firstBase()}/complete?kind=command&q=pimux`);
      assert.equal(note, null);
      assert.ok(
        commands.some((c) => c.name === 'pimux' && c.source === 'extension'),
        JSON.stringify(commands),
      );
      assert.ok(commands.some((c) => c.name === 'skill:pimux-widgets'));
      await assert.rejects(
        web.req('GET', `${firstBase()}/complete?kind=shell&q=x`),
        /400/,
      );

      // Turned off in settings: left out of the session's widgets, still on the machine's list.
      const inSession = async () =>
        (await web.req<W[]>('GET', `${firstBase()}/widgets`)).some(
          (w) => w.id === builtin.id,
        );
      await assert.rejects(
        bob.req('PUT', `/api/hosts/${hostId()}/widgets/${builtin.id}/enabled`, {
          enabled: false,
        }),
        /403|404/,
      );
      await web.req(
        'PUT',
        `/api/hosts/${hostId()}/widgets/${builtin.id}/enabled`,
        {
          enabled: false,
        },
      );
      assert.equal(await inSession(), false);
      const all = await web.req<(W & { enabled: boolean })[]>(
        'GET',
        `/api/hosts/${hostId()}/widgets`,
      );
      assert.equal(all.find((w) => w.id === builtin.id)?.enabled, false);
      await web.req(
        'PUT',
        `/api/hosts/${hostId()}/widgets/${builtin.id}/enabled`,
        {
          enabled: true,
        },
      );
      assert.equal(await inSession(), true);

      // The machine's pi packages through its daemon (owner only); the settings file is put back after.
      const { readFile } = await import('node:fs/promises');
      const settingsFile = join(dirs?.agentDir as string, 'settings.json');
      const original = await readFile(settingsFile, 'utf8').catch(() => null);
      try {
        const settings = original ? JSON.parse(original) : {};
        await writeFile(
          settingsFile,
          JSON.stringify({ ...settings, packages: ['npm:pi-e2e-example'] }),
        );
        type Pkg = { source: string; enabled: boolean };
        const packages = async () =>
          (
            await web.req<{ packages: Pkg[] }>(
              'GET',
              `/api/hosts/${hostId()}/packages`,
            )
          ).packages;
        assert.deepEqual(
          (await packages()).map((p) => [p.source, p.enabled]),
          [['npm:pi-e2e-example', true]],
        );
        await web.req('POST', `/api/hosts/${hostId()}/packages`, {
          op: 'disable',
          source: 'npm:pi-e2e-example',
        });
        assert.equal((await packages())[0].enabled, false);
        await web.req('POST', `/api/hosts/${hostId()}/packages`, {
          op: 'enable',
          source: 'npm:pi-e2e-example',
        });
        assert.equal((await packages())[0].enabled, true);
        await assert.rejects(
          web.req('POST', `/api/hosts/${hostId()}/packages`, {
            op: 'install',
            source: '--force',
          }),
          /source is one package/,
        );
        await assert.rejects(
          bob.req('GET', `/api/hosts/${hostId()}/packages`),
          /403|404/,
        );
        // Installed: its version where pi puts npm packages; pi's own version, kept for the machines table.
        const { mkdir } = await import('node:fs/promises');
        const installed = join(
          dirs?.agentDir as string,
          'npm/node_modules/pi-e2e-example',
        );
        await mkdir(installed, { recursive: true });
        await writeFile(
          join(installed, 'package.json'),
          JSON.stringify({ name: 'pi-e2e-example', version: '1.2.3' }),
        );
        const listed = await web.req<{
          pi: { version: string };
          packages: (Pkg & { kind: string; version?: string })[];
        }>('GET', `/api/hosts/${hostId()}/packages`);
        assert.match(listed.pi.version, /^\d+\.\d+/);
        assert.deepEqual(
          listed.packages.map((p) => [p.kind, p.version]),
          [['npm', '1.2.3']],
        );
        const host = (
          await web.req<{ id: string; piVersion: string | null }[]>(
            'GET',
            '/api/hosts',
          )
        ).find((h) => h.id === hostId());
        assert.equal(host?.piVersion, listed.pi.version);
        // Offline (PI_OFFLINE) pi checks nothing; the call itself works.
        assert.deepEqual(
          await web.req('GET', `/api/hosts/${hostId()}/packages/updates`),
          { updates: [] },
        );
      } finally {
        if (original === null) {
          const { rm } = await import('node:fs/promises');
          await rm(settingsFile, { force: true });
        } else {
          await writeFile(settingsFile, original);
        }
      }
    },
  );

  await step(
    "a session's MCP servers, as pi's /mcp: state from pi, reconnect, on/off and exposure saved to mcp.json, applied by /reload from the web",
    async () => {
      const { readFile, rm, writeFile } = await import('node:fs/promises');
      const mcpFile = join(dirs?.agentDir as string, 'mcp.json');
      await writeFile(
        mcpFile,
        JSON.stringify({
          mcpServers: {
            fake: {
              command: process.execPath,
              args: [join(REPO, 'packages/plugin/test/e2e/fake-mcp.ts')],
            },
            broken: { command: '/definitely/missing-mcp-server' },
            // Unreachable (a non-routable address): pi's /mcp waits for it, so pimux answers while still checking.
            slow: { url: 'http://10.255.255.1/mcp', timeout: 3 },
          },
        }),
      );
      try {
        // pi reads mcp.json when it starts: a new session.
        const { sessionId } = await web.req<{ sessionId: string }>(
          'POST',
          `/api/hosts/${hostId()}/spawn`,
          { cwd: dirs?.cwd },
        );
        const mcpBase = `/api/hosts/${hostId()}/sessions/${sessionId}/mcp`;
        type Server = {
          name: string;
          state?: string;
          tools: number;
          enabled: boolean;
          exposure: string;
          error?: string;
        };
        type Status = {
          exact: boolean;
          servers: Server[];
          pending: boolean;
          checking?: boolean;
        };
        const status = () => web.req<Status>('GET', mcpBase);
        // Right after start, the unreachable server keeps pi's /mcp waiting: an answer meanwhile, still checking.
        const early = await waitFor(
          'first status',
          () => status().catch(() => null),
          30_000,
        );
        if (early.checking) {
          assert.ok(early.servers.some((x) => x.state === 'connecting'));
        }
        const settled = await waitFor(
          'servers settled',
          async () => {
            const s = await status().catch(() => null);
            const byName = new Map(s?.servers.map((x) => [x.name, x]));
            return (
              byName.get('fake')?.state === 'connected' &&
              byName.get('broken')?.state === 'failed' &&
              s
            );
          },
          40_000,
        );
        assert.equal(
          settled.exact,
          true,
          'a daemon-run pi reports its own state',
        );
        const fake = settled.servers.find((x) => x.name === 'fake');
        assert.equal(fake?.tools, 1);
        assert.equal(fake?.exposure, 'codemode');
        assert.ok(settled.servers.find((x) => x.name === 'broken')?.error);
        // Asking for the state shows nothing in the transcript.
        const entries = await web.req<EntryRow[]>(
          'GET',
          `/api/hosts/${hostId()}/sessions/${sessionId}/entries`,
        );
        assert.ok(!entries.some((e) => JSON.stringify(e).includes('/mcp')));

        const reconnected = await web.req<{ output: string }>('POST', mcpBase, {
          op: 'reconnect',
          server: 'fake',
        });
        assert.match(reconnected.output, /fake/);

        await web.req('POST', mcpBase, {
          op: 'enabled',
          server: 'broken',
          enabled: false,
        });
        await web.req('POST', mcpBase, {
          op: 'exposure',
          server: 'fake',
          exposure: 'direct',
        });
        const saved = JSON.parse(await readFile(mcpFile, 'utf8')).mcpServers;
        assert.equal(saved.broken.enabled, false);
        assert.equal(saved.fake.exposure, 'direct');
        assert.equal(
          saved.fake.command,
          process.execPath,
          'the rest of the entry is kept',
        );
        assert.equal((await status()).pending, true);
        await assert.rejects(
          web.req('POST', mcpBase, {
            op: 'exposure',
            server: 'fake',
            exposure: 'everywhere',
          }),
          /exposure is/,
        );
        await assert.rejects(
          web.req('POST', mcpBase, { op: 'reconnect', server: '../x' }),
          /no such MCP server/,
        );

        // pi's /reload from the web applies them, even before the session's first prompt (nothing restarts).
        await web.req(
          'POST',
          `/api/hosts/${hostId()}/sessions/${sessionId}/reload`,
        );
        const applied = await waitFor(
          'applied after the reload',
          async () => {
            const s = await status().catch(() => null);
            const byName = new Map(s?.servers.map((x) => [x.name, x]));
            // The reloaded pi: nothing pending, and broken off in pi itself (no state), not only in the file.
            return (
              s?.pending === false &&
              byName.get('fake')?.state === 'connected' &&
              byName.get('broken')?.enabled === false &&
              byName.get('broken')?.state === undefined &&
              s
            );
          },
          40_000,
        );
        assert.equal(applied.pending, false);
        assert.equal(
          applied.servers.find((x) => x.name === 'fake')?.exposure,
          'direct',
        );
        await assert.rejects(
          bob.req(
            'POST',
            `/api/hosts/${hostId()}/sessions/${sessionId}/reload`,
          ),
          /403|404/,
        );
        await web.req(
          'POST',
          `/api/hosts/${hostId()}/sessions/${sessionId}/stop`,
        );
      } finally {
        await rm(mcpFile, { force: true });
      }
    },
  );

  await step(
    "moving a session: an idle running one starts again in the new folder; hiding stops it; one whose folder is gone can't start until moved",
    async () => {
      const { mkdtemp, rm } = await import('node:fs/promises');
      const { tmpdir } = await import('node:os');
      const place = await mkdtemp(join(tmpdir(), 'agg-e2e-move-'));
      const { sessionId } = await web.req<{ sessionId: string }>(
        'POST',
        `/api/hosts/${hostId()}/spawn`,
        { cwd: place },
      );
      const sBase = `/api/hosts/${hostId()}/sessions/${sessionId}`;
      await waitFor(
        'live',
        async () =>
          (await web.req<Summary>('GET', sBase).catch(() => null))?.connected,
      );
      await web.req('POST', `${sBase}/prompt`, {
        text: 'before the move',
        deliverAs: 'steer',
      });
      await waitFor('reply', async () =>
        (await managedTexts(sessionId)).some(
          ([, , t]) => t === 'echo: before the move',
        ),
      );
      // Idle and running: its pi stops for the move and starts again in the new folder.
      const next = await mkdtemp(join(tmpdir(), 'agg-e2e-move-'));
      await web.req('POST', `${sBase}/move`, { cwd: next });
      await waitFor('running again in the new folder', async () => {
        const s = await web.req<Summary>('GET', sBase).catch(() => null);
        return s?.connected && s.cwd === next;
      });
      await rm(place, { recursive: true });
      // Hiding an idle running one stops its pi first.
      await web.req('PUT', `${sBase}/hidden`, { hidden: true });
      assert.equal((await web.req<Summary>('GET', sBase)).connected, false);
      assert.ok(
        (await web.req<{ id: string }[]>('GET', '/api/hosts/hidden')).some(
          (h) => h.id === sessionId,
        ),
      );
      await web.req('PUT', `${sBase}/hidden`, { hidden: false });

      await rm(next, { recursive: true });
      await assert.rejects(
        web.req('POST', `${sBase}/prompt`, {
          text: 'where am I',
          deliverAs: 'steer',
        }),
        /folder is gone/,
      );
      await assert.rejects(
        web.req('POST', `${sBase}/move`, { cwd: '/definitely/missing' }),
        /not a directory/,
      );
      await assert.rejects(
        bob.req('POST', `${sBase}/move`, { cwd: dirs?.cwd }),
        /403|404/,
      );
      const moved = await web.req<{ cwd: string }>('POST', `${sBase}/move`, {
        cwd: dirs?.cwd,
      });
      assert.equal(moved.cwd, dirs?.cwd);
      assert.equal((await web.req<Summary>('GET', sBase)).cwd, dirs?.cwd);

      // pi starts again, in the new folder, with its history.
      await web.req('POST', `${sBase}/prompt`, {
        text: 'after the move',
        deliverAs: 'steer',
      });
      await waitFor(
        'reply after the move',
        async () =>
          (await managedTexts(sessionId)).some(
            ([, , t]) => t === 'echo: after the move',
          ),
        60_000,
      );
      assert.ok(
        (await managedTexts(sessionId)).some(
          ([, , t]) => t === 'echo: before the move',
        ),
      );
      const list = await web
        .req<{ id: string; file: string }[]>(
          'GET',
          `/api/hosts/${hostId()}/resumable`,
        )
        .catch(() => []);
      assert.ok(
        !list.some(
          (r) => r.id === sessionId && r.file.includes('agg-e2e-move-'),
        ),
        'no file left in the old folder',
      );
      await web.req('POST', `${sBase}/stop`);
    },
  );

  await step(
    'agent to agent: a pi starts and prompts a session on a machine that allows agents, and gets its reply',
    async () => {
      const prompt = (text: string) =>
        web.req('POST', `${firstBase()}/prompt`, { text, deliverAs: 'steer' });
      const results = async () =>
        (await web.req<EntryRow[]>('GET', `${firstBase()}/entries?limit=40`))
          .filter((r) => r.entry.message?.role === 'toolResult')
          .map((r) => JSON.stringify(r.entry.message?.content));
      // The tool result that wasn't there before the prompt (the window of entries slides).
      const result = async (before: string[]) =>
        (await waitFor(
          'the tool answered',
          async () => (await results()).find((r) => !before.includes(r)),
          90_000,
        )) as string;
      const send = (args: Record<string, unknown>) =>
        `tool pimux_send ${JSON.stringify({ host: 'e2e', waitSeconds: 60, ...args })}`;

      let before = await results();
      await prompt(send({ cwd: dirs?.cwd, text: 'hello from afar' }));
      assert.match(await result(before), /agents are blocked/);

      await web.req('PUT', `/api/hosts/${hostId()}/agents`, { allowed: true });
      const hosts = await web.req<{ name: string; agents: boolean }[]>(
        'GET',
        '/api/hosts',
      );
      assert.ok(hosts.find((h) => h.name === 'e2e')?.agents);

      before = await results();
      await prompt(send({ cwd: dirs?.cwd, text: 'hello from afar' }));
      const started = await result(before);
      assert.match(started, /: done/);
      assert.match(started, /hello from afar/);
      const remote = started.match(/session ([0-9a-f-]{36})/)?.[1] as string;
      assert.ok(remote && remote !== firstSession(), started);
      // The other agent read it under a sender block naming this session.
      assert.ok(
        started.includes(
          `echo: <agent-message from-host=\\"e2e\\" from-session=\\"${firstSession()}\\"`,
        ),
        started,
      );
      const listed = await web.req<{ id: string; invokedBy?: string | null }[]>(
        'GET',
        '/api/sessions',
      );
      assert.equal(
        listed.find((x) => x.id === remote)?.invokedBy,
        firstSession(),
        'the started session nests under the one that started it',
      );

      before = await results();
      await prompt(send({ session: remote, text: 'and again' }));
      assert.match(await result(before), /and again/);

      before = await results();
      await prompt(send({ session: firstSession(), text: 'me?' }));
      assert.match(await result(before), /this session itself/);

      const remoteBase = `/api/hosts/${hostId()}/sessions/${remote}`;
      await web.req('PUT', `${remoteBase}/inbox`, { inbox: 'replies' });
      assert.equal(
        (await web.req<{ inbox: string }>('GET', remoteBase)).inbox,
        'replies',
      );
      before = await results();
      await prompt(send({ session: remote, text: 'blocked?' }));
      assert.match(await result(before), /only as replies/);
      await web.req('PUT', `${remoteBase}/inbox`, { inbox: 'open' });

      // Agents blocked: the remote may still reply, once per message it got from this session (two).
      await web.req('PUT', `/api/hosts/${hostId()}/agents`, { allowed: false });
      const remoteResults = async () =>
        (await web.req<EntryRow[]>('GET', `${remoteBase}/entries?limit=40`))
          .filter((r) => r.entry.message?.role === 'toolResult')
          .map((r) => ({
            seq: r.seq,
            text: JSON.stringify(r.entry.message?.content),
          }));
      const reply = `tool pimux_send ${JSON.stringify({ host: 'e2e', session: firstSession(), text: 'got it' })}`;
      for (const expected of [/: replied/, /: replied/, /agents are blocked/]) {
        // By sequence: two replies may read alike.
        const last = Math.max(0, ...(await remoteResults()).map((r) => r.seq));
        await web.req('POST', `${remoteBase}/prompt`, {
          text: reply,
          deliverAs: 'steer',
        });
        const got = (
          await waitFor(
            'the reply tool answered',
            async () => (await remoteResults()).find((r) => r.seq > last),
            60_000,
          )
        ).text;
        assert.match(got, expected);
      }
      await waitFor(
        'the reply reached this session as an agent message',
        async () =>
          JSON.stringify(
            await web.req('GET', `${firstBase()}/entries?limit=60`),
          ).includes('reply=\\"true\\">\\ngot it'),
        30_000,
      );

      await web.req('PUT', `/api/hosts/${hostId()}/agents`, { allowed: true });
      before = await results();
      await prompt(
        `tool pimux_stop ${JSON.stringify({ host: 'e2e', session: remote })}`,
      );
      assert.match(await result(before), /stopped/);

      await web.req('POST', `${remoteBase}/stop`);
      await web.req('PUT', `/api/hosts/${hostId()}/agents`, { allowed: false });
    },
  );

  await step(
    'storage used: per machine, per session, per account',
    async () => {
      type Usage = {
        hosts: { id: string; sessions: number; bytes: number }[];
        total: number;
      };
      const usage = await web.req<Usage>('GET', '/api/me/usage');
      const own = usage.hosts.find((h) => h.id === hostId());
      assert.ok(own && own.sessions > 0 && own.bytes > 0, JSON.stringify(own));
      const sum = usage.hosts.reduce((n, h) => n + h.bytes, 0);
      assert.ok(usage.total >= sum, `total ${usage.total} >= hosts ${sum}`);

      const session = await web.req<{ bytes: number }>('GET', firstBase());
      assert.ok(session.bytes > 0 && session.bytes <= own.bytes);

      await assert.rejects(web.req('GET', '/api/admin/users'), /403/);
      const users = await admin.req<{ name: string; bytes: number }[]>(
        'GET',
        '/api/admin/users',
      );
      assert.equal(
        users.find((u) => u.name === 'alice')?.bytes,
        usage.total,
        'the admin sees the same account total',
      );
    },
  );

  await step('admins manage members; disabled users lose access', async () => {
    type Member = { id: string; name: string; role: string; self: boolean };
    const members = () => admin.req<Member[]>('GET', '/api/admin/users');
    const idOf = async (name: string) =>
      (await members()).find((u) => u.name === name)?.id ?? '';
    await assert.rejects(web.req('GET', '/api/admin/users'), /403/);

    await admin.req('POST', '/api/admin/users', {
      username: 'erin',
      password: 'erin-first-pw',
    });
    await assert.rejects(
      admin.req('POST', '/api/admin/users', {
        username: 'ERIN',
        password: 'whatever-pw',
      }),
      /409/,
    );
    const erin = new Web(server.url);
    assert.equal(await erin.passwordLogin('erin', 'erin-first-pw'), 204);
    const erinId = await idOf('erin');

    await admin.req('PUT', `/api/admin/users/${erinId}/role`, {
      role: 'admin',
    });
    assert.ok((await erin.req<Member[]>('GET', '/api/admin/users')).length);
    await admin.req('PUT', `/api/admin/users/${erinId}/role`, {
      role: 'member',
    });
    await assert.rejects(erin.req('GET', '/api/admin/users'), /403/);

    await admin.req('PUT', `/api/admin/users/${erinId}/password`, {
      password: 'erin-reset-pw',
    });
    assert.equal(await erin.passwordLogin('erin', 'erin-first-pw'), 401);
    assert.equal(await erin.passwordLogin('erin', 'erin-reset-pw'), 204);

    const self = (await members()).find((u) => u.self);
    await assert.rejects(
      admin.req('PUT', `/api/admin/users/${self?.id}/disabled`, {
        disabled: true,
      }),
      /409/,
    );

    await admin.req('PUT', `/api/admin/users/${erinId}/disabled`, {
      disabled: true,
    });
    await assert.rejects(erin.req('GET', '/api/me'), /401/);
    assert.equal(await erin.passwordLogin('erin', 'erin-reset-pw'), 403);
    await admin.req('PUT', `/api/admin/users/${erinId}/disabled`, {
      disabled: false,
    });
    assert.equal(await erin.passwordLogin('erin', 'erin-reset-pw'), 204);

    // Last: disabling alice cuts her machines, and her host token stops working.
    const sse = web.sse(`${firstBase()}/events`);
    await waitFor('alice stream', async () =>
      sse.events.some((e) => e.event === 'state'),
    );
    await admin.req('PUT', `/api/admin/users/${await idOf('alice')}/disabled`, {
      disabled: true,
    });
    await assert.rejects(web.req('GET', '/api/sessions'), /401/);
    const ws = new WebSocket(`${server.url.replace('http', 'ws')}/ws/host`);
    const code = await new Promise<number>((resolve) => {
      ws.onopen = () =>
        ws.send(
          JSON.stringify({
            type: 'hello',
            token: hostToken,
            protocol: 1,
            processId: 'probe',
            hostName: 'probe',
            piVersion: '0',
          }),
        );
      ws.onclose = (e) => resolve(e.code);
    });
    assert.equal(code, 4401);
    await waitFor('alice stream cut', async () => sse.done, 30_000);
  });
} finally {
  daemon?.kill('SIGTERM');
  await stopKept(dirs?.agentDir);
  pi?.stop();
  server.proc.kill();
  llm.close();
}

if (failures.length > 0) {
  console.log(
    `\n${failures.length} failed. pi stderr:\n${pi?.stderr.slice(-3000)}\ndaemon log:\n${daemonLog.slice(-3000)}\nserver log tail:\n${server.log().slice(-3000)}`,
  );
  process.exit(1);
}
console.log('\nall e2e steps passed');
