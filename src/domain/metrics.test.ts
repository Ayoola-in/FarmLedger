import { describe, expect, it } from 'vitest';
import { addDays, daysBetween, today } from './dates';
import { koboToInput, parseNaira } from './money';
import {
  birdsAlive,
  crateEconomics,
  eggStore,
  eggsCrates,
  feedCostPerKg,
  expenseBreakdown,
  feedStock,
  flockAgeDays,
  flockPnl,
  goodEggs,
  layingRate,
  mortalitySpike,
  profitAndLoss,
  saleBalance,
} from './metrics';
import type { EggLog, Expense, FarmRecords, FeedPurchase, FeedUsage, Flock, MortalityLog, Payment, Sale } from './types';

const base = { farm_id: 'f', created_by: null, created_at: '', updated_at: '', deleted_at: null };
const flock: Flock = {
  ...base, id: 'a', name: 'A', breed: 'Isa Brown', source: null, house: null, acquired_on: '2026-01-01',
  age_at_acquisition_days: 0, quantity: 100, status: 'active', closed_on: null, notes: null,
};
const death = (quantity: number, date = '2026-01-02', extra = {}): MortalityLog =>
  ({ ...base, id: `m${Math.random()}`, flock_id: 'a', date, quantity, cause: null, ...extra });
const sale = (extra: Partial<Sale>): Sale => ({
  ...base, id: `s${Math.random()}`, date: '2026-01-03', category: 'eggs', description: null, quantity: 1,
  amount_kobo: 0, customer_id: null, flock_id: null, ...extra,
});
const expense = (extra: Partial<Expense>): Expense => ({
  ...base, id: `e${Math.random()}`, date: '2026-01-03', category: 'Other', amount_kobo: 0, vendor: null,
  description: null, flock_id: null, source_table: null, source_id: null, ...extra,
});
const payment = (sale_id: string, amount_kobo: number, extra = {}): Payment =>
  ({ ...base, id: `p${Math.random()}`, date: '2026-01-03', sale_id, amount_kobo, ...extra });
const eggs = (date: string, collected: number): EggLog =>
  ({ ...base, id: `g${date}`, date, flock_id: 'a', collected, broken: 0, dirty: 0 });
const purchase = (id: string, kg: number, type = 'Layers'): FeedPurchase =>
  ({ ...base, id, date: '2026-01-01', feed_type: type, supplier: null, quantity_kg: kg });
const use = (date: string, kg: number, type = 'Layers', flock_id = 'a'): FeedUsage =>
  ({ ...base, id: `u${date}${kg}`, date, flock_id, feed_type: type, quantity_kg: kg });
const empty: FarmRecords = {
  flocks: [], egg_logs: [], mortality_logs: [], feed_purchases: [], feed_usage: [], health_events: [],
  schedule_items: [], customers: [], sales: [], payments: [], expenses: [], bird_sales: [],
};

describe('money', () => {
  it('parses naira to whole kobo without float error', () => {
    expect(parseNaira('12,500.50')).toBe(1_250_050);
    expect(parseNaira('0.07')).toBe(7);
    expect(parseNaira('19.99')).toBe(1999);
    expect(parseNaira('₦ 1,000')).toBe(100_000);
  });
  it('rejects invalid amounts', () => {
    for (const bad of ['', 'abc', '-5', '1.234', '1.2.3']) expect(parseNaira(bad)).toBeNull();
  });
  it('round-trips through the form input format', () => {
    expect(koboToInput(1_250_050)).toBe('12500.50');
    expect(koboToInput(100_000)).toBe('1000');
    expect(koboToInput(7)).toBe('0.07');
  });
});

describe('dates', () => {
  it('uses the farm calendar day, not UTC (legacy midnight bug)', () => {
    // 00:30 in Lagos on 2 Mar is still 1 Mar in UTC.
    expect(today('Africa/Lagos', new Date('2026-03-01T23:30:00Z'))).toBe('2026-03-02');
  });
  it('does arithmetic across month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(daysBetween('2026-02-27', '2026-03-01')).toBe(2);
  });
});

