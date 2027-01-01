import type { ContentBlock, PiMessage, ToolProgress } from '#/lib/dtos';
import { blocksOf, ImageBlock } from './ImageBlock';
import { Markdown } from './Markdown';
import { ToolCallView } from './ToolCallView';

export interface ContentBlocksProps {
  content: string | ContentBlock[] | undefined;
  /** toolResult messages by toolCallId, to render results inside their call. */
  results?: Map<string, PiMessage>;
  tools?: Map<string, ToolProgress>;
}

export function ContentBlocks({ content, results, tools }: ContentBlocksProps) {
  return (
    <>
      {blocksOf(content).map((block, i) => {
        const key = `${block.type}-${i}`;
        switch (block.type) {
          case 'text':
            return block.text.trim() ? (
              <Markdown key={key} text={block.text} />
            ) : null;
          case 'thinking':
            return (
              <details key={key} className="text-muted text-sm my-1">
                <summary className="cursor-pointer select-none">
                  thinking
                </summary>
                <div className="whitespace-pre-wrap pl-2 border-l border-muted">
                  {/* Models end their thinking with a newline: shown as written, it is an empty last line. */}
                  {block.redacted ? '[redacted]' : block.thinking.trim()}
                </div>
              </details>
            );
          case 'toolCall':
            return (
              <ToolCallView
                key={key}
                call={block}
                result={results?.get(block.id)}
                running={tools?.has(block.id) ?? false}
                progress={tools?.get(block.id)}
              />
            );
          case 'image':
            return <ImageBlock key={key} block={block} />;
          default:
            return null;
        }
      })}
    </>
  );
}
