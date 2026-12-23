import { memo, useState } from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { linkParts } from '#/lib/utils/paths';

// react-markdown renders no raw HTML by default: model output can't inject markup.
const markdownClass = [
  'min-w-0 break-words',
  '[&_p]:my-2.5 [&_ul]:my-1.5 [&_ol]:my-1.5 [&_ul]:pl-5 [&_ol]:pl-[4ch] [&_ul]:list-disc [&_ol]:list-decimal',
  '[&_h1]:font-bold [&_h2]:font-bold [&_h3]:font-bold [&_h1]:mt-3 [&_h2]:mt-3 [&_h3]:mt-2',
  '[&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:border-muted [&_blockquote]:pl-2 [&_blockquote]:text-muted',
  '[&_pre]:my-1.5 [&_pre]:p-2 [&_pre]:bg-fg/5 [&_pre]:overflow-x-auto [&_pre]:text-sm',
  '[&_:not(pre)>code]:bg-fg/10 [&_:not(pre)>code]:px-1',
  '[&_table]:my-1.5 [&_table]:block [&_table]:overflow-x-auto [&_th]:border [&_td]:border [&_th]:border-muted [&_td]:border-muted [&_th]:px-1 [&_td]:px-1',
].join(' ');

// Memoized: the transcript re-renders on every streamed update, and parsing is the expensive part.
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className={markdownClass}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        // Link targets as written: `a` below only makes web and mail ones links, the rest is text (as pi prints them).
        urlTransform={(url, key) =>
          key === 'href' ? url : defaultUrlTransform(url)
        }
        components={{
          a: ({ href, children, node }) => {
            const { url, target } = linkParts(href, textOf(node));
            return url ? (
              <a href={url} target="_blank" rel="noreferrer noopener">
                {children}
              </a>
            ) : (
              <>
                {children}
                {target && <CopyTarget target={target} />}
              </>
            );
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});

type Node = { type: string; value?: string; children?: Node[] };

/** The link's text as written (its code spans included), to tell whether it already shows the target. */
const textOf = (node: Node | undefined): string =>
  node?.value ?? node?.children?.map(textOf).join('') ?? '';

/** A link's target that doesn't open here (a code path): a click copies it, "copied" shows at the pointer. */
function CopyTarget({ target }: { target: string }) {
  const [tip, setTip] = useState<{ x: number; y: number } | null>(null);
  const copy = (at: { x: number; y: number }) =>
    void copyText(target).then((ok) => {
      if (ok) {
        setTip(at);
        setTimeout(() => setTip(null), 1200);
      }
    });
  return (
    <>
      {' '}
      {/* biome-ignore lint/a11y/useSemanticElements: a <button> is inline-block, so a long path would not wrap */}
      <span
        role="button"
        tabIndex={0}
        title="copy"
        aria-label={`copy ${target}`}
        className="text-muted cursor-pointer underline decoration-dotted underline-offset-2 hover:decoration-solid"
        onClick={(e) => copy({ x: e.clientX, y: e.clientY })}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            const r = e.currentTarget.getBoundingClientRect();
            copy({ x: r.left, y: r.top });
          }
        }}
      >
        ({target})
      </span>
      {tip &&
        createPortal(
          <span
            role="status"
            className="fixed z-50 pointer-events-none -translate-y-full -mt-1 px-1 text-xs bg-fg text-bg"
            style={{ left: tip.x, top: tip.y }}
          >
            copied
          </span>,
          document.body,
        )}
    </>
  );
}

/** navigator.clipboard needs https or localhost; over plain http the old copy command still works. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}