describe('birdsAlive', () => {
  it('subtracts deaths and bird sales from the purchased quantity', () => {
    expect(birdsAlive(flock, [death(5), death(3)], [sale({ category: 'birds', flock_id: 'a', quantity: 10 })])).toBe(82);
  });
  it('counts two offline death logs independently', () => {
    expect(birdsAlive(flock, [death(1), death(1)], [])).toBe(98);
  });
  it('restores birds when a sale or death is deleted', () => {
    const deleted = { deleted_at: '2026-01-05' };
    expect(birdsAlive(flock, [death(5, '2026-01-02', deleted)], [sale({ category: 'birds', flock_id: 'a', quantity: 10, ...deleted })])).toBe(100);
  });
  it('ignores egg sales linked to the flock', () => {
    expect(birdsAlive(flock, [], [sale({ category: 'eggs', flock_id: 'a', quantity: 30 })])).toBe(100);
  });
  it('never goes negative', () => {
    expect(birdsAlive(flock, [death(500)], [])).toBe(0);
  });
});

describe('flock age', () => {
  it('adds the age the birds arrived at', () => {
    expect(flockAgeDays({ acquired_on: '2026-01-01', age_at_acquisition_days: 14 }, '2026-01-11')).toBe(24);
  });
});

describe('eggs', () => {
  it('computes good eggs and crates', () => {
    expect(goodEggs({ collected: 100, broken: 3, dirty: 2 })).toBe(95);
    expect(eggsCrates(95, 30)).toEqual({ crates: 3, loose: 5 });
  });
  it('laying rate uses only days with logs and birds alive that day', () => {
    const rate = layingRate(flock, [eggs('2026-01-10', 90), eggs('2026-01-09', 70)], [], [], '2026-01-10', 7);
    expect(rate).toBeCloseTo(0.8);
  });
  it('laying rate is null with no logs', () => {
    expect(layingRate(flock, [], [], [], '2026-01-10')).toBeNull();
  });
});

describe('feed', () => {
  it('derives stock and days left per type', () => {
    const [stock] = feedStock([purchase('p1', 500)], [use('2026-01-10', 140)], '2026-01-10');
    expect(stock).toMatchObject({ feedType: 'Layers', stockKg: 360, dailyUseKg: 10, daysLeft: 36 });
  });
  it('returns null days left with no recent use', () => {
    expect(feedStock([purchase('p1', 500)], [], '2026-01-10')[0]?.daysLeft).toBeNull();
  });
  it('gives a run-out and buy-by date from the farmer’s own daily figure', () => {
    const [s] = feedStock([purchase('p1', 150)], [], '2026-01-10', { Layers: { kg: 50, since: '2026-01-10' } });
    expect(s).toMatchObject({ stockKg: 150, estimatedKg: 150, estimated: false, planned: true, daysLeft: 3, runsOutOn: '2026-01-13', buyBy: '2026-01-12' });
  });
  it('starts from tomorrow once today’s feed is logged', () => {
    const [s] = feedStock([purchase('p1', 200)], [use('2026-01-10', 50)], '2026-01-10', { Layers: { kg: 50, since: '2026-01-10' } });
    expect(s).toMatchObject({ estimatedKg: 150, daysLeft: 3, runsOutOn: '2026-01-14', buyBy: '2026-01-13' });
  });
  it('counts days with no feed logged as the daily figure, only from the day it was set', () => {
    const daily = { Layers: { kg: 50, since: '2026-01-10' } };
    expect(feedStock([purchase('p1', 500)], [], '2026-01-13', daily)[0]).toMatchObject({ stockKg: 500, estimatedKg: 350, estimated: true, daysLeft: 7 });
    // Two of the three days logged: only the third is estimated.
    expect(feedStock([purchase('p1', 500)], [use('2026-01-10', 45), use('2026-01-12', 45)], '2026-01-13', daily)[0]?.estimatedKg).toBe(360);
  });
  it('does not count feed twice when a week is logged in one entry', () => {
    const [s] = feedStock([purchase('p1', 1000)], [use('2026-01-16', 350)], '2026-01-17', { Layers: { kg: 50, since: '2026-01-10' } });
    expect(s).toMatchObject({ estimatedKg: 650, estimated: false });
  });
  it('starts a new delivery full after the estimate has reached zero', () => {
    const late = { ...purchase('p2', 500), date: '2026-01-20' };
    const [s] = feedStock([purchase('p1', 100), late], [], '2026-01-21', { Layers: { kg: 50, since: '2026-01-10' } });
    expect(s?.estimatedKg).toBe(450);
  });
  it('estimates from logs for the days since the last one when no figure is set', () => {
    const logs = Array.from({ length: 14 }, (_, i) => use(`2026-01-${String(i + 1).padStart(2, '0')}`, 10));
    expect(feedStock([purchase('p1', 500)], logs, '2026-01-17')[0]).toMatchObject({ planned: false, dailyUseKg: 10, stockKg: 360, estimatedKg: 340, daysLeft: 34 });
  });
  it('gives no date for a run-out too far away to mean anything', () => {
    expect(feedStock([purchase('p1', 900000)], [], '2026-01-10', { Layers: { kg: 0.01, since: '2026-01-10' } })[0]).toMatchObject({ runsOutOn: null, buyBy: null });
  });
  it('weights price per kg across purchases', () => {
    const prices = feedCostPerKg(
      [purchase('p1', 100), purchase('p2', 300)],
      [
        expense({ source_table: 'feed_purchase', source_id: 'p1', amount_kobo: 100_000 }),
        expense({ source_table: 'feed_purchase', source_id: 'p2', amount_kobo: 500_000 }),
      ],
    );
    expect(prices.get('Layers')).toBe(1500);
  });
});

