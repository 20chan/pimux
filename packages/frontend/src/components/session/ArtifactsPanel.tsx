import { useQuery } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState } from 'react';
import { fetchArtifacts } from '#/lib/api';
import { ImagePreview } from './ImageBlock';
import { useArtifactUrl, useSessionBase } from './SessionBaseContext';

const formatSize = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)} KB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** The session's images and files, oldest first: it opens at the end, on the newest. */
export function ArtifactsPanel() {
  const base = useSessionBase();
  const artifactUrl = useArtifactUrl();
  const [preview, setPreview] = useState<{ src: string; alt: string } | null>(
    null,
  );
  const artifacts = useQuery({
    queryKey: ['artifacts', base],
    queryFn: () => fetchArtifacts(base),
  });
  const list = [...(artifacts.data ?? [])].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  );
  const end = useRef<HTMLDivElement>(null);
  // The pane keeps its scroll from the tab before (the prompts' is at their end): its end, the newest, goes in view.
  // Only the pane scrolls, not the page around it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: again when files come in
  useLayoutEffect(() => {
    let pane = end.current?.parentElement ?? null;
    while (pane && !/auto|scroll/.test(getComputedStyle(pane).overflowY)) {
      pane = pane.parentElement;
    }
    if (pane) {
      pane.scrollTop = pane.scrollHeight;
    }
  }, [list.length]);

  return (
    <div className="space-y-2">
      {artifacts.data?.length === 0 && (
        <div className="text-muted">No images or files yet.</div>
      )}
      <div className="grid grid-cols-3 gap-1.5">
        {list.map((a) =>
          a.mime.startsWith('image/') && a.mime !== 'image/svg+xml' ? (
            <button
              key={a.id}
              type="button"
              className="block border border-muted/60 aspect-square overflow-hidden cursor-zoom-in hover:border-fg"
              title={a.name ?? a.mime}
              onClick={() =>
                setPreview({ src: artifactUrl(a.id), alt: a.name ?? 'image' })
              }
            >
              <img
                src={artifactUrl(a.id)}
                alt={a.name ?? 'image'}
                loading="lazy"
                className="w-full h-full object-cover"
              />
            </button>
          ) : (
            // Non-images (and SVGs, which could run script inline) open as a download.
            <a
              key={a.id}
              href={artifactUrl(a.id)}
              target="_blank"
              rel="noreferrer"
              className="block border border-muted/60 aspect-square overflow-hidden p-1 text-xs break-all hover:border-fg"
              title={a.name ?? a.mime}
            >
              {a.name ?? a.mime}
              <div className="text-muted">{formatSize(a.size)}</div>
            </a>
          ),
        )}
      </div>
      <div ref={end} />
      {preview && (
        <ImagePreview {...preview} onClose={() => setPreview(null)} />
      )}
    </div>
  );
}
