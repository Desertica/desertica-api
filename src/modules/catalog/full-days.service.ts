import {
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { computeDeposit } from '../../common/money';
import { limaDate } from '../../common/time/lima';
import { Prisma } from '../../generated/prisma/client';
import type { Currency } from '../../generated/prisma/enums';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { AvailabilityService } from './availability.service';
import {
  FullDayPlanInputDto,
  FullDayQuoteRequestDto,
  FullDaySuggestionsQuery,
} from './dto/full-day.dto';
import {
  between,
  clockMinutes,
  fullDayDiscount,
  fullDayViolation,
  limaMinutes,
  splitDiscount,
} from './full-day-rules';

const WITH_BLOCKS = {
  blocks: {
    orderBy: { position: 'asc' },
    include: {
      tours: {
        include: {
          tourRef: {
            select: {
              id: true,
              slug: true,
              title: true,
              durationHours: true,
              format: true,
              active: true,
            },
          },
        },
      },
    },
  },
} satisfies Prisma.FullDayPlanInclude;

type PlanRow = Prisma.FullDayPlanGetPayload<{ include: typeof WITH_BLOCKS }>;

const transferCentsOf = (
  b: { transferUsdCents: number | null; transferPenCents: number | null },
  currency: Currency,
) => (currency === 'USD' ? b.transferUsdCents : b.transferPenCents) ?? 0;

const toDto = (p: PlanRow) => ({
  id: p.id,
  slug: p.slug,
  name: p.name,
  active: p.active,
  discountPercent: p.discountPercent,
  minTours: p.minTours,
  blocks: p.blocks.map((b) => ({
    id: b.id,
    position: b.position,
    name: b.name as { es: string; en: string },
    destination: b.destination,
    startTime: b.startTime,
    endTime: b.endTime,
    optional: b.optional,
    transfer: b.transfer,
    transferMinutes: b.transferMinutes,
    transferUsdCents: b.transferUsdCents,
    transferPenCents: b.transferPenCents,
    tourRefIds: b.tours.map((t) => t.tourRefId),
    tours: b.tours.map((t) => ({
      tourRefId: t.tourRefId,
      slug: t.tourRef.slug,
      title: t.tourRef.title,
    })),
  })),
});

@Injectable()
export class FullDaysService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly availability: AvailabilityService,
    private readonly settings: SettingsService,
  ) {}

  // ------------------------------------------------------------ backoffice

  async list() {
    const rows = await this.prisma.fullDayPlan.findMany({
      include: WITH_BLOCKS,
      orderBy: { name: 'asc' },
    });
    return { data: rows.map(toDto) };
  }

  async get(id: string) {
    const row = await this.prisma.fullDayPlan.findUnique({
      where: { id },
      include: WITH_BLOCKS,
    });
    if (!row) throw new NotFoundException('Full-day plan not found');
    return toDto(row);
  }

  async create(dto: FullDayPlanInputDto, actorId: string, ip?: string) {
    await this.validate(dto);
    const id = await this.prisma.$transaction(async (tx) => {
      const created = await tx.fullDayPlan.create({
        data: {
          ...this.planData(dto),
          blocks: { create: this.blocksData(dto) },
        },
      });
      await this.audit.record(
        {
          actorUserId: actorId,
          action: 'fullDayPlan.create',
          entity: 'FullDayPlan',
          entityId: created.id,
          after: dto,
          ip,
        },
        tx,
      );
      return created.id;
    });
    return this.get(id);
  }

  async replace(
    id: string,
    dto: FullDayPlanInputDto,
    actorId: string,
    ip?: string,
  ) {
    const before = await this.get(id);
    await this.validate(dto);
    await this.prisma.$transaction(async (tx) => {
      await tx.fullDayBlock.deleteMany({ where: { planId: id } });
      await tx.fullDayPlan.update({
        where: { id },
        data: {
          ...this.planData(dto),
          blocks: { create: this.blocksData(dto) },
        },
      });
      await this.audit.record(
        {
          actorUserId: actorId,
          action: 'fullDayPlan.replace',
          entity: 'FullDayPlan',
          entityId: id,
          before: before,
          after: dto,
          ip,
        },
        tx,
      );
    });
    return this.get(id);
  }

  private planData(dto: FullDayPlanInputDto) {
    return {
      slug: dto.slug,
      name: dto.name,
      active: dto.active ?? true,
      discountPercent: dto.discountPercent ?? 10,
      minTours: dto.minTours ?? 2,
    };
  }

  private blocksData(dto: FullDayPlanInputDto) {
    return dto.blocks.map((b, position) => ({
      position,
      name: { es: b.name.es, en: b.name.en },
      destination: b.destination,
      startTime: b.startTime,
      endTime: b.endTime,
      optional: b.optional ?? true,
      transfer: b.transfer ?? 'NONE',
      transferMinutes: b.transferMinutes ?? null,
      transferUsdCents:
        b.transfer === 'EXTRA' ? (b.transferUsdCents ?? null) : null,
      transferPenCents:
        b.transfer === 'EXTRA' ? (b.transferPenCents ?? null) : null,
      tours: { create: b.tourRefIds.map((tourRefId) => ({ tourRefId })) },
    }));
  }

  private async validate(dto: FullDayPlanInputDto) {
    const fail = (m: string) => {
      throw new UnprocessableEntityException(m);
    };
    dto.blocks.forEach((b, i) => {
      if (clockMinutes(b.endTime) <= clockMinutes(b.startTime))
        fail(`Block ${i + 1}: endTime must be after startTime`);
      if (
        i > 0 &&
        clockMinutes(b.startTime) < clockMinutes(dto.blocks[i - 1].startTime)
      )
        fail(`Block ${i + 1}: blocks must be in the order of the day`);
      if (i === 0 && (b.transfer ?? 'NONE') !== 'NONE')
        fail('The first block has no transfer');
      if (
        b.transfer === 'EXTRA' &&
        (b.transferUsdCents == null || b.transferPenCents == null)
      )
        fail(`Block ${i + 1}: an EXTRA transfer needs a USD and a PEN price`);
    });
    if ((dto.minTours ?? 2) > dto.blocks.length)
      fail('minTours is larger than the number of blocks');
    const ids = [...new Set(dto.blocks.flatMap((b) => b.tourRefIds))];
    const found = await this.prisma.tourRef.count({
      where: { id: { in: ids } },
    });
    if (found !== ids.length) fail('Unknown tourRefId');
  }

  // ------------------------------------------------------------ público

  private async activePlan(slug: string) {
    const plan = await this.prisma.fullDayPlan.findUnique({
      where: { slug },
      include: WITH_BLOCKS,
    });
    if (!plan?.active) throw new NotFoundException('Full-day plan not found');
    return plan;
  }

  async publicList() {
    const rows = await this.prisma.fullDayPlan.findMany({
      where: { active: true },
      include: WITH_BLOCKS,
      orderBy: { name: 'asc' },
    });
    return {
      data: rows.map((p) => ({
        slug: p.slug,
        discountPercent: p.discountPercent,
        minTours: p.minTours,
        blocks: p.blocks.map((b) => ({
          id: b.id,
          position: b.position,
          name: b.name as { es: string; en: string },
          destination: b.destination,
          startTime: b.startTime,
          endTime: b.endTime,
          optional: b.optional,
          transfer: b.transfer,
          transferMinutes: b.transferMinutes,
          transferUsdCents: b.transferUsdCents,
          transferPenCents: b.transferPenCents,
          tours: b.tours
            .filter((t) => t.tourRef.active)
            .map((t) => ({
              slug: t.tourRef.slug,
              durationHours: t.tourRef.durationHours,
              format: t.tourRef.format,
            })),
        })),
      })),
    };
  }

  /** Salidas a la venta de cada bloque en una fecha, dentro de la ventana del bloque. */
  async availabilityFor(
    slug: string,
    q: { date: string; currency: Currency },
    now = new Date(),
  ) {
    const plan = await this.activePlan(slug);
    const month = q.date.slice(0, 7);
    const data = await Promise.all(
      plan.blocks.map(async (b) => {
        const lists = await Promise.all(
          b.tours
            .filter((t) => t.tourRef.active)
            .map(async (t) => {
              const { data: deps } = await this.availability.forMonth(
                t.tourRef.slug,
                { month, currency: q.currency },
                now,
              );
              return deps
                .filter((d) => {
                  const at = limaMinutes(d.startsAt);
                  return (
                    limaDate(d.startsAt) === q.date &&
                    at >= clockMinutes(b.startTime) &&
                    at < clockMinutes(b.endTime)
                  );
                })
                .map((d) => ({ ...d, tourSlug: t.tourRef.slug }));
            }),
        );
        const departures = lists
          .flat()
          .sort((x, y) => x.startsAt.getTime() - y.startsAt.getTime());
        return { blockId: b.id, departures };
      }),
    );
    return { data };
  }

  async quote(dto: FullDayQuoteRequestDto, now = new Date()) {
    const { plan, segments } = await this.checked(this.prisma, dto);
    const quoted = [];
    for (const s of segments) {
      const quote = await this.availability.quote(
        {
          departureId: s.departureId,
          adults: dto.adults,
          children: dto.children,
          currency: dto.currency,
        },
        now,
      );
      quoted.push({
        blockId: s.blockId,
        departureId: s.departureId,
        tourSlug: s.departure.tourRef.slug,
        startsAt: s.departure.startsAt,
        quote,
      });
    }
    const split = this.split(
      plan,
      segments,
      quoted.map((s) => s.quote.totalCents),
      dto.currency,
    );
    const totalCents =
      split.toursCents - split.discountCents + split.transferCents;
    const depositPercent = await this.settings.getNumber('depositPercent');
    return {
      currency: dto.currency,
      segments: quoted.map((s, i) => ({
        ...s,
        discountCents: split.discounts[i],
        transferCents: split.transfers[i],
      })),
      toursCents: split.toursCents,
      discountCents: split.discountCents,
      transferCents: split.transferCents,
      totalCents,
      depositCents: computeDeposit(totalCents, depositPercent),
    };
  }

  /**
   * Full days de dos tours que se pueden armar a partir de una salida: en cada
   * plantilla activa donde la salida cae en un bloque, la salida de cada otro
   * bloque con cupo que deja menos espera y pasa las reglas. Máximo 3, por espera.
   */
  async suggestions(q: FullDaySuggestionsQuery, now = new Date()) {
    const base = await this.prisma.departure.findUnique({
      where: { id: q.departureId },
      select: { id: true, startsAt: true, tourRefId: true },
    });
    if (!base) return { data: [] };
    const date = limaDate(base.startsAt);
    const at = limaMinutes(base.startsAt);
    const people = q.adults + (q.children ?? 0);
    const plans = await this.prisma.fullDayPlan.findMany({
      where: {
        active: true,
        blocks: { some: { tours: { some: { tourRefId: base.tourRefId } } } },
      },
      include: WITH_BLOCKS,
    });

    const found: {
      planSlug: string;
      waitMinutes: number;
      quote: Awaited<ReturnType<FullDaysService['quote']>>;
    }[] = [];
    for (const plan of plans) {
      const home = plan.blocks.find(
        (b) =>
          at >= clockMinutes(b.startTime) &&
          at < clockMinutes(b.endTime) &&
          b.tours.some(
            (t) => t.tourRefId === base.tourRefId && t.tourRef.active,
          ),
      );
      if (!home) continue;
      const hours = new Map(
        plan.blocks.flatMap((b) =>
          b.tours.map((t) => [t.tourRef.slug, t.tourRef.durationHours ?? 0]),
        ),
      );
      const baseSlug = home.tours.find((t) => t.tourRefId === base.tourRefId)!
        .tourRef.slug;
      const { data: blocks } = await this.availabilityFor(
        plan.slug,
        { date, currency: q.currency },
        now,
      );
      for (const block of plan.blocks) {
        if (block.id === home.id) continue;
        const before = block.position < home.position;
        const options = (
          blocks.find((b) => b.blockId === block.id)?.departures ?? []
        )
          .filter((d) => d.seatsLeft >= people && d.tourSlug !== baseSlug)
          .map((d) => {
            const [first, firstSlug, second] = before
              ? [d.startsAt, d.tourSlug, base.startsAt]
              : [base.startsAt, baseSlug, d.startsAt];
            const end =
              first.getTime() + (hours.get(firstSlug) ?? 0) * 3_600_000;
            return { d, wait: Math.round((second.getTime() - end) / 60_000) };
          })
          .filter((o) => o.wait >= 0)
          .sort((a, b) => a.wait - b.wait);
        // La primera que pasa las reglas (traslado, mínimo de tours) gana.
        for (const o of options) {
          const segments = [
            { blockId: home.id, departureId: base.id },
            { blockId: block.id, departureId: o.d.departureId },
          ];
          try {
            const quote = await this.quote(
              {
                planSlug: plan.slug,
                currency: q.currency,
                adults: q.adults,
                children: q.children,
                segments,
              },
              now,
            );
            found.push({ planSlug: plan.slug, waitMinutes: o.wait, quote });
            break;
          } catch (e) {
            if (
              e instanceof UnprocessableEntityException ||
              e instanceof NotFoundException
            ) {
              continue;
            }
            throw e;
          }
        }
      }
    }
    return {
      data: found.sort((a, b) => a.waitMinutes - b.waitMinutes).slice(0, 3),
    };
  }

  /**
   * Plantilla activa y salidas elegidas, en el orden del día, si cumplen las
   * reglas (422 si no). Solo lee la base: sirve dentro de una transacción.
   */
  async checked(
    db: Prisma.TransactionClient,
    dto: {
      planSlug: string;
      segments: { blockId: string; departureId: string }[];
    },
  ) {
    const plan = await db.fullDayPlan.findUnique({
      where: { slug: dto.planSlug },
      include: WITH_BLOCKS,
    });
    if (!plan?.active) throw new NotFoundException('Full-day plan not found');
    const departures = await db.departure.findMany({
      where: { id: { in: dto.segments.map((s) => s.departureId) } },
      include: { tourRef: { select: { slug: true, durationHours: true } } },
    });
    const byId = new Map(departures.map((d) => [d.id, d]));
    const segments = dto.segments.map((s) => {
      const d = byId.get(s.departureId);
      if (!d) throw new UnprocessableEntityException('Unknown departureId');
      return { ...s, departure: d };
    });

    const violation = fullDayViolation(
      {
        minTours: plan.minTours,
        blocks: plan.blocks.map((b) => ({
          id: b.id,
          position: b.position,
          startTime: b.startTime,
          endTime: b.endTime,
          optional: b.optional,
          transferMinutes: b.transferMinutes,
          tourRefIds: b.tours
            .filter((t) => t.tourRef.active)
            .map((t) => t.tourRefId),
        })),
      },
      segments.map((s) => ({
        blockId: s.blockId,
        tourRefId: s.departure.tourRefId,
        startsAt: s.departure.startsAt,
        durationHours: s.departure.tourRef.durationHours,
      })),
    );
    if (violation) throw new UnprocessableEntityException(violation);

    const position = new Map(plan.blocks.map((b) => [b.id, b.position]));
    segments.sort(
      (a, b) => position.get(a.blockId)! - position.get(b.blockId)!,
    );
    return { plan, segments };
  }

  /** Descuento del día y traslados `EXTRA`, repartidos por tour (en el orden de `segments`). */
  split(
    plan: Pick<PlanRow, 'discountPercent' | 'minTours' | 'blocks'>,
    segments: { blockId: string }[],
    tourCents: number[],
    currency: Currency,
  ) {
    const block = new Map(plan.blocks.map((b) => [b.id, b]));
    const toursCents = tourCents.reduce((sum, c) => sum + c, 0);
    const discountCents = fullDayDiscount(toursCents, segments.length, plan);
    const discounts = splitDiscount(tourCents, discountCents);
    // Cada tour lleva los traslados EXTRA de los bloques que se cruzan para llegar a él.
    const transfers = segments.map((s, i) =>
      i === 0
        ? 0
        : between(
            plan.blocks,
            block.get(segments[i - 1].blockId)!,
            block.get(s.blockId)!,
          )
            .filter((b) => b.transfer === 'EXTRA')
            .reduce((sum, b) => sum + transferCentsOf(b, currency), 0),
    );
    const transferCents = transfers.reduce((sum, c) => sum + c, 0);
    return { toursCents, discountCents, discounts, transfers, transferCents };
  }
}
