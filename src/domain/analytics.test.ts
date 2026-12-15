import { describe, expect, it } from 'vitest';
import { buildDemoRecords } from '../data/demo';
import {
  customerStats, dataGaps, flockStats, forecast, hasComparison, insights, layingCurve, openBook, operating,
  previousPeriod, profitBridge, receivables, trend, whatIf,
} from './analytics';
import { addDays } from './dates';
import { crateEconomics, feedUseCost } from './metrics';
import type { Customer, EggLog, Expense, FarmRecords, FeedPurchase, FeedUsage, Flock, MortalityLog, Payment, Sale } from './types';

const base = { farm_id: 'f', created_by: null, created_at: '', updated_at: '', deleted_at: null };
let n = 0;
const id = () => `id${String(n++).padStart(5, '0')}`;
const flock = (x: Partial<Flock> = {}): Flock => ({
  ...base, id: 'a', name: 'A', breed: 'Isa Brown', source: null, house: null, acquired_on: '2026-01-01',
  age_at_acquisition_days: 140, quantity: 100, status: 'active', closed_on: null, notes: null, ...x,
});
const egg = (date: string, collected: number, x: Partial<EggLog> = {}): EggLog => ({ ...base, id: id(), date, flock_id: 'a', collected, broken: 0, dirty: 0, ...x });
const death = (date: string, quantity: number, x: Partial<MortalityLog> = {}): MortalityLog => ({ ...base, id: id(), date, flock_id: 'a', quantity, cause: null, ...x });
const use = (date: string, kg: number, x: Partial<FeedUsage> = {}): FeedUsage => ({ ...base, id: id(), date, flock_id: 'a', feed_type: 'Layers', quantity_kg: kg, ...x });
const sale = (date: string, crates: number, kobo: number, x: Partial<Sale> = {}): Sale => ({
  ...base, id: id(), date, category: 'eggs', description: null, quantity: crates, amount_kobo: kobo, customer_id: null, flock_id: 'a', ...x,
});
const cost = (date: string, category: string, kobo: number, x: Partial<Expense> = {}): Expense => ({
  ...base, id: id(), date, category, amount_kobo: kobo, vendor: null, description: null, flock_id: null, source_table: null, source_id: null, ...x,
});
const pay = (sale_id: string, date: string, kobo: number): Payment => ({ ...base, id: id(), date, sale_id, amount_kobo: kobo });
const buy = (date: string, kg: number, perKg: number | null): { feed_purchases: FeedPurchase[]; expenses: Expense[] } => {
  const p: FeedPurchase = { ...base, id: id(), date, feed_type: 'Layers', supplier: null, quantity_kg: kg };
  return { feed_purchases: [p], expenses: perKg === null ? [] : [cost(date, 'Feed', kg * perKg, { source_table: 'feed_purchase', source_id: p.id })] };
};
const empty: FarmRecords = {
  flocks: [], egg_logs: [], mortality_logs: [], feed_purchases: [], feed_usage: [], health_events: [],
  schedule_items: [], customers: [], sales: [], payments: [], expenses: [], bird_sales: [],
};
const join = (...parts: Partial<FarmRecords>[]): FarmRecords => {
  const out = structuredClone(empty);
  for (const part of parts) for (const [k, rows] of Object.entries(part)) (out[k as keyof FarmRecords] as unknown[]).push(...rows);
  return out;
};
const open = (records: FarmRecords, today: string, flockId: string | null = null) => openBook(records, { today, crateSize: 30, flockId });

