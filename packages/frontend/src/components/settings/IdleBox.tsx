import { Box } from '@pi-aggregator/design/components';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { setIdleLimits } from '#/lib/api';
import type { IdleLimits } from '#/lib/dtos';
import { buttonClass, inputClass } from '../ui';

const FIELDS: {
  key: keyof IdleLimits;
  label: string;
  unit: string;
  max: number;
}[] = [
  { key: 'warmMinutes', label: 'opened, nothing sent', unit: 'min', max: 1440 },
  { key: 'idleMinutes', label: 'after it last worked', unit: 'min', max: 1440 },
  { key: 'maxIdle', label: 'idle ones per machine', unit: 'at most', max: 50 },
];

/** When pi that a host daemon runs (sessions started or resumed from the web) are stopped once idle. */
export function IdleBox({ limits }: { limits: IdleLimits }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(limits);
  const save = useMutation({
    mutationFn: () => setIdleLimits(draft),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['me'] }),
  });
  const changed = FIELDS.some((f) => draft[f.key] !== limits[f.key]);

  return (
    <Box>
      <Box.Header title="idle sessions" uppercase />
      <p className="text-muted text-sm mb-2">
        Opening an offline session starts its pi, so its commands and status are
        there before you send anything. pi that a machine&apos;s daemon runs
        stop once idle, and start again on the next prompt or opening: never
        while working, waiting for an answer, or open somewhere. Terminal pi are
        never stopped. 0 turns a limit off.
      </p>
      <form
        className="flex flex-row flex-wrap items-end gap-x-4 gap-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {FIELDS.map((f) => (
          <label key={f.key} className="flex flex-col text-sm">
            <span className="text-muted">{f.label}</span>
            <span className="flex flex-row items-baseline gap-1">
              {f.unit === 'at most' && (
                <span className="text-muted">{f.unit}</span>
              )}
              <input
                className={`${inputClass} w-16`}
                type="number"
                inputMode="numeric"
                min={0}
                max={f.max}
                required
                value={draft[f.key]}
                onChange={(e) =>
                  setDraft({ ...draft, [f.key]: Number(e.target.value) })
                }
              />
              {f.unit === 'min' && <span className="text-muted">{f.unit}</span>}
            </span>
          </label>
        ))}
        <button
          type="submit"
          className={buttonClass}
          disabled={!changed || save.isPending}
        >
          save
        </button>
        {save.isSuccess && !changed && (
          <span className="text-green text-sm">saved</span>
        )}
        {save.error && (
          <span className="text-red text-sm">{save.error.message}</span>
        )}
      </form>
    </Box>
  );
}
