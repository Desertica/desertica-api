import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { limaDate, limaStartOfDay, addDays } from '../src/common/time/lima';
import { createCatalog, CatalogFixture, rand } from './fixtures';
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
