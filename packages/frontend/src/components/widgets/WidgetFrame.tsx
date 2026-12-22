import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { changeWidgetState, fetchWidgetFrame, sendPrompt } from '#/lib/api';
import type { WidgetDetail } from '#/lib/dtos';
import {
  bridgeMessage,
  CHANNEL,
  frameHeight,
  widgetSendText,
} from '#/lib/widgetBridge';
import { widgetQueryOptions } from '../queries';

/**
 * One version of a widget in its sandboxed frame (served by `/w/<token>`, an origin of its own). The page relays the
 * bridge: the shared state in, the frame's changes to the server, its sends as prompts to the session.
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

  const refetch = () =>
    queryClient.invalidateQueries(widgetQueryOptions(hostId, widget.id));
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
        return;
      case 'height':
        setHeight(message.px);
        return;
      case 'error':
        onError?.(message.text);
        return;
      case 'change':
        try {
          if (!canDrive) {
            throw new Error('read-only access');
          }
          await changeWidgetState(hostId, widget.id, message.ops);
          post({ kind: 'changed', id: message.id, ok: true });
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
      className={
        fill ? 'w-full h-full block bg-white' : 'w-full block bg-white'
      }
      style={fill ? undefined : { height: frameHeight(height) }}
    />
  );
}
