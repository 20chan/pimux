import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { type InputHTMLAttributes, useId } from 'react';
import { fetchDirs } from '#/lib/api';
import { inputClass } from './ui';

/**
 * A folder on one machine: suggests that machine's own folders under what is typed (its host daemon lists them), and
 * with nothing typed yet, its recent ones. Any path can still be typed.
 */
export function FolderInput({
  hostId,
  value,
  onChange,
  recent = [],
  className,
  ...rest
}: {
  hostId: string | undefined;
  value: string;
  onChange: (value: string) => void;
  /** Folders of the machine's recent sessions, offered before anything is typed. */
  recent?: string[];
} & Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'value' | 'onChange' | 'list'
>) {
  const list = useId();
  const dirs = useQuery({
    queryKey: ['dirs', hostId, value],
    queryFn: () => fetchDirs(hostId as string, value),
    enabled: Boolean(hostId),
    staleTime: 10_000,
    // The last answer stays while the next one comes: the list doesn't blink as one types.
    placeholderData: keepPreviousData,
  });
  const options = [
    ...new Set([
      ...(value.trim() === '' ? recent : []),
      ...(dirs.data?.dirs ?? []),
    ]),
  ];
  return (
    <>
      <input
        className={className ?? inputClass}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        list={list}
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        {...rest}
      />
      <datalist id={list}>
        {options.map((d) => (
          <option key={d} value={d} />
        ))}
      </datalist>
    </>
  );
}
