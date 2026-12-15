// Everything here is derived from log records. Nothing is stored, so counts
// cannot drift and two people logging offline both count once they sync.
import { addDays, daysBetween, inRange, lastNDays } from './dates';
import type {
  Day,
  EggLog,
  Expense,
  FarmRecords,
  FeedPurchase,
  FeedUsage,
  Flock,
  MortalityLog,
  Payment,
  Sale,
} from './types';

const alive = <T extends { deleted_at: string | null }>(rows: T[]): T[] => rows.filter((r) => !r.deleted_at);
const sum = <T>(rows: T[], pick: (r: T) => number): number => rows.reduce((total, r) => total + pick(r), 0);

export function birdsAlive(
  flock: Pick<Flock, 'id' | 'quantity'>,
  mortality: MortalityLog[],
  sales: Pick<Sale, 'flock_id' | 'category' | 'quantity' | 'deleted_at'>[],
): number {
  const dead = sum(alive(mortality).filter((m) => m.flock_id === flock.id), (m) => m.quantity);
  const sold = sum(alive(sales).filter((s) => s.flock_id === flock.id && s.category === 'birds'), (s) => s.quantity);
  return Math.max(0, flock.quantity - dead - sold);
}

export function flockAgeDays(flock: Pick<Flock, 'acquired_on' | 'age_at_acquisition_days'>, on: Day): number {
  return flock.age_at_acquisition_days + Math.max(0, daysBetween(flock.acquired_on, on));
}

export function mortalityRate(flock: Pick<Flock, 'id' | 'quantity'>, mortality: MortalityLog[]): number {
  if (flock.quantity <= 0) return 0;
  return sum(alive(mortality).filter((m) => m.flock_id === flock.id), (m) => m.quantity) / flock.quantity;
}

export function goodEggs(log: Pick<EggLog, 'collected' | 'broken' | 'dirty'>): number {
  return Math.max(0, log.collected - log.broken - log.dirty);
}

/** Birds alive at the end of a past day, used for a fair laying rate. */
function birdsAliveOn(
  flock: Flock,
  on: Day,
  mortality: MortalityLog[],
  sales: Pick<Sale, 'flock_id' | 'category' | 'quantity' | 'deleted_at' | 'date'>[],
): number {
  return birdsAlive(
    flock,
    mortality.filter((m) => m.date <= on),
    sales.filter((s) => s.date <= on),
  );
}

/** Eggs laid per bird alive over the window, as a fraction. Null with no logs. */
export function layingRate(
  flock: Flock,
  eggs: EggLog[],
  mortality: MortalityLog[],
  sales: Pick<Sale, 'flock_id' | 'category' | 'quantity' | 'deleted_at' | 'date'>[],
  endDay: Day,
  days = 7,
): number | null {
  const window = lastNDays(endDay, days);
  const logs = alive(eggs).filter((e) => e.flock_id === flock.id);
  let eggsLaid = 0;
  let birdDays = 0;
  for (const day of window) {
    const dayLogs = logs.filter((l) => l.date === day);
    if (dayLogs.length === 0) continue;
    eggsLaid += sum(dayLogs, (l) => l.collected);
    birdDays += birdsAliveOn(flock, day, mortality, sales);
  }
  return birdDays === 0 ? null : eggsLaid / birdDays;
}

export interface FeedStock {
  feedType: string;
  purchasedKg: number;
  usedKg: number;
  stockKg: number;
  /** Average daily use over the last 14 days. */
  dailyUseKg: number;
  /** Null when there is no recent use to project from. */
  daysLeft: number | null;
}

export function feedStock(purchases: FeedPurchase[], usage: FeedUsage[], endDay: Day): FeedStock[] {
  const types = new Set([...alive(purchases).map((p) => p.feed_type), ...alive(usage).map((u) => u.feed_type)]);
  const from = addDays(endDay, -13);
  return [...types].sort().map((feedType) => {
    const purchasedKg = sum(alive(purchases).filter((p) => p.feed_type === feedType), (p) => p.quantity_kg);
    const typeUsage = alive(usage).filter((u) => u.feed_type === feedType);
    const usedKg = sum(typeUsage, (u) => u.quantity_kg);
    const recent = sum(typeUsage.filter((u) => inRange(u.date, from, endDay)), (u) => u.quantity_kg);
    const dailyUseKg = recent / 14;
    const stockKg = Math.round((purchasedKg - usedKg) * 100) / 100;
    return {
      feedType,
      purchasedKg,
      usedKg,
      stockKg,
      dailyUseKg,
      daysLeft: dailyUseKg > 0 ? Math.max(0, Math.floor(stockKg / dailyUseKg)) : null,
    };
  });
}

