import { legalLatex } from './legal-template';
import { escapeLatex, inlineLatex, markdownToLatex } from './markdown-latex';

describe('markdownToLatex', () => {
  it('escapes every LaTeX special so the text cannot inject commands', () => {
    expect(escapeLatex('\\input{/etc/passwd} 50% $ & # _ ^ ~')).toBe(
      '\\textbackslash{}input\\{/etc/passwd\\} 50\\% \\$ \\& \\# \\_ \\textasciicircum{} \\textasciitilde{}',
    );
    expect(escapeLatex('"Clientes" y "Reclamos"')).toBe(
      '\u201cClientes\u201d y \u201cReclamos\u201d',
    );
  });

  it('turns bold, italics and only web or mail links into LaTeX', () => {
    expect(
      inlineLatex('**No** and *maybe* [web](https://desertica.pe/a#b)'),
    ).toBe(
      '\\textbf{No} and \\emph{maybe} \\href{https://desertica.pe/a\\#b}{web}',
    );
    expect(inlineLatex('[x](javascript:alert(1))')).toContain('\\href{}{x}');
  });

  it('sets code in monospace as is and leaves underscores inside words alone', () => {
    expect(inlineLatex('`_cf_bm` and `desertica-consent`')).toBe(
      '\\texttt{\\_cf\\_bm} and \\texttt{desertica-consent}',
    );
    expect(inlineLatex('snake_case_name and _italic_')).toBe(
      'snake\\_case\\_name and \\emph{italic}',
    );
  });

  it('numbers ## as sections without the number the text carries, and converts lists and tables', () => {
    const tex = markdownToLatex(
      'Intro.\n\n## 3. Prices\n- One\n- Two\n\n1. First\n2. Second\n\n| When | What |\n|---|---|\n| **Now** | A & B |\n',
    );
    expect(tex).toContain('\\section{Prices}');
    expect(tex).toContain(
      '\\begin{itemize}\n  \\item One\n  \\item Two\n\\end{itemize}',
    );
    expect(tex).toContain('\\begin{enumerate}\n  \\item First');
    expect(tex).toContain(
      '\\toprule\n\\textbf{When} & \\textbf{What} \\\\\n\\midrule\n\\textbf{Now} & A \\& B \\\\\n\\bottomrule',
    );
  });
});

describe('legalLatex', () => {
  const base = {
    title: 'Términos & condiciones',
    publishedAt: new Date('2026-11-27T15:00:00Z'),
    text: '## Uno\nTexto.',
    logo: 'logo.pdf',
  };

  it('shows the date in force, the company and never the version number', () => {
    const tex = legalLatex({
      ...base,
      locale: 'es',
      company: { legalName: 'DESERTICA S.A.C.', ruc: '20616737504' },
    });
    expect(tex).toContain('Vigente desde el 27 de noviembre de 2026');
    expect(tex).toContain(
      'DESERTICA S.A.C. \\textperiodcentered{} RUC 20616737504',
    );
    expect(tex).toContain('Términos \\& condiciones');
    expect(tex).toContain('\\usepackage[spanish]{babel}');
    expect(tex).toContain('XCharter');
    expect(tex).not.toMatch(/versi[oó]n/i);
  });

  it('writes English labels and leaves the RUC out without a company', () => {
    const tex = legalLatex({ ...base, locale: 'en', company: null });
    expect(tex).toContain('In force since November 27, 2026');
    expect(tex).toContain('\\fancyfoot[L]{\\footnotesize Desértica}');
    expect(tex).not.toContain('RUC');
  });
});
