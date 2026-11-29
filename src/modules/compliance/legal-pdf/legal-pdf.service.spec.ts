import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LegalPdfService } from './legal-pdf.service';

jest.mock('node:child_process', () => ({ execFile: jest.fn() }));

const runMock = execFile as unknown as jest.Mock;

const DOC = {
  id: 'd1',
  kind: 'PRIVACY',
  locale: 'es',
  version: 2,
  title: 'Política de privacidad',
  textSnapshot: '## Uno\nTexto.',
  contentHash: 'abcdef0123456789abcdef',
  publishedAt: new Date('2026-11-27T15:00:00Z'),
};

function setup(doc: typeof DOC | null = DOC) {
  const prisma = {
    legalDocument: { findFirst: jest.fn().mockResolvedValue(doc) },
    company: {
      findFirst: jest.fn().mockResolvedValue({
        legalName: 'DESERTICA S.A.C.',
        ruc: '20616737504',
      }),
    },
  };
  const config = { get: jest.fn().mockReturnValue('tectonic') };
  const service = new LegalPdfService(prisma as never, config as never);
  return { service, prisma };
}

describe('LegalPdfService', () => {
  beforeEach(() => runMock.mockReset());

  it('compiles the document once with Tectonic offline and serves it from memory afterwards', async () => {
    runMock.mockImplementation(
      (_cmd, _args, opts: { cwd: string }, cb: (e: Error | null) => void) => {
        void writeFile(join(opts.cwd, 'doc.pdf'), '%PDF-1.5 test').then(() =>
          cb(null),
        );
      },
    );
    const { service } = setup();

    const first = await service.pdf('PRIVACY', 'es');
    const second = await service.pdf('PRIVACY', 'es');

    expect(first.data.toString()).toBe('%PDF-1.5 test');
    expect(first.filename).toBe('desertica-privacy-es.pdf');
    expect(first.etag).toBe('"abcdef0123456789-20616737504"');
    expect(second.data).toBe(first.data);
    expect(runMock).toHaveBeenCalledTimes(1);
    const [cmd, args] = runMock.mock.calls[0] as [string, string[]];
    expect(cmd).toBe('tectonic');
    expect(args).toEqual([
      '-X',
      'compile',
      '--untrusted',
      '--only-cached',
      'doc.tex',
    ]);
  });

  it('answers 404 when nothing is published', async () => {
    await expect(
      setup(null).service.pdf('COOKIES', 'en'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(runMock).not.toHaveBeenCalled();
  });

  it('answers 503 when the engine fails and tries again on the next request', async () => {
    runMock.mockImplementation((_c, _a, _o, cb: (e: Error | null) => void) =>
      cb(new Error('boom')),
    );
    const { service } = setup();

    await expect(service.pdf('PRIVACY', 'es')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    await expect(service.pdf('PRIVACY', 'es')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(runMock).toHaveBeenCalledTimes(2);
  });
});