describe('profit and loss', () => {
  it('counts the flock purchase cost (legacy overstated profit)', () => {
    const pnl = profitAndLoss(
      { ...empty, sales: [sale({ amount_kobo: 500_000 })], expenses: [expense({ category: 'Birds', source_table: 'flock', source_id: 'a', amount_kobo: 200_000 })] },
      '2026-01-01', '2026-01-31',
    );
    expect(pnl.profitKobo).toBe(300_000);
    expect(pnl.expensesByCategory.Birds).toBe(200_000);
  });
  it('keeps the full bird sale amount as revenue (legacy stored profit)', () => {
    const pnl = profitAndLoss({ ...empty, sales: [sale({ category: 'birds', amount_kobo: 700_000 })] }, '2026-01-01', '2026-01-31');
    expect(pnl.revenueKobo).toBe(700_000);
  });
  it('tracks unpaid credit sales', () => {
    const s = sale({ id: 'credit', amount_kobo: 100_000 });
    const pnl = profitAndLoss({ ...empty, sales: [s], payments: [payment('credit', 30_000)] }, '2026-01-01', '2026-01-31');
    expect(pnl.owedKobo).toBe(70_000);
    expect(pnl.revenueKobo).toBe(100_000);
  });
  it('excludes other dates and deleted rows', () => {
    const pnl = profitAndLoss(
      { ...empty, sales: [sale({ amount_kobo: 1, date: '2025-12-31' }), sale({ amount_kobo: 2, deleted_at: 'x' })] },
      '2026-01-01', '2026-01-31',
    );
    expect(pnl.revenueKobo).toBe(0);
  });
  it('ignores deleted payments in a balance and never returns below zero', () => {
    const s = sale({ id: 'x', amount_kobo: 100 });
    expect(saleBalance(s, [payment('x', 40, { deleted_at: 'y' })])).toBe(100);
    expect(saleBalance(s, [payment('x', 500)])).toBe(0);
  });
});

