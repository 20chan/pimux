import { memo } from 'react';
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
                {target && <span className="text-muted"> ({target})</span>}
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
