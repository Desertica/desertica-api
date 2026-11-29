/**
 * Markdown -> LaTeX for the legal documents (the subset the backoffice texts use: headings, paragraphs,
 * bullet and numbered lists, GFM tables, bold, italics, links, quotes and rules). Every character of the
 * text is escaped, so a document can never inject LaTeX commands.
 */

const ESCAPES: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  $: '\\$',
  '&': '\\&',
  '#': '\\#',
  '%': '\\%',
  _: '\\_',
  '^': '\\textasciicircum{}',
  '~': '\\textasciitilde{}',
  '<': '\\textless{}',
  '>': '\\textgreater{}',
  '|': '\\textbar{}',
  '"': '\\textquotedbl{}',
};

/** Escapes LaTeX specials; straight double quotes in pairs become typographic ones. */
export function escapeLatex(text: string): string {
  return text
    .replace(/"([^"\n]*)"/g, '\u201c$1\u201d')
    .replace(/[\\{}$&#%_^~<>|"]/g, (c) => ESCAPES[c]);
}

/**
 * Inline Markdown: `` `code` ``, `**bold**`, `*italic*`/`_italic_` (not inside words, like GFM: `_ga_x` stays as is),
 * `[text](url)`; everything else is escaped text.
 */
export function inlineLatex(text: string): string {
  const out: string[] = [];
  const pattern =
    /`([^`]+)`|\*\*(.+?)\*\*|(?<!\w)__(.+?)__(?!\w)|\*(.+?)\*|(?<!\w)_(.+?)_(?!\w)|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  for (const m of text.matchAll(pattern)) {
    out.push(escapeLatex(text.slice(last, m.index)));
    if (m[1] !== undefined) out.push(`\\texttt{${escapeLatex(m[1])}}`);
    else if (m[2] ?? m[3]) out.push(`\\textbf{${inlineLatex(m[2] ?? m[3])}}`);
    else if (m[4] ?? m[5]) out.push(`\\emph{${inlineLatex(m[4] ?? m[5])}}`);
    else out.push(`\\href{${escapeUrl(m[7])}}{${inlineLatex(m[6])}}`);
    last = m.index + m[0].length;
  }
  out.push(escapeLatex(text.slice(last)));
  return out.join('');
}

/** Only web and mail links; `\href` needs `#`, `%`, `\`, braces and `~` escaped. */
function escapeUrl(url: string): string {
  if (!/^(https?:|mailto:)/i.test(url)) return '';
  return url.replace(/[\\{}#%~]/g, (c) => `\\${c === '~' ? 'string~' : c}`);
}

const cells = (row: string) =>
  row
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim());

function table(rows: string[]): string {
  const [head, , ...body] = rows.map(cells);
  const spec = head.map(() => '>{\\raggedright\\arraybackslash}X').join('');
  const line = (r: string[]) =>
    head.map((_, i) => inlineLatex(r[i] ?? '')).join(' & ') + ' \\\\';
  return [
    `\\begin{tabularx}{\\linewidth}{@{}${spec}@{}}`,
    '\\toprule',
    line(head.map((h) => `**${h}**`)),
    '\\midrule',
    ...body.map(line),
    '\\bottomrule',
    '\\end{tabularx}',
  ].join('\n');
}

const BULLET = /^\s*[-*+]\s+/;
const NUMBERED = /^\s*\d+[.)]\s+/;

/**
 * Converts the document body. `##` become numbered `\section`s (a number the text already carries, "3. Prices",
 * is dropped so LaTeX numbers it and the index stays in step); `#` is skipped (the title comes from the record).
 */
export function markdownToLatex(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;
  const take = (test: (l: string) => boolean) => {
    const block: string[] = [];
    while (i < lines.length && test(lines[i])) block.push(lines[i++]);
    return block;
  };

  while (i < lines.length) {
    const line = lines[i];
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (!line.trim()) {
      i++;
    } else if (heading) {
      i++;
      const level = heading[1].length;
      const title = inlineLatex(heading[2].replace(/^\d+(\.\d+)*[.)]?\s+/, ''));
      if (level === 2) out.push(`\\section{${title}}`);
      else if (level === 3) out.push(`\\subsection{${title}}`);
      else if (level > 3) out.push(`\\paragraph{${title}}`);
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      i++;
      out.push('\\medskip\\noindent\\rule{\\linewidth}{0.4pt}\\medskip');
    } else if (
      line.trim().startsWith('|') &&
      /^\s*\|?[\s:-]+\|/.test(lines[i + 1] ?? '')
    ) {
      out.push(table(take((l) => l.trim().startsWith('|'))));
    } else if (BULLET.test(line) || NUMBERED.test(line)) {
      const env = BULLET.test(line) ? 'itemize' : 'enumerate';
      const marker = env === 'itemize' ? BULLET : NUMBERED;
      const items: string[] = [];
      for (const l of take(
        (l) =>
          marker.test(l) ||
          (/^\s+\S/.test(l) && !BULLET.test(l) && !NUMBERED.test(l)),
      )) {
        if (marker.test(l)) items.push(l.replace(marker, ''));
        else items[items.length - 1] += ` ${l.trim()}`;
      }
      out.push(
        [
          `\\begin{${env}}`,
          ...items.map((t) => `  \\item ${inlineLatex(t)}`),
          `\\end{${env}}`,
        ].join('\n'),
      );
    } else if (line.startsWith('>')) {
      const quote = take((l) => l.startsWith('>')).map((l) =>
        l.replace(/^>\s?/, ''),
      );
      out.push(`\\begin{quote}\n${inlineLatex(quote.join(' '))}\n\\end{quote}`);
    } else {
      const para = take(
        (l) =>
          !!l.trim() &&
          !/^#{1,6}\s/.test(l) &&
          !BULLET.test(l) &&
          !NUMBERED.test(l) &&
          !l.trim().startsWith('|') &&
          !l.startsWith('>'),
      );
      out.push(para.map(inlineLatex).join(' \\\\\n'));
    }
  }
  return out.join('\n\n') + '\n';
}