describe('feedUseCost', () => {
  it('uses the oldest feed first, at the price paid for it', () => {
    const r = join(buy('2026-01-01', 100, 500), buy('2026-01-05', 100, 800), { feed_usage: [use('2026-01-10', 60), use('2026-01-11', 60)] });
    const costs = feedUseCost(r.feed_purchases, r.feed_usage, r.expenses);
    expect(r.feed_usage.map((u) => costs.get(u.id))).toEqual([30_000, 40 * 500 + 20 * 800]);
  });
  it('carries on at the last known price when more is used than was bought', () => {
    const r = join(buy('2026-01-01', 10, 500), { feed_usage: [use('2026-01-02', 30)] });
    expect(feedUseCost(r.feed_purchases, r.feed_usage, r.expenses).get(r.feed_usage[0]!.id)).toBe(15_000);
  });
  it('prices feed with no recorded cost at the average, or nothing when no price is known', () => {
    const r = join(buy('2026-01-01', 10, null), buy('2026-01-02', 10, 600), { feed_usage: [use('2026-01-03', 10)] });
    expect(feedUseCost(r.feed_purchases, r.feed_usage, r.expenses).get(r.feed_usage[0]!.id)).toBe(6_000);
    expect(feedUseCost([], r.feed_usage, []).get(r.feed_usage[0]!.id)).toBe(0);
  });
});

describe('operating profit and what moved it', () => {
  const records = join(
    { flocks: [flock(), flock({ id: 'b', name: 'B' })] },
    buy('2026-01-01', 100, 500), buy('2026-01-02', 900, 700),
    {
      feed_usage: [use('2026-01-05', 100), use('2026-01-15', 120)],
      sales: [
        sale('2026-01-05', 10, 400_000), sale('2026-01-15', 12, 540_000),
        sale('2026-01-16', 5, 90_000, { category: 'birds', flock_id: 'b' }), sale('2026-01-16', 5, 999_999, { deleted_at: 'x' }),
      ],
      expenses: [cost('2026-01-06', 'Labour', 20_000), cost('2026-01-16', 'Labour', 35_000), cost('2026-01-16', 'Birds', 5_000_000, { source_table: 'flock', source_id: 'a', flock_id: 'a' })],
    },
  );
  const book = open(records, '2026-01-20');
  const before = operating(book, '2026-01-01', '2026-01-10');
  const now = operating(book, '2026-01-11', '2026-01-20');
  it('charges feed eaten and running costs, but not feed or birds bought', () => {
    expect(before).toMatchObject({ revenueKobo: 400_000, feedKobo: 50_000, runningKobo: 20_000, profitKobo: 330_000 });
    expect(now).toMatchObject({ revenueKobo: 630_000, feedKobo: 84_000, runningKobo: 35_000, profitKobo: 511_000 });
  });
  it('splits the change into causes that add up exactly', () => {
    const steps = profitBridge(now, before);
    expect(Object.fromEntries(steps.map((s) => [s.id, s.kobo]))).toEqual({
      'egg-volume': 80_000, 'egg-price': 60_000, 'sale-birds': 90_000, 'feed-kg': -10_000, 'feed-price': -24_000, 'cost-Labour': -15_000,
    });
    expect(steps.reduce((t, s) => t + s.kobo, 0)).toBe(now.profitKobo - before.profitKobo);
  });
  it('leaves out other flocks and farm-wide costs when one flock is chosen', () => {
    expect(operating(open(records, '2026-01-20', 'a'), '2026-01-11', '2026-01-20')).toMatchObject({ revenueKobo: 540_000, feedKobo: 84_000, runningKobo: 0 });
  });
  it('only compares when records cover the whole earlier period', () => {
    expect(previousPeriod('2026-01-11', '2026-01-20')).toEqual(['2026-01-01', '2026-01-10']);
    expect(hasComparison(book, '2026-01-15', '2026-01-20')).toBe(true);
    expect(hasComparison(book, '2026-01-11', '2026-01-20')).toBe(false);
  });
  it('works out profit under other prices and laying', () => {
    expect(whatIf(now, { feedPct: 0, eggPct: 0, layPct: 0 })).toBe(now.profitKobo);
    expect(whatIf(now, { feedPct: 10, eggPct: 0, layPct: 0 })).toBe(now.profitKobo - 8_400);
    expect(whatIf(now, { feedPct: 0, eggPct: 10, layPct: -10 })).toBe(now.profitKobo + Math.round(540_000 * (1.1 * 0.9 - 1)));
  });
});

