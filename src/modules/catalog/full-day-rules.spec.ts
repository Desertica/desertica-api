import {
  fullDayDiscount,
  fullDayViolation,
  limaMinutes,
  splitDiscount,
} from './full-day-rules';

// Lima es UTC-5: 07:30 Lima = 12:30Z.
const at = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00-05:00`);

const plan = {
  minTours: 2,
  blocks: [
    {
      id: 'am',
      position: 0,
      startTime: '07:00',
      endTime: '11:00',
      optional: true,
      transferMinutes: null,
      tourRefIds: ['ballestas', 'reserve'],
    },
    {
      id: 'pm',
      position: 1,
      startTime: '13:00',
      endTime: '16:00',
      optional: true,
      transferMinutes: 75,
      tourRefIds: ['sandboard'],
    },
    {
      id: 'sun',
      position: 2,
      startTime: '16:00',
      endTime: '18:30',
      optional: false,
      transferMinutes: null,
      tourRefIds: ['buggy'],
    },
  ],
};
const seg = (
  blockId: string,
  tourRefId: string,
  startsAt: Date,
  durationHours: number | null = 2,
) => ({ blockId, tourRefId, startsAt, durationHours });

describe('full-day rules', () => {
  it('reads minutes in Lima time', () => {
    expect(limaMinutes(at('2026-12-14', '07:30'))).toBe(450);
  });

  it('accepts tours of their blocks, the same day, in order and with time to move', () => {
    expect(
      fullDayViolation(plan, [
        seg('am', 'ballestas', at('2026-12-14', '07:30'), 3),
        seg('sun', 'buggy', at('2026-12-14', '16:30')),
      ]),
    ).toBeNull();
  });

  it('refuses what the plan does not allow', () => {
    const sun = seg('sun', 'buggy', at('2026-12-14', '16:30'));
    expect(
      fullDayViolation(plan, [
        seg('am', 'buggy', at('2026-12-14', '07:30')),
        sun,
      ]),
    ).toBe('Tour is not offered in this block');
    expect(
      fullDayViolation(plan, [
        seg('am', 'ballestas', at('2026-12-14', '11:00')),
        sun,
      ]),
    ).toBe('Departure is outside the block time window');
    expect(
      fullDayViolation(plan, [
        seg('am', 'ballestas', at('2026-12-14', '07:30')),
        seg('am', 'reserve', at('2026-12-14', '08:00')),
      ]),
    ).toBe('Only one tour per block');
    expect(fullDayViolation(plan, [sun])).toBe(
      'Not enough tours for a full day',
    );
    expect(
      fullDayViolation(plan, [
        seg('am', 'ballestas', at('2026-12-15', '07:30')),
        sun,
      ]),
    ).toBe('All tours must be on the same day');
    expect(
      fullDayViolation(plan, [
        seg('am', 'ballestas', at('2026-12-14', '07:30')),
        seg('pm', 'sandboard', at('2026-12-14', '14:00')),
      ]),
    ).toBe('A required block has no tour');
    expect(
      fullDayViolation(plan, [
        seg('x', 'buggy', at('2026-12-14', '16:30')),
        sun,
      ]),
    ).toBe('Unknown block for this plan');
  });

  it('needs the first tour to end plus the transfer before the next starts', () => {
    // Ballestas 10:30 + 3 h = 13:30, + 75 min de traslado = 14:45 > 14:00.
    expect(
      fullDayViolation(plan, [
        seg('am', 'ballestas', at('2026-12-14', '10:30'), 3),
        seg('pm', 'sandboard', at('2026-12-14', '14:00')),
        seg('sun', 'buggy', at('2026-12-14', '17:00')),
      ]),
    ).toBe('Not enough time between tours');
  });

  it('counts the transfer of a skipped block', () => {
    // Ballestas 07:30 + 3 h = 10:30, + 75 min del bloque de la tarde (saltado) = 11:45 <= 16:30.
    expect(
      fullDayViolation(plan, [
        seg('am', 'ballestas', at('2026-12-14', '07:30'), 3),
        seg('sun', 'buggy', at('2026-12-14', '16:30')),
      ]),
    ).toBeNull();
    const tight = {
      ...plan,
      blocks: plan.blocks.map((b) =>
        b.id === 'pm' ? { ...b, transferMinutes: 400 } : b,
      ),
    };
    expect(
      fullDayViolation(tight, [
        seg('am', 'ballestas', at('2026-12-14', '07:30'), 3),
        seg('sun', 'buggy', at('2026-12-14', '16:30')),
      ]),
    ).toBe('Not enough time between tours');
  });

  it('discounts the tours from two of them, rounded', () => {
    expect(
      fullDayDiscount(20_005, 2, { discountPercent: 10, minTours: 2 }),
    ).toBe(2001);
    expect(
      fullDayDiscount(20_000, 1, { discountPercent: 10, minTours: 1 }),
    ).toBe(0);
  });
});

describe('splitDiscount', () => {
  it('splits by price and keeps the exact total', () => {
    expect(splitDiscount([10000, 20000], 3000)).toEqual([1000, 2000]);
    expect(splitDiscount([3333, 3333, 3334], 1000)).toEqual([333, 333, 334]);
    expect(splitDiscount([0, 0], 0)).toEqual([0, 0]);
  });
});
