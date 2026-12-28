import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  answerWidgetRun,
  changeWidgetState,
  closeWidgetFrame,
  fetchWidgetFrame,
  reportWidgetErrors,
  reportWidgetFrame,
  sendPrompt,
  widgetGit,
} from '#/lib/api';
import type { WidgetDetail } from '#/lib/dtos';
import { THEME_EVENT } from '#/lib/theme';
import {
  bridgeMessage,
  CHANNEL,
  frameHeight,
  widgetSendText,
} from '#/lib/widgetBridge';
import { widgetTheme } from '#/lib/widgetTheme';
import { widgetQueryOptions } from '../queries';
import { WIDGET_RUN_EVENT, type WidgetRun } from '../sessions/useHostEvents';

const REPORT_MS = 15_000;

/**
 * One version of a widget in its sandboxed frame (served by `/w/<token>`, an origin of its own). The page relays the
 * bridge: the shared state and who has it open in, the frame's changes to the server, its sends as prompts to the
 * session, its errors to the agent, and the agent's `widget_run` code in and its answer back.
 */
export function WidgetFrame({
  hostId,
  widget,
  version,
  sessionBase,
  canDrive,
  fill,
  onError,
}: {
  hostId: string;
  widget: WidgetDetail;
  version: number;
  /** The session it is shown in: where `pi.send` goes. */
  sessionBase?: string;
  canDrive: boolean;
  /** Fill the parent's height (a pinned tab) instead of growing to the widget's. */
  fill?: boolean;
  onError?: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  const frame = useRef<HTMLIFrameElement>(null);
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const [ready, setReady] = useState(false);
  const [height, setHeight] = useState(160);
  // This frame's id for presence and widget_run: one per mount, a new version is a new frame.
  // Not crypto.randomUUID: that exists only on secure pages (HTTPS, localhost), and pimux may be served over plain HTTP.
  const [frameId] = useState(() =>
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join(''),
  );
  const presenceValue = useRef<string | null>(null);
  const reported = useRef(new Set<string>());
  const pendingErrors = useRef<string[]>([]);
  const errorTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // The path ends with the session id: where errors go for the agent.
  const sessionId = sessionBase?.split('/').at(-1) ?? null;

  useEffect(() => {
    let current = true;
    setUrl(undefined);
    setReady(false);
    fetchWidgetFrame(hostId, widget.id, version).then(
      (answer) => current && setUrl(answer.url),
      (error: Error) => current && setFailed(error.message),
    );
    return () => {
      current = false;
    };
  }, [hostId, widget.id, version]);

  const post = (message: object) =>
    frame.current?.contentWindow?.postMessage(
      { channel: CHANNEL, ...message },
      '*',
    );
  // biome-ignore lint/correctness/useExhaustiveDependencies: the revision marks a new state
  useEffect(() => {
    if (ready) {
      post({ kind: 'state', value: widget.state, revision: widget.revision });
    }
  }, [ready, widget.revision]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: people come from the same query as the widget
  useEffect(() => {
    if (ready) {
      post({
        kind: 'presence',
        people: widget.people.map((p) => ({ ...p, me: p.frame === frameId })),
      });
    }
  }, [ready, widget.people]);

  const report = useEffectEvent(() =>
    reportWidgetFrame(hostId, widget.id, frameId, {
      version,
      visible: document.visibilityState === 'visible',
      value: presenceValue.current,
      sessionId,
    }).then(
      (people) =>
        queryClient.setQueryData<WidgetDetail>(
          widgetQueryOptions(hostId, widget.id).queryKey,
          (old) => old && { ...old, people },
        ),
      () => undefined,
    ),
  );
  useEffect(() => {
    if (!ready) {
      return;
    }
    void report();
    const timer = setInterval(() => void report(), REPORT_MS);
    const onVisibility = () => void report();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [ready]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: one frame id per mount
  useEffect(() => {
    const close = () => void closeWidgetFrame(hostId, widget.id, frameId);
    addEventListener('pagehide', close);
    return () => {
      removeEventListener('pagehide', close);
      close();
    };
  }, []);

  const onRun = useEffectEvent((event: Event) => {
    const run = (event as CustomEvent<WidgetRun>).detail;
    if (run.frame !== frameId || run.widgetId !== widget.id) {
      return;
    }
    if (ready) {
      post({ kind: 'run', id: run.askId, code: run.code });
    } else {
      void answerWidgetRun(hostId, widget.id, frameId, {
        askId: run.askId,
        ok: false,
        error: 'the widget has not loaded yet',
      });
    }
  });
  useEffect(() => {
    addEventListener(WIDGET_RUN_EVENT, onRun);
    return () => removeEventListener(WIDGET_RUN_EVENT, onRun);
  }, []);

  // Each text once per frame, in batches: a widget erroring in a loop sends one request a second at most.
  const reportError = (text: string) => {
    if (reported.current.has(text) || reported.current.size >= 20) {
      return;
    }
    reported.current.add(text);
    pendingErrors.current.push(text);
    errorTimer.current ??= setTimeout(() => {
      errorTimer.current = undefined;
      const texts = pendingErrors.current.splice(0);
      void reportWidgetErrors(hostId, widget.id, {
        version,
        sessionId,
        texts,
      }).catch(() => undefined);
    }, 1000);
  };

  const refetch = () =>
    queryClient.invalidateQueries(widgetQueryOptions(hostId, widget.id));
  // biome-ignore lint/correctness/useExhaustiveDependencies: post reads the frame's current window
  useEffect(() => {
    if (!ready) {
      return;
    }
    const onTheme = async () =>
      post({ kind: 'theme', ...(await widgetTheme()) });
    window.addEventListener(THEME_EVENT, onTheme);
    return () => window.removeEventListener(THEME_EVENT, onTheme);
  }, [ready]);
  const onMessage = useEffectEvent(async (event: MessageEvent) => {
    // Only this frame's own window; a frame loaded before or another widget's is not this one.
    if (!frame.current || event.source !== frame.current.contentWindow) {
      return;
    }
    const message = bridgeMessage(event.data);
    if (!message) {
      return;
    }
    switch (message.kind) {
      case 'ready':
        setReady(true);
        post({ kind: 'theme', ...(await widgetTheme()) });
        return;
      case 'height':
        setHeight(message.px);
        return;
      case 'error':
        onError?.(message.text);
        reportError(message.text);
        return;
      case 'presence-set':
        presenceValue.current = message.json;
        void report();
        return;
      case 'git':
        try {
          if (!sessionBase) {
            throw new Error('the widget is not shown in a session');
          }
          const data = await widgetGit(sessionBase, message.op, message.args);
          post({ kind: 'git-result', id: message.id, ok: true, data });
        } catch (error) {
          post({
            kind: 'git-result',
            id: message.id,
            ok: false,
            error: (error as Error).message,
          });
        }
        return;
      case 'answer':
        void answerWidgetRun(hostId, widget.id, frameId, {
          askId: message.id,
          ok: message.ok,
          ...(message.ok ? { json: message.json } : { error: message.error }),
        }).catch(() => undefined);
        return;
      case 'change':
        try {
          if (!canDrive) {
            throw new Error('read-only access');
          }
          const { revision } = await changeWidgetState(
            hostId,
            widget.id,
            message.ops,
          );
          post({ kind: 'changed', id: message.id, ok: true, revision });
        } catch (error) {
          post({
            kind: 'changed',
            id: message.id,
            ok: false,
            error: (error as Error).message,
          });
        }
        void refetch();
        return;
      case 'send':
        try {
          if (!sessionBase) {
            throw new Error('the widget is not shown in a session');
          }
          if (!canDrive) {
            throw new Error('read-only access');
          }
          await sendPrompt(sessionBase, {
            text: widgetSendText(widget.name, version, message.json),
            artifactIds: [],
            deliverAs: 'steer',
          });
          post({ kind: 'sent', id: message.id, ok: true });
        } catch (error) {
          post({
            kind: 'sent',
            id: message.id,
            ok: false,
            error: (error as Error).message,
          });
        }
    }
  });
  useEffect(() => {
    const listener = (event: MessageEvent) => void onMessage(event);
    addEventListener('message', listener);
    return () => removeEventListener('message', listener);
  }, []);

  if (failed) {
    return <div className="p-2 text-sm text-red">{failed}</div>;
  }
  if (!url) {
    return <div className="p-2 text-sm text-muted">loading widget…</div>;
  }
  return (
    <iframe
      ref={frame}
      src={url}
      title={widget.title ?? widget.name}
      // Also in the frame's own policy: without allow-same-origin it runs in an origin of its own.
      sandbox="allow-scripts allow-modals"
      // Transparent: the widget's page has pimux's background (the bridge's defaults), so it sits in the page.
      className={fill ? 'w-full h-full block' : 'w-full block'}
      style={fill ? undefined : { height: frameHeight(height) }}
    />
  );
}