describe('flock figures', () => {
  it('uses the birds alive each day and the days that were logged', () => {
    const book = open(join({
      flocks: [flock()], egg_logs: [egg('2026-01-10', 90, { broken: 30 }), egg('2026-01-12', 40)],
      mortality_logs: [death('2026-01-11', 20)], feed_usage: [use('2026-01-10', 10), use('2026-01-12', 10)],
    }), '2026-01-12');
    const s = flockStats(book, book.flocks[0]!, '2026-01-10', '2026-01-12')!;
    expect(s.layingRate).toBeCloseTo(130 / 180);
    expect(s.mortality).toBeCloseTo(0.2);
    expect(s.brokenRate).toBeCloseTo(30 / 130);
    expect(s.feedKgPerCrate).toBeCloseTo(6);
    expect(s.feedGrams).toBeCloseTo(20_000 / 180);
    expect(s).toMatchObject({ birds: 80, deaths: 20 });
  });
  it('stops a closed flock on the day it closed', () => {
    const book = open(join({ flocks: [flock({ status: 'closed', closed_on: '2026-01-05' })], egg_logs: [egg('2026-01-04', 50)] }), '2026-03-01');
    expect(book.days.get('a')!.at(-1)!.date).toBe('2026-01-05');
    expect(flockStats(book, book.flocks[0]!, '2026-02-01', '2026-03-01')).toBeNull();
  });
  it('lines flocks up by age, leaving gaps where nothing was logged', () => {
    const book = open(join({
      flocks: [flock(), flock({ id: 'b', name: 'B', age_at_acquisition_days: 154 })],
      egg_logs: [egg('2026-01-01', 50), egg('2026-01-15', 80), egg('2026-01-01', 70, { flock_id: 'b' })],
    }), '2026-01-15');
    const curve = layingCurve(book);
    expect(curve.weeks).toEqual([20, 21, 22]);
    expect(curve.series.map((s) => s.values)).toEqual([[0.5, null, 0.8], [null, null, 0.7]]);
  });
});

describe('customers and money owed', () => {
  const customers: Customer[] = [{ ...base, id: 'c1', name: 'Ada', phone: null }, { ...base, id: 'c2', name: 'Bola', phone: null }];
  const s1 = sale('2026-01-01', 10, 100_000, { customer_id: 'c1' });
  const s2 = sale('2026-01-20', 5, 60_000, { customer_id: 'c2' });
  const s3 = sale('2026-01-28', 5, 40_000);
  const book = open(join({ flocks: [flock()], customers, sales: [s1, s2, s3], payments: [pay(s1.id, '2026-01-01', 25_000), pay(s1.id, '2026-01-09', 25_000), pay(s3.id, '2026-01-28', 40_000)] }), '2026-01-31');
  it('ranks customers with price, share and how long they take to pay', () => {
    const rows = customerStats(book, '2026-01-01', '2026-01-31');
    expect(rows.map((r) => r.name)).toEqual(['Ada', 'Bola', 'No customer named']);
    expect(rows[0]).toMatchObject({ share: 0.5, cratePriceKobo: 10_000, owedKobo: 50_000, daysToPay: 4 });
    expect(rows[1]).toMatchObject({ owedKobo: 60_000, daysToPay: null });
  });
  it('counts money as overdue after 14 days', () => {
    const r = receivables(book);
    expect(r).toMatchObject({ totalKobo: 110_000, overdueKobo: 50_000 });
    expect(r.overdue).toEqual([{ id: 'c1', name: 'Ada', owedKobo: 50_000, oldestDays: 30 }]);
    expect(r.buckets.map((b) => b.kobo)).toEqual([60_000, 50_000, 0, 0]);
  });
});

