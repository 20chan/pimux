import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { WidgetDetail, WidgetPerson } from '#/lib/dtos';

/** A `widget_run` for one frame on this page: `WidgetFrame` with that id runs it. */
export const WIDGET_RUN_EVENT = 'pimux-widget-run';
export interface WidgetRun {
  widgetId: string;
  frame: string;
  askId: string;
  code: string;
}

export function useHostEvents() {
  const queryClient = useQueryClient();

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const source = new EventSource('/api/events');
    source.addEventListener('presence', (event) => {
      const { hostId, widgetId, people } = JSON.parse(event.data) as {
        hostId: string;
        widgetId: string;
        people: WidgetPerson[];
      };
      queryClient.setQueryData<WidgetDetail>(
        ['widgets', hostId, widgetId],
        (old) => old && { ...old, people },
      );
    });
    source.addEventListener('widget-run', (event) => {
      dispatchEvent(
        new CustomEvent<WidgetRun>(WIDGET_RUN_EVENT, {
          detail: JSON.parse(event.data),
        }),
      );
    });
    source.addEventListener('changed', (event) => {
      // A widget's change refetches only widgets, at once: its frames show it live.
      try {
        if (JSON.parse(event.data).kind === 'widget') {
          void queryClient.invalidateQueries({ queryKey: ['widgets'] });
          return;
        }
      } catch {
        // not JSON: refetch the lists as for any change
      }
      // At most once a second: working pi report often, and every open tab refetches the whole list.
      timer ??= setTimeout(() => {
        timer = undefined;
        void queryClient.invalidateQueries({ queryKey: ['sessions'] });
        void queryClient.invalidateQueries({ queryKey: ['hosts'] });
      }, 1000);
    });
    return () => {
      clearTimeout(timer);
      source.close();
    };
  }, [queryClient]);
}