/** Weighted average purchase price per kg, from each purchase's linked expense. */
export function feedCostPerKg(purchases: FeedPurchase[], expenses: Expense[]): Map<string, number> {
  const costs = new Map<string, { kobo: number; kg: number }>();
  const live = alive(expenses);
  for (const purchase of alive(purchases)) {
    const expense = live.find((e) => e.source_table === 'feed_purchase' && e.source_id === purchase.id);
    const entry = costs.get(purchase.feed_type) ?? { kobo: 0, kg: 0 };
    if (expense) {
      entry.kobo += expense.amount_kobo;
      entry.kg += purchase.quantity_kg;
    }
    costs.set(purchase.feed_type, entry);
  }
  return new Map([...costs].map(([type, c]) => [type, c.kg > 0 ? c.kobo / c.kg : 0]));
}

/**
 * What each feed log cost, by usage ID. Feed is used oldest first, at the price
 * paid for that delivery, so a price rise reaches the figures when the dearer
 * feed is eaten. Deliveries with no recorded cost take the average price, and
 * feed used beyond what was bought carries on at the last price.
 */
export function feedUseCost(purchases: FeedPurchase[], usage: FeedUsage[], expenses: Expense[]): Map<string, number> {
  const average = feedCostPerKg(purchases, expenses);
  const paid = new Map(alive(expenses).filter((e) => e.source_table === 'feed_purchase').map((e) => [e.source_id, e.amount_kobo]));
  const oldestFirst = <T extends { date: Day; id: string }>(rows: T[]) => [...rows].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const stock = new Map<string, { left: number; perKg: number }[]>();
  for (const p of oldestFirst(alive(purchases))) {
    if (p.quantity_kg <= 0) continue;
    const kobo = paid.get(p.id);
    const batches = stock.get(p.feed_type) ?? [];
    batches.push({ left: p.quantity_kg, perKg: kobo === undefined ? average.get(p.feed_type) ?? 0 : kobo / p.quantity_kg });
    stock.set(p.feed_type, batches);
  }
  const costs = new Map<string, number>();
  for (const u of oldestFirst(alive(usage))) {
    const batches = stock.get(u.feed_type) ?? [];
    let need = u.quantity_kg;
    let kobo = 0;
    while (need > 0 && batches[0]) {
      const batch = batches[0];
      // The last delivery never runs out, so its price covers any shortfall.
      const take = batches.length === 1 ? need : Math.min(need, batch.left);
      kobo += take * batch.perKg;
      batch.left -= take;
      need -= take;
      if (batch.left <= 0 && batches.length > 1) batches.shift();
    }
    costs.set(u.id, kobo);
  }
  return costs;
}

export function salePaid(sale: Pick<Sale, 'id'>, payments: Payment[]): number {
  return sum(alive(payments).filter((p) => p.sale_id === sale.id), (p) => p.amount_kobo);
}

export function saleBalance(sale: Pick<Sale, 'id' | 'amount_kobo'>, payments: Payment[]): number {
  return Math.max(0, sale.amount_kobo - salePaid(sale, payments));
}

export interface ProfitAndLoss {
  revenueKobo: number;
  expensesKobo: number;
  profitKobo: number;
  /** Charged but not yet paid. Counted in revenue, listed separately for cash. */
  owedKobo: number;
  revenueByCategory: Record<string, number>;
  expensesByCategory: Record<string, number>;
}