describe('forecast', () => {
  const today = '2026-03-01';
  const logs = (days: number, eggs = 60) => Array.from({ length: days }, (_, i) => egg(addDays(today, -days + i), eggs));
  it('waits for two weeks of egg logs', () => {
    const f = forecast(open(join({ flocks: [flock()], egg_logs: logs(13) }), today));
    expect(f.eggs).toBeNull();
    expect(f.notes.join(' ')).toContain('A needs 14 days of egg logs');
  });
  it('carries on at the recent rate, inside a range', () => {
    const f = forecast(open(join({ flocks: [flock()], egg_logs: logs(28) }), today));
    expect(f.eggs!.expected).toBe(1800);
    expect(f.eggs!.low).toBe(1710);
    expect(f.eggs!.high).toBe(1890);
    expect(f.eggs!.daily).toHaveLength(30);
  });
  it('widens the range to include a sudden drop', () => {
    const dropped = logs(28).map((l, i) => (i >= 25 ? { ...l, collected: 40 } : l));
    const day = forecast(open(join({ flocks: [flock()], egg_logs: dropped }), today)).eggs!.daily[0]!;
    expect(day.low).toBeLessThanOrEqual(40.001);
    expect(day.high).toBeGreaterThan(day.expected);
  });
  it('works out feed to buy and the cash left', () => {
    const usage = Array.from({ length: 28 }, (_, i) => use(addDays(today, -27 + i), 10));
    const f = forecast(open(join(
      { flocks: [flock()], egg_logs: logs(28), feed_usage: usage, sales: [sale('2026-02-20', 10, 400_000)], expenses: [cost('2026-02-10', 'Labour', 28_000)] },
      buy('2026-01-02', 380, 500),
    ), today));
    expect(f.feed).toEqual([{ type: 'Layers', needKg: 300, stockKg: 100, buyKg: 200, buyKobo: 100_000 }]);
    expect(f.cash!.salesKobo.expected).toBe(60 * 40_000);
    expect(f.cash!.runningKobo).toBe(Math.round((28_000 / 29) * 30));
    expect(f.cash!.netKobo.expected).toBe(2_400_000 - 100_000 - f.cash!.runningKobo);
  });
  it('leaves cash out for a single flock, which has no feed store of its own', () => {
    expect(forecast(open(join({ flocks: [flock()], egg_logs: logs(28), sales: [sale('2026-02-20', 10, 400_000)] }), today, 'a')).cash).toBeNull();
  });
});

describe('whole farm', () => {
  it('copes with a farm that has no records', () => {
    const book = open(empty, '2026-01-31');
    expect(operating(book, '2026-01-01', '2026-01-31').profitKobo).toBe(0);
    expect(trend(book, '2026-01-01', '2026-01-31')).toEqual([]);
    expect(insights(book, '2026-01-01', '2026-01-31')).toEqual([]);
    expect(dataGaps(book, '2026-01-01', '2026-01-31')).toEqual([]);
    expect(layingCurve(book)).toEqual({ weeks: [], series: [] });
    expect(forecast(book)).toMatchObject({ eggs: null, feed: [], cash: null });
  });
  it('points out missing logs that would skew the figures', () => {
    const book = open(join({ flocks: [flock()], egg_logs: [egg('2026-01-01', 50), egg('2026-01-10', 50)] }, buy('2026-01-02', 100, 500)), '2026-01-11');
    const gaps = dataGaps(book, '2026-01-01', '2026-01-11').join(' ');
    expect(gaps).toContain('2 of 10 days');
    expect(gaps).toContain('No feed use is logged');
  });
  it('agrees with the crate cost in Reports and finds something to say about the demo', () => {
    const now = new Date('2026-12-15T12:00:00Z');
    const records = buildDemoRecords('demo', now);
    const book = open(records, '2026-12-15');
    const weeks = trend(book, '2026-11-16', '2026-12-15');
    const last = weeks.at(-1)!;
    expect(last.crate).toEqual(crateEconomics(records, last.from, last.to, 30));
    const found = insights(book, '2026-11-16', '2026-12-15');
    expect(found.length).toBeGreaterThan(1);
    expect(found.length).toBeLessThanOrEqual(6);
    expect(JSON.stringify(found)).not.toMatch(/NaN|Infinity|undefined/);
  });
});
