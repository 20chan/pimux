import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

export function useHostEvents() {
  const queryClient = useQueryClient();

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const source = new EventSource('/api/events');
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
      timer ??= setTimeout(() => {
        timer = undefined;
        void queryClient.invalidateQueries({ queryKey: ['sessions'] });
        void queryClient.invalidateQueries({ queryKey: ['hosts'] });
      }, 300);
    });
    return () => {
      clearTimeout(timer);
      source.close();
    };
  }, [queryClient]);
}