describe('flockPnl', () => {
  it('charges feed eaten rather than the farm-wide purchase, with no double count', () => {
    const records: FarmRecords = {
      ...empty,
      feed_purchases: [purchase('p1', 100)],
      feed_usage: [use('2026-01-05', 10)],
      expenses: [
        expense({ source_table: 'flock', source_id: 'a', flock_id: 'a', amount_kobo: 1_000_000 }),
        expense({ source_table: 'feed_purchase', source_id: 'p1', amount_kobo: 200_000 }),
        expense({ source_table: 'health_event', source_id: 'h', flock_id: 'a', amount_kobo: 50_000 }),
        expense({ flock_id: 'a', amount_kobo: 25_000 }),
      ],
      sales: [sale({ flock_id: 'a', amount_kobo: 2_000_000 })],
    };
    expect(flockPnl(flock, records)).toMatchObject({
      purchaseKobo: 1_000_000,
      feedKobo: 20_000,
      healthKobo: 50_000,
      otherKobo: 25_000,
      totalCostKobo: 1_095_000,
      profitKobo: 905_000,
      costPerBirdKobo: 10_950,
    });
  });
});

describe('eggStore', () => {
  const log = (date: string, collected: number, broken = 0): EggLog =>
    ({ ...base, id: `g${date}`, date, flock_id: 'a', collected, broken, dirty: 5 });
  it('counts collected less broken and sold, with dirty eggs still sellable', () => {
    const store = eggStore({ egg_logs: [log('2026-01-01', 100, 10)], sales: [sale({ date: '2026-01-02', quantity: 2 })] }, 30, '2026-01-02');
    expect(store).toEqual({ eggs: 30, oldestDays: 1, unlogged: 0 });
  });
  it('sells the oldest eggs first, so only newer eggs age', () => {
    const store = eggStore({ egg_logs: [log('2026-01-01', 60), log('2026-01-05', 60)], sales: [sale({ date: '2026-01-06', quantity: 2 })] }, 30, '2026-01-10');
    expect(store).toEqual({ eggs: 60, oldestDays: 5, unlogged: 0 });
  });
  it('ignores bird sales, deleted records and future dates, and handles half crates', () => {
    const store = eggStore({
      egg_logs: [log('2026-01-01', 90), { ...log('2026-01-02', 500), deleted_at: 'x' }, log('2026-01-09', 30)],
      sales: [sale({ quantity: 0.5 }), sale({ category: 'birds', quantity: 50 }), sale({ quantity: 1, deleted_at: 'x' })],
    }, 30, '2026-01-05');
    expect(store).toEqual({ eggs: 75, oldestDays: 4, unlogged: 0 });
  });
  it('reports eggs sold beyond what was logged', () => {
    expect(eggStore({ egg_logs: [log('2026-01-01', 30)], sales: [sale({ quantity: 3 })] }, 30, '2026-01-05'))
      .toEqual({ eggs: 0, oldestDays: null, unlogged: 60 });
  });
});

describe('mortalitySpike', () => {
  const big = { ...flock, quantity: 1000, acquired_on: '2025-12-01' };
  const records = (mortality_logs: MortalityLog[]) => ({ mortality_logs, sales: [] });
  const steady = Array.from({ length: 28 }, (_, i) => death(1, addDays('2026-01-07', -i), { flock_id: 'a' }));
  it('stays quiet at a flock’s normal rate', () => {
    const recent = [death(1, '2026-01-08'), death(1, '2026-01-09'), death(1, '2026-01-10')];
    expect(mortalitySpike(big, records([...steady, ...recent]), '2026-01-10')).toBeNull();
  });
  it('flags deaths far above the normal rate', () => {
    const spike = mortalitySpike(big, records([...steady.slice(0, 4), death(6, '2026-01-09'), death(5, '2026-01-10')]), '2026-01-10');
    expect(spike).toMatchObject({ recent: 11 });
    expect(spike?.usual).toBeCloseTo(4 / 28 * 3);
    expect(spike?.birds).toBe(996);
  });
  it('ignores a couple of deaths and other flocks', () => {
    expect(mortalitySpike(big, records([death(2, '2026-01-10')]), '2026-01-10')).toBeNull();
    expect(mortalitySpike(big, records([death(9, '2026-01-10', { flock_id: 'b' })]), '2026-01-10')).toBeNull();
  });
  it('needs more than 0.3% of a large flock', () => {
    expect(mortalitySpike({ ...big, quantity: 5000 }, records([death(3, '2026-01-10')]), '2026-01-10')).toBeNull();
    expect(mortalitySpike(big, records([death(4, '2026-01-10')]), '2026-01-10')).not.toBeNull();
  });
  it('judges a newly arrived flock on its days on the farm only', () => {
    const fresh = { ...big, acquired_on: '2026-01-06' };
    expect(mortalitySpike(fresh, records([death(1, '2026-01-06'), death(1, '2026-01-07'), death(4, '2026-01-10')]), '2026-01-10')).toBeNull();
  });
});

