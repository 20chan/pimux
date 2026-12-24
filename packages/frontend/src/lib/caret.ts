// The textarea styles that decide where its text wraps.
const COPIED = [
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'letterSpacing',
  'lineHeight',
  'textTransform',
  'wordSpacing',
  'tabSize',
  'textIndent',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'wordBreak',
] as const;

/**
 * Where the caret at `index` sits vertically in a textarea, in px from its text's top: a copy of the textarea
 * laid out the same way. Two positions with the same value are on the same visual (wrapped) line.
 */
export function caretTop(el: HTMLTextAreaElement, index: number): number {
  const style = getComputedStyle(el);
  const mirror = document.createElement('div');
  for (const p of COPIED) {
    mirror.style[p] = style[p];
  }
  Object.assign(mirror.style, {
    position: 'absolute',
    visibility: 'hidden',
    top: '0',
    left: '-9999px',
    boxSizing: 'border-box',
    border: '0',
    width: `${el.clientWidth}px`,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'break-word',
  });
  mirror.textContent = el.value.slice(0, index);
  const mark = document.createElement('span');
  mark.textContent = el.value.slice(index) || '.';
  mirror.append(mark);
  document.body.append(mirror);
  const top = mark.offsetTop;
  mirror.remove();
  return top;
}
