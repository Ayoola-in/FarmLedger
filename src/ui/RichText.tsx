// Shows the simple formatting AI models write (Markdown bold, italics, lists,
// headings, and the <b>/<i>/<br> tags some send) as real formatting. Builds
// React elements only: no HTML from the model is ever put into the page.
import { Fragment, type ReactNode } from 'react';

/** The few HTML tags models use for formatting, turned into Markdown first. */
function normaliseTags(text: string): string {
  return text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<(b|strong)>([\s\S]*?)<\/\1>/gi, '**$2**')
    .replace(/<(i|em)>([\s\S]*?)<\/\1>/gi, '*$2*');
}

// **bold**, __bold__, `code`, *italic*, _italic_. Markers must hug the text, so "2 * 3" and Pen_A stay as they are.
const INLINE = /\*\*(?=\S)([\s\S]+?)(?<=\S)\*\*|__(?=\S)([\s\S]+?)(?<=\S)__|`([^`\n]+)`|(?<![\w*])\*(?=\S)([^*\n]+?)(?<=\S)\*(?![\w*])|(?<![\w_])_(?=\S)([^_\n]+?)(?<=\S)_(?![\w_])/g;

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(INLINE)) {
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    const k = `${key}-${n++}`;
    const [, bold1, bold2, code, em1, em2] = m;
    if (bold1 !== undefined || bold2 !== undefined) out.push(<strong key={k}>{inline((bold1 ?? bold2) as string, k)}</strong>);
    else if (code !== undefined) out.push(<code key={k}>{code}</code>);
    else out.push(<em key={k}>{inline((em1 ?? em2) as string, k)}</em>);
    last = at + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Lines joined with <br/>, each with inline formatting. */
function lines(list: string[], key: string): ReactNode[] {
  return list.flatMap((line, i) => [...(i ? [<br key={`${key}-br${i}`} />] : []), <Fragment key={`${key}-l${i}`}>{inline(line, `${key}-${i}`)}</Fragment>]);
}

type Block = { kind: 'p'; lines: string[] } | { kind: 'ul' | 'ol'; items: string[] };

const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
const HEADING = /^\s*#{1,6}\s+(.*)$/;

export function RichText({ text }: { text: string }) {
  const blocks: Block[] = [];
  for (const raw of normaliseTags(text).split('\n')) {
    const line = raw.trimEnd();
    const last = blocks[blocks.length - 1];
    const bullet = BULLET.exec(line);
    const numbered = !bullet && NUMBERED.exec(line);
    const heading = HEADING.exec(line);
    if (!line.trim()) {
      blocks.push({ kind: 'p', lines: [] });
    } else if (bullet || numbered) {
      const kind = bullet ? 'ul' : 'ol';
      const item = ((bullet || numbered) as RegExpExecArray)[1] as string;
      if (last?.kind === kind) last.items.push(item);
      else blocks.push({ kind, items: [item] });
    } else if (heading) {
      // Headings in a chat bubble read better as a bold line.
      blocks.push({ kind: 'p', lines: [`**${heading[1]}**`] }, { kind: 'p', lines: [] });
    } else if (last?.kind === 'p' && last.lines.length) {
      last.lines.push(line);
    } else {
      blocks.push({ kind: 'p', lines: [line] });
    }
  }
  return (
    <>
      {blocks.map((b, i) => {
        if (b.kind === 'p') return b.lines.length ? <p key={i}>{lines(b.lines, `b${i}`)}</p> : null;
        const List = b.kind;
        return <List key={i}>{b.items.map((item, j) => <li key={j}>{inline(item, `b${i}-${j}`)}</li>)}</List>;
      })}
    </>
  );
}