describe('crateEconomics', () => {
  const broilers: Flock = { ...flock, id: 'b', name: 'Broilers' };
  const records = (): FarmRecords => ({
    ...empty,
    flocks: [flock, broilers],
    egg_logs: [{ ...eggs('2026-01-02', 310), broken: 10 }, eggs('2025-12-01', 900)],
    feed_purchases: [purchase('p1', 1000)],
    feed_usage: [use('2026-01-02', 100), use('2026-01-02', 400, 'Layers', 'b')],
    expenses: [
      expense({ source_table: 'feed_purchase', source_id: 'p1', amount_kobo: 50_000_00 }),
      expense({ category: 'Labour', amount_kobo: 10_000_00 }),
      expense({ category: 'Birds', source_table: 'flock', source_id: 'a', flock_id: 'a', amount_kobo: 500_000_00 }),
      expense({ category: 'Vet', flock_id: 'b', amount_kobo: 9_000_00 }),
    ],
    sales: [sale({ quantity: 8, amount_kobo: 40_000_00 }), sale({ category: 'birds', quantity: 5, amount_kobo: 99_000_00 })],
  });
  it('charges feed eaten by laying flocks and running costs, not bird purchases or non-layers', () => {
    const result = crateEconomics(records(), '2026-01-01', '2026-01-31', 30);
    // 300 sellable eggs = 10 crates. Feed: 100 kg at ₦50/kg = ₦5,000. Labour ₦10,000.
    expect(result).toEqual({
      cratesLaid: 10, costKobo: 15_000_00, costPerCrateKobo: 1_500_00,
      cratesSold: 8, pricePerCrateKobo: 5_000_00, marginPerCrateKobo: 3_500_00,
    });
  });
  it('returns nulls when nothing was laid or sold', () => {
    const result = crateEconomics(records(), '2026-02-01', '2026-02-28', 30);
    expect(result).toMatchObject({ cratesLaid: 0, costPerCrateKobo: null, pricePerCrateKobo: null, marginPerCrateKobo: null });
  });
});

describe('expenseBreakdown', () => {
  it('joins categories typed differently, gives each a share, biggest first, within the period', () => {
    const rows = expenseBreakdown([
      expense({ date: '2026-01-05', category: 'Feed', amount_kobo: 300 }), expense({ date: '2026-01-06', category: 'labour ', amount_kobo: 50 }),
      expense({ date: '2026-01-07', category: 'Labour', amount_kobo: 50 }), expense({ date: '2026-01-08', category: 'Diesel', amount_kobo: 100 }),
      expense({ date: '2026-02-08', category: 'Diesel', amount_kobo: 999 }), expense({ date: '2026-01-08', category: 'Diesel', amount_kobo: 7, deleted_at: 'x' }),
    ], '2026-01-01', '2026-01-31');
    expect(rows.map((r) => [r.key, r.kobo, r.share])).toEqual([
      ['feed', 300, 0.6], ['labour', 100, 0.2], ['diesel', 100, 0.2], ['health', 0, 0], ['other', 0, 0],
    ]);
    expect(rows[1]?.label).toBe('Labour');
  });
  it('always lists feed, health, labour and other, with no share when nothing is spent', () => {
    expect(expenseBreakdown([], '2026-01-01', '2026-01-31').map((r) => [r.label, r.kobo, r.share])).toEqual([['Feed', 0, 0], ['Health', 0, 0], ['Labour', 0, 0], ['Other', 0, 0]]);
  });
  it('counts an expense with a blank category as Other', () => {
    expect(expenseBreakdown([expense({ date: '2026-01-05', category: ' ', amount_kobo: 5 })], '2026-01-01', '2026-01-31')[0]).toMatchObject({ key: 'other', label: 'Other', kobo: 5 });
  });
});
