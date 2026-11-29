import { escapeLatex, markdownToLatex } from './markdown-latex';

export type LegalPdfInput = {
  title: string;
  locale: string;
  publishedAt: Date;
  text: string;
  /** Razón social and RUC from `Company`; without one the brand stands in and no RUC is printed. */
  company: { legalName: string; ruc: string } | null;
  /** File name of the logo next to the `.tex` (PDF or PNG). */
  logo: string;
};

const WORDS = {
  es: {
    since: 'Vigente desde el',
    page: 'Página',
    of: 'de',
    contents: 'Índice',
    babel: 'spanish',
  },
  en: {
    since: 'In force since',
    page: 'Page',
    of: 'of',
    contents: 'Contents',
    babel: 'english',
  },
} as const;

/** Business date in Lima, written out ("27 de noviembre de 2026"). */
export function effectiveDate(date: Date, locale: string): string {
  return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'es-PE', {
    dateStyle: 'long',
    timeZone: 'America/Lima',
  }).format(date);
}

/**
 * Desértica's LaTeX article for a legal document: Charter (XCharter, the owner's choice), portrait A4, the official dark logo in the header,
 * razón social, RUC and "page N of M" in the footer, title block with the date in force and an index.
 * Compiles with XeLaTeX or Tectonic (fontspec).
 */
export function legalLatex(input: LegalPdfInput): string {
  const w = input.locale === 'en' ? WORDS.en : WORDS.es;
  const holder = input.company
    ? `${escapeLatex(input.company.legalName)} \\textperiodcentered{} RUC ${escapeLatex(input.company.ruc)}`
    : 'Desértica';
  const title = escapeLatex(input.title);
  const since = `${w.since} ${effectiveDate(input.publishedAt, input.locale)}`;

  return `\\documentclass[11pt,a4paper]{article}
\\usepackage{fontspec}
\\setmainfont{XCharter}[Extension=.otf,UprightFont=*-Roman,ItalicFont=*-Italic,BoldFont=*-Bold,BoldItalicFont=*-BoldItalic]
\\usepackage[${w.babel}]{babel}
\\usepackage[a4paper,top=3.2cm,bottom=2.8cm,left=2.6cm,right=2.6cm,headheight=1.2cm,headsep=0.8cm]{geometry}
\\usepackage{graphicx,booktabs,tabularx,array,enumitem,fancyhdr,lastpage,microtype,xcolor}
\\usepackage[hidelinks,pdfusetitle]{hyperref}
\\hypersetup{pdftitle={${title}},pdfauthor={${input.company ? escapeLatex(input.company.legalName) : 'Desértica'}},pdflang={${input.locale}}}
\\setlength{\\parindent}{0pt}
\\setlength{\\parskip}{0.6\\baselineskip}
\\setlist{itemsep=0.2\\baselineskip,topsep=0.2\\baselineskip}
\\renewcommand{\\arraystretch}{1.3}
\\pagestyle{fancy}
\\fancyhf{}
\\fancyhead[L]{\\includegraphics[height=0.75cm]{${input.logo}}}
\\fancyhead[R]{\\small\\itshape ${title}}
\\fancyfoot[L]{\\footnotesize ${holder}}
\\fancyfoot[R]{\\footnotesize ${w.page} \\thepage{} ${w.of} \\pageref*{LastPage}}
\\renewcommand{\\headrulewidth}{0.4pt}
\\renewcommand{\\contentsname}{${w.contents}}
\\fancypagestyle{plain}{}
\\makeatletter
\\renewcommand*\\l@section{\\@dottedtocline{1}{0em}{2em}}
\\makeatother
\\begin{document}
\\begin{center}
{\\LARGE ${title}\\par}
\\vspace{0.6\\baselineskip}
{\\itshape ${since}\\par}
\\end{center}
\\vspace{\\baselineskip}
{\\setlength{\\parskip}{0.15\\baselineskip}\\tableofcontents}
\\vspace{\\baselineskip}
${markdownToLatex(input.text)}
\\end{document}
`;
}