/** Accrual P&L. A credit sale counts as revenue on the day it is made. */
export function profitAndLoss(
  records: Pick<FarmRecords, 'sales' | 'expenses' | 'payments'>,
  from: Day,
  to: Day,
): ProfitAndLoss {
  const sales = alive(records.sales).filter((s) => inRange(s.date, from, to));
  const expenses = alive(records.expenses).filter((e) => inRange(e.date, from, to));
  const revenueByCategory: Record<string, number> = {};
  const expensesByCategory: Record<string, number> = {};
  for (const s of sales) revenueByCategory[s.category] = (revenueByCategory[s.category] ?? 0) + s.amount_kobo;
  for (const e of expenses) expensesByCategory[e.category] = (expensesByCategory[e.category] ?? 0) + e.amount_kobo;
  const revenueKobo = sum(sales, (s) => s.amount_kobo);
  const expensesKobo = sum(expenses, (e) => e.amount_kobo);
  return {
    revenueKobo,
    expensesKobo,
    profitKobo: revenueKobo - expensesKobo,
    owedKobo: sum(sales, (s) => saleBalance(s, records.payments)),
    revenueByCategory,
    expensesByCategory,
  };
}

export interface FlockPnl {
  purchaseKobo: number;
  feedKobo: number;
  healthKobo: number;
  otherKobo: number;
  totalCostKobo: number;
  revenueKobo: number;
  profitKobo: number;
  costPerBirdKobo: number;
  eggsCollected: number;
  feedKg: number;
}

/**
 * Per-flock profit. Feed purchases belong to the whole farm, so a flock is
 * charged for the feed it actually ate at the average price of that feed type.
 * That is why feed_purchase expenses are excluded from the direct costs here.
 */
export function flockPnl(flock: Flock, records: FarmRecords): FlockPnl {
  const expenses = alive(records.expenses).filter((e) => e.flock_id === flock.id);
  const bySource = (source: Expense['source_table']) =>
    sum(expenses.filter((e) => e.source_table === source), (e) => e.amount_kobo);
  const purchaseKobo = bySource('flock');
  const healthKobo = bySource('health_event');
  const otherKobo = bySource(null);

  const prices = feedCostPerKg(records.feed_purchases, records.expenses);
  const usage = alive(records.feed_usage).filter((u) => u.flock_id === flock.id);
  const feedKobo = Math.round(sum(usage, (u) => u.quantity_kg * (prices.get(u.feed_type) ?? 0)));

  const revenueKobo = sum(alive(records.sales).filter((s) => s.flock_id === flock.id), (s) => s.amount_kobo);
  const totalCostKobo = purchaseKobo + feedKobo + healthKobo + otherKobo;
  return {
    purchaseKobo,
    feedKobo,
    healthKobo,
    otherKobo,
    totalCostKobo,
    revenueKobo,
    profitKobo: revenueKobo - totalCostKobo,
    costPerBirdKobo: flock.quantity > 0 ? Math.round(totalCostKobo / flock.quantity) : 0,
    eggsCollected: sum(alive(records.egg_logs).filter((e) => e.flock_id === flock.id), (e) => e.collected),
    feedKg: sum(usage, (u) => u.quantity_kg),
  };
}

export function eggsCrates(eggs: number, crateSize: number): { crates: number; loose: number } {
  const size = Math.max(1, crateSize);
  return { crates: Math.floor(eggs / size), loose: eggs % size };
}

export interface EggStore {
  /** Eggs collected, less broken ones and those sold. Dirty eggs are still sellable, so they count. */
  eggs: number;
  /** Age in days of the oldest eggs still in store, selling oldest first. Null when the store is empty. */
  oldestDays: number | null;
  /** Eggs sold beyond what was logged: a sign of missed egg logs. */
  unlogged: number;
}

/**
 * Eggs on hand. Sales are in crates, so they are converted to eggs at the
 * farm's crate size, and they use up the oldest eggs first.
 */
export function eggStore(records: Pick<FarmRecords, 'egg_logs' | 'sales'>, crateSize: number, on: Day): EggStore {
  const size = Math.max(1, crateSize);
  const batches = alive(records.egg_logs)
    .filter((l) => l.date <= on)
    .map((l) => ({ date: l.date, eggs: Math.max(0, l.collected - l.broken) }))
    .sort((a, b) => a.date.localeCompare(b.date));
  let sold = Math.round(sum(alive(records.sales).filter((s) => s.category === 'eggs' && s.date <= on), (s) => s.quantity) * size);
  let eggs = 0;
  let oldest: Day | null = null;
  for (const batch of batches) {
    const used = Math.min(sold, batch.eggs);
    sold -= used;
    const left = batch.eggs - used;
    if (left > 0) {
      eggs += left;
      oldest ??= batch.date;
    }
  }
  return { eggs, oldestDays: oldest === null ? null : daysBetween(oldest, on), unlogged: sold };
}

