import { describe, expect, it } from 'vitest';
import { buildDemoRecords } from '../data/demo';
import { openBook } from './analytics';
import { addDays } from './dates';
import { payback, paybackBasis } from './payback';
import type { Expense, FarmRecords, Flock, Sale } from './types';

const base = { farm_id: 'f', created_by: null, created_at: '', updated_at: '', deleted_at: null };
const flock: Flock = {
  ...base, id: 'a', name: 'A', breed: '', source: null, house: null, acquired_on: '2026-01-01', age_at_acquisition_days: 150,
  quantity: 200, status: 'active', closed_on: null, notes: null,
};
let n = 0;
const cost = (kobo: number, x: Partial<Expense> = {}): Expense => ({
  ...base, id: `c${n++}`, date: '2026-01-01', category: 'Labour', amount_kobo: kobo, vendor: null, description: null, flock_id: null, source_table: null, source_id: null, ...x,
});
const sale = (kobo: number, crates: number, date: string): Sale => ({
  ...base, id: `s${n++}`, date, category: 'eggs', description: null, quantity: crates, amount_kobo: kobo, customer_id: null, flock_id: null,
});
const days = Array.from({ length: 28 }, (_, i) => addDays('2026-01-01', i));
const today = '2026-01-28';

/** Four weeks: 150 good eggs a day (35 crates a week), 20 kg a day at ₦500, ₦28,000 of wages. */
const farm = (x: Partial<FarmRecords> = {}): FarmRecords => ({
  flocks: [flock], mortality_logs: [], health_events: [], schedule_items: [], customers: [], payments: [], bird_sales: [],
  egg_logs: days.map((date) => ({ ...base, id: `e${date}`, date, flock_id: 'a', collected: 152, broken: 2, dirty: 0 })),
  feed_purchases: [{ ...base, id: 'p', date: '2026-01-01', feed_type: 'Layers', supplier: null, quantity_kg: 1000 }],
  feed_usage: days.map((date) => ({ ...base, id: `u${date}`, date, flock_id: 'a', feed_type: 'Layers', quantity_kg: 20 })),
  expenses: [
    cost(80_000_000, { category: 'Birds', source_table: 'flock', source_id: 'a', flock_id: 'a' }),
    cost(50_000_000, { category: 'Feed', source_table: 'feed_purchase', source_id: 'p' }),
    cost(2_800_000),
  ],
  sales: [sale(10_000_000, 20, today)],
  ...x,
});
const basis = (records: FarmRecords, daily = {}) => paybackBasis(openBook(records, { today, crateSize: 30 }), daily)!;

describe('paybackBasis', () => {
  it('adds up what is still to recover without counting feed in store twice', () => {
    // 1,000 kg bought, 560 eaten, so 440 kg at ₦500 is still in store.
    expect(basis(farm())).toMatchObject({
      spentKobo: 132_800_000, salesKobo: 10_000_000, feedInStoreKobo: 22_000_000, toRecoverKobo: 100_800_000,
      weeklyFeedKobo: 7_000_000, weeklyRunningKobo: 700_000, weeklyCostKobo: 7_700_000, cratesPerWeek: 35, priceKobo: 500_000,
    });
  });
  it('still charges for feed that is eaten but never logged, when a daily figure is set', () => {
    const quiet = farm({ feed_usage: [] });
    expect(basis(quiet).weeklyFeedKobo).toBe(0);
    expect(basis(quiet).notes.join()).toMatch(/feed/i);
    const planned = basis(quiet, { Layers: { kg: 20, since: '2026-01-01' } });
    expect(planned).toMatchObject({ weeklyFeedKobo: 7_000_000, notes: [] });
    // 27 days eaten, today still to come: 460 kg left.
    expect(planned.feedInStoreKobo).toBe(23_000_000);
  });
  it('needs two weeks of records', () => {
    expect(paybackBasis(openBook(farm({ egg_logs: [], feed_usage: [] }), { today, crateSize: 30 }))).toBeNull();
  });
  it('gives sensible figures for the demo farm', () => {
    const now = new Date('2026-12-21T10:00:00Z');
    const demo = paybackBasis(openBook(buildDemoRecords('f', now), { today: '2026-12-21', crateSize: 30 }))!;
    expect(demo.toRecoverKobo).toBeGreaterThan(0);
    expect(demo.cratesPerWeek).toBeGreaterThan(100);
  });
});

describe('payback', () => {
  const b = basis(farm());
  it('says how long a price takes to recover the money, and what follows', () => {
    // 35 × ₦5,000 − ₦77,000 = ₦98,000 a week. ₦1,008,000 takes 10.3 weeks.
    expect(payback(b, 500_000, 35)).toEqual({ profitPerCrateKobo: 280_000, weeklyProfitKobo: 9_800_000, costPerCrateKobo: 220_000, weeks: 11, doneOn: '2026-04-15' });
  });
  it('never recovers at or below cost', () => {
    expect(payback(b, 220_000, 35)).toMatchObject({ weeklyProfitKobo: 0, weeks: null, doneOn: null });
    expect(payback(b, 200_000, 35)).toMatchObject({ profitPerCrateKobo: -20_000, weeks: null });
  });
  it('is done when sales have already covered everything', () => {
    expect(payback({ ...b, toRecoverKobo: -5 }, 500_000, 35)).toMatchObject({ weeks: 0, doneOn: today });
  });
  it('gives no date for a payback too far off to mean anything, and nothing for empty fields', () => {
    expect(payback(b, 220_001, 35)?.doneOn).toBeNull();
    expect(payback(b, 0, 35)).toBeNull();
    expect(payback(b, 500_000, 0)).toBeNull();
    expect(payback(b, NaN, 35)).toBeNull();
  });
});
