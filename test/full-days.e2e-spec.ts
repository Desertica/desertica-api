import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { limaDate, limaStartOfDay, addDays } from '../src/common/time/lima';
import { GatewayRegistry } from '../src/modules/payments/gateway.registry';
import { FakeGateway } from '../src/modules/payments/providers/fake.gateway';
import { RefundsExecutor } from '../src/modules/payments/refunds.service';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  billingBoleta,
  createCatalog,
  CatalogFixture,
  customerInput,
  publishLegal,
  rand,
} from './fixtures';
import { ensureBilling } from './payment-helpers';
import { createTestApp, loginAs, TestSession } from './helpers';

type Body = Record<string, any>;

/** Instante de Lima `HH:mm` de un día `YYYY-MM-DD`. */
const lima = (day: string, hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(limaStartOfDay(day).getTime() + (h * 60 + m) * 60_000);
};

describe('Full days (e2e)', () => {
  let app: INestApplication<App>;
  let admin: TestSession;
  let operator: TestSession;
  let paracas: CatalogFixture;
  let huacachina: CatalogFixture;
  const http = () => request(app.getHttpServer());
  const day = addDays(limaDate(new Date()), 10);
  const slug = `full-day-${rand()}`;
  let plan: Body;

  beforeAll(async () => {
    app = await createTestApp();
    admin = await loginAs(app, 'admin');
    operator = await loginAs(app, 'operator');
    paracas = await createCatalog(app);
    huacachina = await createCatalog(app);
  });
  afterAll(async () => {
    await app.close();
  });

  const input = (over: Body = {}) => ({
    slug,
    name: 'Paracas + Huacachina',
    discountPercent: 10,
    minTours: 2,
    blocks: [
      {
        name: { es: 'Mañana', en: 'Morning' },
        destination: 'paracas',
        startTime: '07:00',
        endTime: '11:00',
        tourRefIds: [paracas.tour.id],
      },
      {
        name: { es: 'Atardecer', en: 'Sunset' },
        destination: 'huacachina',
        startTime: '15:00',
        endTime: '18:30',
        transfer: 'EXTRA',
        transferMinutes: 75,
        transferUsdCents: 1500,
        transferPenCents: 5500,
        tourRefIds: [huacachina.tour.id],
      },
    ],
    ...over,
  });

  it('lets the staff with catalog:write create a plan and checks its rules', async () => {
    await http()
      .post('/api/full-day-plans')
      .set(operator.auth)
      .send(input())
      .expect(403);
    await http()
      .post('/api/full-day-plans')
      .set(admin.auth)
      .send(
        input({
          blocks: [
            { ...input().blocks[0], startTime: '11:00', endTime: '07:00' },
          ],
        }),
      )
      .expect(422);
    const created = await http()
      .post('/api/full-day-plans')
      .set(admin.auth)
      .send(input())
      .expect(201);
    plan = created.body as Body;
    expect(plan.blocks).toHaveLength(2);
    expect(plan.blocks[1]).toMatchObject({
      position: 1,
      transfer: 'EXTRA',
      tours: [{ slug: huacachina.tour.slug }],
    });
    await http()
      .post('/api/full-day-plans')
      .set(admin.auth)
      .send(input())
      .expect(409);
  });

  it('shows the plan and the departures of each block on a day', async () => {
    await paracas.departure({ startsAt: lima(day, '07:30') });
    await paracas.departure({ startsAt: lima(day, '12:00') }); // fuera de la ventana de la mañana
    await huacachina.departure({ startsAt: lima(day, '16:30') });

    const list = await http().get('/api/public/full-day-plans').expect(200);
    expect(
      (list.body as { data: Body[] }).data.some((p) => p.slug === slug),
    ).toBe(true);

    const res = await http()
      .get(`/api/public/full-day-plans/${slug}/availability`)
      .query({ date: day, currency: 'USD' })
      .expect(200);
    const [morning, sunset] = (res.body as { data: Body[] }).data;
    expect(morning.departures).toHaveLength(1);
    expect(morning.departures[0]).toMatchObject({
      tourSlug: paracas.tour.slug,
      seatsLeft: 10,
    });
    expect(sunset.departures).toHaveLength(1);
    await http()
      .get('/api/public/full-day-plans/none/availability')
      .query({ date: day, currency: 'USD' })
      .expect(404);
  });

  it('quotes the day with the discount on the tours and the extra transfer', async () => {
    const res = await http()
      .get(`/api/public/full-day-plans/${slug}/availability`)
      .query({ date: day, currency: 'USD' });
    const [morning, sunset] = (res.body as { data: Body[] }).data;
    const segments = [
      {
        blockId: sunset.blockId,
        departureId: sunset.departures[0].departureId,
      },
      {
        blockId: morning.blockId,
        departureId: morning.departures[0].departureId,
      },
    ];
    const quote = await http()
      .post('/api/public/full-day-quotes')
      .send({ planSlug: slug, currency: 'USD', adults: 2, segments })
      .expect(200);
    // 2 adultos x US$ 100 x 2 tours = 400; -10 % = 360; + traslado 15 = 375.
    expect(quote.body).toMatchObject({
      toursCents: 40000,
      discountCents: 4000,
      transferCents: 1500,
      totalCents: 37500,
    });
    expect((quote.body as Body).segments.map((s: Body) => s.tourSlug)).toEqual([
      paracas.tour.slug,
      huacachina.tour.slug,
    ]);

    // Un solo tour no llega al mínimo del full day.
    await http()
      .post('/api/public/full-day-quotes')
      .send({
        planSlug: slug,
        currency: 'USD',
        adults: 2,
        segments: segments.slice(0, 1),
      })
      .expect(422);
  });

  it('suggests the tour of another block that leaves the least wait', async () => {
    await huacachina.departure({ startsAt: lima(day, '18:00') });
    const res = await http()
      .get(`/api/public/full-day-plans/${slug}/availability`)
      .query({ date: day, currency: 'USD' });
    const [morning] = (res.body as { data: Body[] }).data;
    const base = morning.departures[0].departureId as string;

    const found = await http()
      .get('/api/public/full-day-suggestions')
      .query({ departureId: base, adults: 2, currency: 'USD' })
      .expect(200);
    const [first, ...rest] = (found.body as { data: Body[] }).data;
    expect(rest).toHaveLength(0);
    expect(first.planSlug).toBe(slug);
    expect(first.waitMinutes).toBeGreaterThan(0);
    expect(first.quote).toMatchObject({ totalCents: 37500 });
    expect(
      first.quote.segments.map((s: Body) => [
        s.tourSlug,
        limaDate(new Date(s.startsAt as string)),
      ]),
    ).toEqual([
      [paracas.tour.slug, day],
      [huacachina.tour.slug, day],
    ]);
    expect(new Date(first.quote.segments[1].startsAt as string)).toEqual(
      lima(day, '16:30'),
    );

    // Sin cupo para el grupo no hay sugerencia.
    const none = await http()
      .get('/api/public/full-day-suggestions')
      .query({ departureId: base, adults: 11, currency: 'USD' })
      .expect(200);
    expect((none.body as { data: Body[] }).data).toEqual([]);
  });

  it('books the day as one booking per tour, charges once and issues one boleta with a line per tour', async () => {
    await ensureBilling(app);
    const prisma = app.get(PrismaService);
    const LOCALE = 'fd-PE';
    const legalIds = await publishLegal(app, admin, LOCALE);
    const res = await http()
      .get(`/api/public/full-day-plans/${slug}/availability`)
      .query({ date: day, currency: 'PEN' });
    const blocks = (res.body as { data: Body[] }).data;
    const held = await http()
      .post('/api/public/full-day-holds')
      .send({
        departureIds: blocks.map((b) => b.departures[0].departureId),
        seats: 2,
      })
      .expect(201);
    const segments = blocks.map((b, i) => ({
      blockId: b.blockId,
      holdToken: (held.body as { data: Body[] }).data[i].token as string,
    }));
    const body = {
      planSlug: slug,
      segments,
      currency: 'PEN',
      adults: 2,
      customer: customerInput({ locale: LOCALE }),
      billing: billingBoleta,
      paymentKind: 'FULL',
      acceptedLegalDocumentIds: legalIds,
      locale: LOCALE,
    };
    // Sin el bloqueo del segundo tour no hay full day.
    await http()
      .post('/api/public/full-day-bookings')
      .send({ ...body, segments: segments.slice(0, 1) })
      .expect(422);

    const created = await http()
      .post('/api/public/full-day-bookings')
      .send(body)
      .expect(201);
    const day1 = created.body as Body;
    // 2 x S/ 360 x 2 tours = 1440; -10 % = 1296; + traslado 55 = 1351.
    expect(day1).toMatchObject({ totalCents: 135100, depositCents: null });
    expect(day1.bookings.map((b: Body) => [b.tourSlug, b.totalCents])).toEqual([
      [paracas.tour.slug, 64800],
      [huacachina.tour.slug, 64800 + 5500],
    ]);
    expect(day1.bookings[1].groupId).toBe(day1.groupId);

    const lead = day1.bookings[0] as Body;
    const charge = await http()
      .post(`/api/public/bookings/${lead.reference}/payments/culqi-charge`)
      .set('X-Booking-Token', day1.accessToken)
      .send({ kind: 'FULL', token: 'tok_ok', email: 'ana@example.com' })
      .expect(201);
    expect(charge.body).toMatchObject({ status: 'SUCCEEDED' });

    const rows = await prisma.booking.findMany({
      where: { groupId: day1.groupId },
      include: { payments: true, departure: true },
      orderBy: { departure: { startsAt: 'asc' } },
    });
    expect(rows.map((r) => [r.status, r.paidCents])).toEqual([
      ['CONFIRMED', 64800],
      ['CONFIRMED', 70300],
    ]);
    expect(rows[1].payments[0].leadPaymentId).toBe(rows[0].payments[0].id);
    const culqi = app.get(GatewayRegistry).get('CULQI') as FakeGateway;
    expect(
      culqi.payments.get(rows[0].payments[0].providerRef!)?.amountCents,
    ).toBe(135100);

    const docs = await prisma.document.findMany({
      where: { bookingId: { in: rows.map((r) => r.id) } },
      include: { jobs: true },
    });
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({ docType: 'BOLETA', totalCents: 135100 });
    const items = (docs[0].jobs[0].payload as Body).emit.items as Body[];
    expect(items.map((i) => i.totalCents)).toEqual([64800, 70300]);
    expect(items[1].description).toContain(rows[1].reference);

    // El tour de la tarde no sale: se devuelve solo lo suyo y queda una nota de crédito.
    await http()
      .post(`/api/departures/${rows[1].departureId}/cancel`)
      .set(admin.auth)
      .send({ reason: 'Huelga', resolution: 'REFUND' })
      .expect(202);
    const refund = await prisma.refund.findFirstOrThrow({
      where: { payment: { bookingId: rows[1].id } },
    });
    expect(refund.amountCents).toBe(70300);
    expect(await app.get(RefundsExecutor).execute(refund.id)).toBe('succeeded');
    const note = await prisma.document.findFirstOrThrow({
      where: { relatedDocumentId: docs[0].id },
    });
    expect(note).toMatchObject({ docType: 'NOTA_CREDITO', totalCents: 70300 });
    expect(
      await prisma.booking.findUniqueOrThrow({ where: { id: rows[0].id } }),
    ).toMatchObject({ status: 'CONFIRMED', refundedCents: 0 });
  });

  it('replaces a plan and hides it when it is turned off', async () => {
    await http()
      .put(`/api/full-day-plans/${plan.id}`)
      .set(admin.auth)
      .send(input({ active: false }))
      .expect(200);
    await http()
      .get(`/api/public/full-day-plans/${slug}/availability`)
      .query({ date: day, currency: 'USD' })
      .expect(404);
    const got = await http()
      .get(`/api/full-day-plans/${plan.id}`)
      .set(operator.auth)
      .expect(200);
    expect(got.body).toMatchObject({ active: false });
  });
});
