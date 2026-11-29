import {
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { EnvVars } from '../../../config/env.validation';
import { LegalDocumentKind } from '../../../generated/prisma/enums';
import { PrismaService } from '../../../prisma/prisma.service';
import { legalLatex } from './legal-template';

const run = promisify(execFile);
const LOGO = 'logo-horizontal-oscuro.pdf';
export const LEGAL_ASSETS_DIR = join(process.cwd(), 'assets', 'legal');

export type LegalPdf = { data: Buffer; etag: string; filename: string };

/**
 * The version in force of a legal document as a PDF typeset with LaTeX (Desértica's template). A published
 * text never changes, so each PDF is built once per version and company data and kept in memory.
 */
@Injectable()
export class LegalPdfService {
  private readonly logger = new Logger(LegalPdfService.name);
  private readonly cache = new Map<string, Promise<Buffer>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<EnvVars, true>,
  ) {}

  async pdf(kind: LegalDocumentKind, locale: string): Promise<LegalPdf> {
    const doc =
      kind === 'WAIVER'
        ? null
        : await this.prisma.legalDocument.findFirst({
            where: { kind, locale, tourRefId: null },
            orderBy: { version: 'desc' },
          });
    if (!doc) throw new NotFoundException('Legal document not found');

    const company = await this.prisma.company.findFirst({
      where: { active: true },
      orderBy: { createdAt: 'asc' },
      select: { legalName: true, ruc: true },
    });
    const etag = `"${doc.contentHash.slice(0, 16)}-${company?.ruc ?? 'x'}"`;
    const key = `${doc.id}:${company?.legalName}:${company?.ruc}`;

    let pending = this.cache.get(key);
    if (!pending) {
      pending = this.compile(
        legalLatex({
          title: doc.title,
          locale: doc.locale,
          publishedAt: doc.publishedAt,
          text: doc.textSnapshot,
          company,
          logo: LOGO,
        }),
      );
      this.cache.set(key, pending);
      // A failed build is not kept: the next request tries again.
      pending.catch(() => this.cache.delete(key));
    }

    try {
      const data = await pending;
      return {
        data,
        etag,
        filename: `desertica-${kind.toLowerCase()}-${doc.locale}.pdf`,
      };
    } catch (error) {
      this.logger.error(
        `No se pudo componer el PDF de ${kind} (${locale}): ${(error as Error).message}`,
      );
      throw new ServiceUnavailableException('Legal document PDF unavailable');
    }
  }

  /** Runs the engine in a throwaway folder; `--untrusted` / `-no-shell-escape` keep `\write18` off. */
  private async compile(tex: string): Promise<Buffer> {
    const dir = await mkdtemp(join(tmpdir(), 'legal-pdf-'));
    try {
      await writeFile(join(dir, 'doc.tex'), tex);
      await copyFile(join(LEGAL_ASSETS_DIR, LOGO), join(dir, LOGO));
      const engine = this.config.get('LEGAL_PDF_ENGINE', { infer: true });
      const opts = { cwd: dir, timeout: 60_000, maxBuffer: 8 * 1024 * 1024 };
      if (engine === 'xelatex') {
        // Three passes: the index, then "page N of M" once the page count is known.
        for (let pass = 0; pass < 3; pass++) {
          await run(
            'xelatex',
            [
              '-interaction=nonstopmode',
              '-halt-on-error',
              '-no-shell-escape',
              'doc.tex',
            ],
            opts,
          );
        }
      } else {
        // The image carries the packages the template needs (warmed at build time): no network at run time.
        await run(
          'tectonic',
          ['-X', 'compile', '--untrusted', '--only-cached', 'doc.tex'],
          opts,
        );
      }
      return await readFile(join(dir, 'doc.pdf'));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
