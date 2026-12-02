/**
 * Datos de ejemplo para el entorno local completo (`dev.sh` en la carpeta de arriba de los repos).
 * Idempotente: se puede correr en cada arranque sin duplicar nada.
 *
 * - Tours: los publicados en el CMS local (CMS_URL), con precios USD/PEN, compartido y privado.
 * - Salidas de los próximos 60 días en es y en.
 * - Política "Sin reembolsos", empresa DESERTICA S.A.C. con series de prueba (SUNAT BETA).
 * - Documentos legales vigentes desde LEGAL_DIR/{es,en}/*.md (nueva versión solo si cambió el texto).
 *
 * Uso: npx tsx prisma/seed-local.ts   (nunca contra producción: se niega si NODE_ENV=production)
 */
import 'dotenv/config';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  PrismaClient,
  type LegalDocumentKind,
} from '../src/generated/prisma/client';
import { ensureSystemRoles } from '../src/modules/roles/system-roles';
import {
  hashLegalText,
  LEGAL_SLUGS,
} from '../src/modules/compliance/legal.service';

if (process.env.NODE_ENV === 'production') {
  throw new Error('seed-local is for local development only');
}
const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

const RUC = '20616737504';
const PEN_PER_USD = 3.75;
const LEGAL_FILES: Record<
  string,
  Partial<Record<LegalDocumentKind, [string, string]>>
> = {
  es: {
    TERMS: ['terminos-y-condiciones.md', 'Términos y condiciones'],
    PRIVACY: ['politica-de-privacidad.md', 'Política de privacidad'],
    CANCELLATION: ['politica-de-cancelacion.md', 'Política de cancelación'],
    COOKIES: ['politica-de-cookies.md', 'Política de cookies'],
  },
  en: {
    TERMS: ['terms-and-conditions.md', 'Terms and conditions'],
    PRIVACY: ['privacy-policy.md', 'Privacy policy'],
    CANCELLATION: ['cancellation-policy.md', 'Cancellation policy'],
    COOKIES: ['cookie-policy.md', 'Cookie policy'],
  },
};
const WAIVER_FILES: Record<string, [string, string]> = {
  es: ['descargo-base.md', 'Descargo de responsabilidad'],
  en: ['waiver-template.md', 'Liability waiver'],
};

interface CmsTour {
  slug: string;
  title: string;
}

async function cmsTours(): Promise<CmsTour[]> {
  const base = process.env.CMS_URL ?? 'http://localhost:1337';
  const res = await fetch(
    `${base}/api/tours?locale=en&pagination[pageSize]=100&fields[0]=slug&fields[1]=title`,
  );
  if (!res.ok) throw new Error(`CMS ${base} answered ${res.status}`);
  const body = (await res.json()) as { data: CmsTour[] };
  return body.data.filter((t) => t.slug);
}

/** Precio "desde" (adulto, compartido) de cada tour en otro API, p. ej. staging. Sin PRICES_FROM_API no hace nada. */
async function remotePrices(): Promise<
  Map<string, Partial<Record<'USD' | 'PEN', number>>>
> {
  const base = process.env.PRICES_FROM_API;
  const out = new Map<string, Partial<Record<'USD' | 'PEN', number>>>();
  if (!base) return out;
  for (const currency of ['USD', 'PEN'] as const) {
    try {
      const res = await fetch(
        `${base}/api/public/tour-prices?currency=${currency}`,
      );
      if (!res.ok) throw new Error(`answered ${res.status}`);
      const body = (await res.json()) as {
        data: { slug: string; fromCents: number; unit: string }[];
      };
      for (const p of body.data) {
        if (p.unit !== 'PER_PERSON') continue;
        out.set(p.slug, { ...out.get(p.slug), [currency]: p.fromCents });
      }
    } catch (e) {
      console.warn(
        `seed-local: sin precios de ${base} (${currency}): ${(e as Error).message}`,
      );
    }
  }
  return out;
}