export interface MortalitySpike {
  /** Deaths over the last three days, today included. */
  recent: number;
  /** Deaths a normal three days would bring, from the four weeks before. */
  usual: number;
  /** Birds alive at the start of the three days. */
  birds: number;
}

/**
 * Deaths well above a flock's own normal rate: the first sign of disease or
 * heat stress. Needs at least 3 deaths, more than three times the usual
 * number, and more than 0.3% of the flock, so one unlucky day doesn't alarm.
 */
export function mortalitySpike(
  flock: Flock,
  records: Pick<FarmRecords, 'mortality_logs' | 'sales'>,
  on: Day,
): MortalitySpike | null {
  const deaths = alive(records.mortality_logs).filter((m) => m.flock_id === flock.id);
  const start = addDays(on, -2);
  const recent = sum(deaths.filter((m) => inRange(m.date, start, on)), (m) => m.quantity);
  if (recent < 3) return null;
  // Only the days the flock was on the farm count towards its normal rate.
  const baselineFrom = [addDays(start, -28), flock.acquired_on].sort()[1] as Day;
  const baselineDays = Math.max(0, daysBetween(baselineFrom, start));
  const before = sum(deaths.filter((m) => m.date >= baselineFrom && m.date < start), (m) => m.quantity);
  const usual = baselineDays > 0 ? (before / baselineDays) * 3 : 0;
  const birds = birdsAlive(flock, deaths.filter((m) => m.date < start), alive(records.sales).filter((s) => s.date < start));
  if (recent <= usual * 3 || recent <= birds * 0.003) return null;
  return { recent, usual, birds };
}

export interface CrateEconomics {
  /** Sellable crates laid in the period (collected less broken). */
  cratesLaid: number;
  /** Feed eaten by laying flocks plus running costs, excluding the cost of buying birds. */
  costKobo: number;
  costPerCrateKobo: number | null;
  cratesSold: number;
  pricePerCrateKobo: number | null;
  marginPerCrateKobo: number | null;
}

/**
 * What a crate of eggs costs to produce and what it sells for. Flocks that
 * never laid (broilers, young pullets) are left out, with their feed and costs,
 * so they don't make eggs look dearer. Feed counts what was eaten, at the
 * price paid for it, rather than what happened to be bought in the period.
 */
export function crateEconomics(
  records: FarmRecords, from: Day, to: Day, crateSize: number,
  feedCost = feedUseCost(records.feed_purchases, records.feed_usage, records.expenses),
): CrateEconomics {
  const size = Math.max(1, crateSize);
  const logs = alive(records.egg_logs);
  const layers = new Set(logs.map((l) => l.flock_id));
  const eggs = sum(logs.filter((l) => inRange(l.date, from, to)), (l) => Math.max(0, l.collected - l.broken));
  const feedKobo = sum(
    alive(records.feed_usage).filter((u) => layers.has(u.flock_id) && inRange(u.date, from, to)),
    (u) => feedCost.get(u.id) ?? 0,
  );
  const otherKobo = sum(
    alive(records.expenses).filter((e) =>
      inRange(e.date, from, to)
      && e.source_table !== 'feed_purchase'
      && e.source_table !== 'flock'
      && (e.flock_id === null || layers.has(e.flock_id))),
    (e) => e.amount_kobo,
  );
  const eggSales = alive(records.sales).filter((s) => s.category === 'eggs' && inRange(s.date, from, to));
  const cratesSold = sum(eggSales, (s) => s.quantity);
  const cratesLaid = eggs / size;
  const costKobo = Math.round(feedKobo + otherKobo);
  const costPerCrateKobo = cratesLaid > 0 ? Math.round(costKobo / cratesLaid) : null;
  const pricePerCrateKobo = cratesSold > 0 ? Math.round(sum(eggSales, (s) => s.amount_kobo) / cratesSold) : null;
  return {
    cratesLaid,
    costKobo,
    costPerCrateKobo,
    cratesSold,
    pricePerCrateKobo,
    marginPerCrateKobo: costPerCrateKobo !== null && pricePerCrateKobo !== null ? pricePerCrateKobo - costPerCrateKobo : null,
  };
}
