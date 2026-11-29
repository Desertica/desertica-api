/**
 * Docker build step: compiles one document per language with the real template, so Tectonic downloads
 * and caches every LaTeX package the template uses. At run time it compiles with `--only-cached` (no network).
 * Run: `node dist/modules/compliance/legal-pdf/warm-tectonic.js`.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LEGAL_ASSETS_DIR } from './legal-pdf.service';
import { legalLatex } from './legal-template';

const SAMPLE = `Intro with **bold**, *italics*, \`code_name\`, a [link](https://desertica.pe) and "quotes".

## 1. Section
- One
- Two

1. First
2. Second

### Detail
> A quote.

---

| When | What |
|---|---|
| **Now** | Something & more |
`;

const dir = mkdtempSync(join(tmpdir(), 'legal-warm-'));
try {
  copyFileSync(
    join(LEGAL_ASSETS_DIR, 'logo-horizontal-oscuro.pdf'),
    join(dir, 'logo-horizontal-oscuro.pdf'),
  );
  for (const locale of ['es', 'en']) {
    const file = `${locale}.tex`;
    writeFileSync(
      join(dir, file),
      legalLatex({
        title: 'Términos',
        locale,
        publishedAt: new Date(),
        text: SAMPLE,
        company: { legalName: 'DESERTICA S.A.C.', ruc: '20000000000' },
        logo: 'logo-horizontal-oscuro.pdf',
      }),
    );
    execFileSync('tectonic', ['-X', 'compile', '--untrusted', file], {
      cwd: dir,
      stdio: 'inherit',
    });
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