type SeedTour = { slug: string; priceFrom?: number; durationHours?: number };

/** Precio "desde" (USD) y duración de cada tour según la semilla del CMS, si está a mano. */
function seedCatalog(): Map<string, SeedTour> {
  const file = process.env.CMS_SEED_FILE;
  if (!file || !existsSync(file)) return new Map();
  const seed = JSON.parse(readFileSync(file, 'utf8')) as { tours: SeedTour[] };
  return new Map(seed.tours.map((t) => [t.slug, t]));
}

/** Quita la nota interna del borrador (líneas que empiezan por "> ") y el espacio sobrante. */
function legalText(path: string): string {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => !l.startsWith('> '))
    .join('\n')
    .trim();
}

/** Publica una versión nueva solo si el texto cambió respecto a la última. */
async function publishLegal(
  kind: LegalDocumentKind,
  locale: string,
  title: string,
  text: string,
  tour?: { id: string; slug: string },
) {
  const scopeKey = tour?.id ?? '';
  const last = await prisma.legalDocument.findFirst({
    where: { kind, locale, scopeKey },
    orderBy: { version: 'desc' },
  });
  const contentHash = hashLegalText(title, text);
  if (last?.contentHash === contentHash) return;
  await prisma.legalDocument.create({
    data: {
      kind,
      locale,
      version: (last?.version ?? 0) + 1,
      tourRefId: tour?.id ?? null,
      scopeKey,
      cmsSlug: tour?.slug ?? LEGAL_SLUGS[kind] ?? kind.toLowerCase(),
      title,
      textSnapshot: text,
      contentHash,
      publishedAt: new Date(),
    },
  });
}

/** Instante UTC de una hora de Lima (UTC-5, sin horario de verano) a `days` días de hoy. */
function limaAt(days: number, hour: number): Date {
  const now = new Date();
  return new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + days,
      hour + 5,
    ),
  );
}

