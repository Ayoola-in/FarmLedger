// How long a price per crate takes to earn back what the farm has cost so far.
import { isRunningCost, latestFeedPrice, type Book } from './analytics';
import { addDays, daysBetween, inRange } from './dates';
import { feedStock } from './metrics';
import type { DailyFeed, Day } from './types';

const sum = <T>(rows: T[], pick: (r: T) => number): number => rows.reduce((total, r) => total + pick(r), 0);

export const MIN_PAYBACK_DAYS = 14;
/** Ten years. Past this a date says nothing useful. */
const MAX_WEEKS = 520;

export interface PaybackBasis {
  today: Day;
  /** Every expense so far, birds and feed included. */
  spentKobo: number;
  /** Every sale so far, whether or not it has been paid. */
  salesKobo: number;
  /** Feed bought but not eaten. It will be charged as it is eaten, so it isn't counted as lost yet. */
  feedInStoreKobo: number;
  /** Zero or less once sales have covered everything. */
  toRecoverKobo: number;
  weeklyFeedKobo: number;
  weeklyRunningKobo: number;
  weeklyCostKobo: number;
  /** Sellable crates laid in a week lately, and the average price they fetched. Null when not known. */
  cratesPerWeek: number | null;
  priceKobo: number | null;
  notes: string[];
}

/** Needs a book for the whole farm, because feed stock and wages are shared. Null without two weeks of records. */
export function paybackBasis(book: Book, daily: DailyFeed = {}): PaybackBasis | null {
  const { today, farm } = book;
  const history = book.firstDay ? daysBetween(book.firstDay, today) + 1 : 0;
  if (history < MIN_PAYBACK_DAYS) return null;
  const notes: string[] = [];

  const paid = new Map(farm.expenses.filter((e) => e.source_table === 'feed_purchase').map((e) => [e.source_id, e.amount_kobo]));
  let feedInStoreKobo = 0;
  let dailyFeedKobo = 0;
  const unpriced: string[] = [];
  for (const stock of feedStock(farm.feed_purchases, farm.feed_usage, today, daily)) {
    const usage = farm.feed_usage.filter((u) => u.feed_type === stock.feedType && u.date <= today);
    if (stock.stockKg > 0) {
      const bought = sum(farm.feed_purchases.filter((p) => p.feed_type === stock.feedType), (p) => paid.get(p.id) ?? 0);
      const left = Math.max(0, bought - sum(usage, (u) => book.feedCost.get(u.id) ?? 0));
      feedInStoreKobo += left * (Math.max(0, stock.estimatedKg) / stock.stockKg);
    }
    let kg = stock.dailyUseKg;
    const first = usage.map((u) => u.date).sort()[0];
    if (!stock.planned && first) {
      const window = Math.min(14, daysBetween(first, today) + 1);
      kg = sum(usage.filter((u) => u.date > addDays(today, -window)), (u) => u.quantity_kg) / window;
    }
    if (kg <= 0) continue;
    const perKg = latestFeedPrice(book, stock.feedType);
    if (perKg === null) unpriced.push(stock.feedType);
    else dailyFeedKobo += kg * perKg;
  }
  if (unpriced.length > 0) notes.push(`${unpriced.join(' and ')} has no recorded price, so its cost is left out.`);
  else if (dailyFeedKobo === 0) notes.push('No recent feed use is recorded, so costs look lower than they are. Log feed used, or set daily feed on the Feed page.');

  const window = Math.min(90, history);
  const running = farm.expenses.filter((e) => isRunningCost(e) && inRange(e.date, addDays(today, 1 - window), today));
  const weeklyFeedKobo = Math.round(dailyFeedKobo * 7);
  const weeklyRunningKobo = Math.round((sum(running, (e) => e.amount_kobo) / window) * 7);

  let eggsPerDay = 0;
  for (const flock of book.flocks) {
    if (flock.status !== 'active') continue;
    const logged = (book.days.get(flock.id) ?? []).filter((r) => r.collected !== null && r.date > addDays(today, -14));
    if (logged.length > 0) eggsPerDay += sum(logged, (r) => Math.max(0, (r.collected ?? 0) - r.broken)) / logged.length;
  }
  const eggSales = farm.sales.filter((s) => s.category === 'eggs' && inRange(s.date, addDays(today, -29), today));
  const crates = sum(eggSales, (s) => s.quantity);

  const spentKobo = sum(farm.expenses, (e) => e.amount_kobo);
  const salesKobo = sum(farm.sales, (s) => s.amount_kobo);
  feedInStoreKobo = Math.round(feedInStoreKobo);
  return {
    today, spentKobo, salesKobo, feedInStoreKobo, toRecoverKobo: spentKobo - salesKobo - feedInStoreKobo,
    weeklyFeedKobo, weeklyRunningKobo, weeklyCostKobo: weeklyFeedKobo + weeklyRunningKobo,
    cratesPerWeek: eggsPerDay > 0 ? (eggsPerDay * 7) / book.crateSize : null,
    priceKobo: crates > 0 ? Math.round(sum(eggSales, (s) => s.amount_kobo) / crates) : null,
    notes,
  };
}

export interface Payback {
  profitPerCrateKobo: number;
  weeklyProfitKobo: number;
  /** Selling at this price only covers the week's costs. */
  costPerCrateKobo: number;
  /** Null when this price never earns the money back. */
  weeks: number | null;
  /** Null when it never does, or not within ten years. */
  doneOn: Day | null;
}

/** Costs stay the same whatever is sold, because the birds eat and staff are paid either way. */
export function payback(basis: PaybackBasis, priceKobo: number, cratesPerWeek: number): Payback | null {
  if (!(priceKobo > 0) || !(cratesPerWeek > 0)) return null;
  const costPerCrate = basis.weeklyCostKobo / cratesPerWeek;
  const weeklyProfitKobo = Math.round(priceKobo * cratesPerWeek - basis.weeklyCostKobo);
  const weeks = basis.toRecoverKobo <= 0 ? 0 : weeklyProfitKobo > 0 ? Math.ceil(basis.toRecoverKobo / weeklyProfitKobo) : null;
  return {
    profitPerCrateKobo: Math.round(priceKobo - costPerCrate),
    weeklyProfitKobo,
    costPerCrateKobo: Math.round(costPerCrate),
    weeks,
    doneOn: weeks !== null && weeks <= MAX_WEEKS ? addDays(basis.today, weeks * 7) : null,
  };
}