async function main() {
  await ensureSystemRoles(prisma);
  const adminRole = await prisma.role.findUniqueOrThrow({
    where: { key: 'admin' },
  });
  const adminEmail = process.env.SEED_ADMIN_EMAIL ?? 'admin@desertica.pe';
  await prisma.user.upsert({
    where: { email: adminEmail },
    update: { active: true, roleId: adminRole.id },
    create: { email: adminEmail, name: 'Admin local', roleId: adminRole.id },
  });

  const policy =
    (await prisma.cancellationPolicy.findFirst({
      where: { key: 'standard', active: true },
      orderBy: { version: 'desc' },
    })) ??
    (await prisma.cancellationPolicy.create({
      data: {
        key: 'standard',
        name: 'Sin reembolsos',
        tiers: [{ hoursBefore: 0, refundPercent: 0 }],
        depositRefundable: false,
      },
    }));

  const company = await prisma.company.upsert({
    where: { ruc: RUC },
    update: {},
    create: {
      ruc: RUC,
      legalName: 'DESERTICA S.A.C.',
      tradeName: 'Desértica',
      fiscalAddress: 'Urb. La Palma Grande Mz. E Lt. 26, Ica, Perú',
      ubigeo: '110101',
      environment: 'BETA',
    },
  });
  for (const [docType, prefix] of [
    ['BOLETA', 'B001'],
    ['FACTURA', 'F001'],
    ['NOTA_CREDITO', 'BC01'],
    ['NOTA_CREDITO', 'FC01'],
  ] as const) {
    await prisma.series.upsert({
      where: { companyId_prefix: { companyId: company.id, prefix } },
      update: {},
      create: { companyId: company.id, docType, prefix },
    });
  }

  const legalDir = process.env.LEGAL_DIR;
  if (legalDir) {
    for (const [locale, files] of Object.entries(LEGAL_FILES)) {
      for (const [kind, [file, title]] of Object.entries(files)) {
        await publishLegal(
          kind as LegalDocumentKind,
          locale,
          title,
          legalText(join(legalDir, locale, file)),
        );
      }
    }
  }

  const catalog = seedCatalog();
  const tours = await cmsTours();
  const remote = await remotePrices();
  for (const t of tours) {
    const durationHours = catalog.get(t.slug)?.durationHours ?? 3;
    const ref = await prisma.tourRef.upsert({
      where: { slug: t.slug },
      // active again on every run: the API's e2e tests may leave real tours switched off in this database
      update: { title: t.title, active: true, cmsSyncedAt: new Date() },
      create: {
        slug: t.slug,
        title: t.title,
        durationHours,
        format: 'BOTH',
        languages: ['es', 'en'],
        meetingPoint: { es: 'Plaza de Armas de Ica', en: 'Ica main square' },
        defaultCapacity: 12,
        cancellationPolicyId: policy.id,
        active: true,
        cmsSyncedAt: new Date(),
      },
    });

    if (
      (await prisma.priceRule.count({ where: { tourRefId: ref.id } })) === 0
    ) {
      const usd = Math.round((catalog.get(t.slug)?.priceFrom ?? 50) * 100);
      const pen = Math.round((usd * PEN_PER_USD) / 100) * 100;
      await prisma.priceRule.createMany({
        data: (
          [
            ['USD', usd],
            ['PEN', pen],
          ] as const
        ).flatMap(([currency, cents]) => [
          {
            tourRefId: ref.id,
            currency,
            adultCents: cents,
            childCents: Math.round(cents * 0.8),
          },
          {
            tourRefId: ref.id,
            currency,
            format: 'PRIVATE' as const,
            unit: 'PER_GROUP' as const,
            adultCents: cents,
            groupCents: cents * 4,
            minPeople: 1,
            maxPeople: 6,
          },
        ]),
      });
    }

    // Donde staging tiene precio, el compartido por persona queda igual que allí.
    for (const [currency, cents] of Object.entries(remote.get(t.slug) ?? {})) {
      await prisma.priceRule.updateMany({
        where: {
          tourRefId: ref.id,
          currency: currency as 'USD' | 'PEN',
          format: 'SHARED',
          unit: 'PER_PERSON',
        },
        data: { adultCents: cents, childCents: Math.round(cents * 0.8) },
      });
    }

    // Compartido: cada 2 días, 09:00 en español y 15:00 en inglés. Privado: cada 5 días, 10:00 es y en.
    for (let day = 1; day <= 60; day++) {
      const slots: [number, 'SHARED' | 'PRIVATE', string, number][] = [];
      if (day % 2 === 1)
        slots.push([9, 'SHARED', 'es', 12], [15, 'SHARED', 'en', 12]);
      if (day % 5 === 0)
        slots.push([10, 'PRIVATE', 'es', 6], [10, 'PRIVATE', 'en', 6]);
      for (const [hour, format, language, capacity] of slots) {
        const startsAt = limaAt(day, hour);
        await prisma.departure.upsert({
          where: {
            tourRefId_startsAt_format_language: {
              tourRefId: ref.id,
              startsAt,
              format,
              language,
            },
          },
          update: {},
          create: { tourRefId: ref.id, startsAt, format, language, capacity },
        });
      }
    }

    if (legalDir) {
      for (const [locale, [file, title]] of Object.entries(WAIVER_FILES)) {
        const text = legalText(join(legalDir, locale, file))
          .replaceAll(/\[(NOMBRE DEL TOUR|TOUR NAME)\]/g, t.title)
          .replaceAll(
            /\[(RAZÓN SOCIAL DEL OPERADOR|OPERATOR'S COMPANY NAME)\]/g,
            'DESERTICA S.A.C.',
          )
          .replaceAll(/\[(RUC DEL OPERADOR|OPERATOR'S RUC)\]/g, RUC);
        await publishLegal(
          'WAIVER',
          locale,
          `${title} · ${t.title}`,
          text,
          ref,
        );
      }
    }
  }
  console.log(
    `seed-local: ${tours.length} tours del CMS, empresa ${RUC}, documentos legales al día`,
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
