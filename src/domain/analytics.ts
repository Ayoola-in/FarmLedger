// Business analytics. Everything is worked out on the device from the same
// records as the other screens, so it works offline and can be checked by hand.
//
// Profit here is operating profit: sales, less feed eaten at the price paid for
// it, less running costs. Buying birds is left out, and a bulk feed delivery
// counts as it is eaten, so one big purchase doesn't make a good month look bad.
import { addDays, daysBetween, formatDayShort, inRange, startOfMonth } from './dates';
import { crateEconomics, feedStock, feedUseCost, flockAgeDays, saleBalance, type CrateEconomics } from './metrics';
import { formatMoney } from './money';
import type { Day, Expense, FarmRecords, Flock, Payment, Sale } from './types';

const sum = <T>(rows: T[], pick: (r: T) => number): number => rows.reduce((total, r) => total + pick(r), 0);
const mean = (values: number[]): number => sum(values, (v) => v) / values.length;

/** Unpaid for longer than this counts as overdue. Sales carry no due date of their own. */
export const OVERDUE_DAYS = 14;
export const FORECAST_DAYS = 30;

/** One flock on one day. `collected` is null when no eggs were logged, which is not the same as none laid. */
export interface DayRow {
  date: Day;
  birds: number;
  collected: number | null;
  broken: number;
  deaths: number;
  feedKg: number;
  feedKobo: number;
}

/** Live records for the farm or one flock, with the slow parts worked out once. */
export interface Book {
  today: Day;
  crateSize: number;
  flockId: string | null;
  flocks: Flock[];
  records: FarmRecords;
  /** The whole farm, for things a flock shares: the feed store and egg prices. */
  farm: FarmRecords;
  feedCost: Map<string, number>;
  days: Map<string, DayRow[]>;
  /** First day with a sale, egg log or feed log. */
  firstDay: Day | null;
}

export function openBook(all: FarmRecords, options: { today: Day; crateSize: number; flockId?: string | null }): Book {
  const { today } = options;
  const flockId = options.flockId ?? null;
  const farm = Object.fromEntries(
    Object.entries(all).map(([table, rows]) => [table, (rows as { deleted_at: string | null }[]).filter((r) => !r.deleted_at)]),
  ) as unknown as FarmRecords;
  const own = <T extends { flock_id: string | null }>(rows: T[]) => (flockId ? rows.filter((r) => r.flock_id === flockId) : rows);
  const sales = own(farm.sales);
  const saleIds = new Set(sales.map((s) => s.id));
  const records: FarmRecords = {
    ...farm,
    flocks: flockId ? farm.flocks.filter((f) => f.id === flockId) : farm.flocks,
    egg_logs: own(farm.egg_logs),
    mortality_logs: own(farm.mortality_logs),
    feed_usage: own(farm.feed_usage),
    health_events: own(farm.health_events),
    expenses: own(farm.expenses),
    sales,
    payments: farm.payments.filter((p) => saleIds.has(p.sale_id)),
  };
  const feedCost = feedUseCost(farm.feed_purchases, farm.feed_usage, farm.expenses);
  const logged = [...records.sales, ...records.egg_logs, ...records.feed_usage].map((r) => r.date).sort();
  return {
    today, crateSize: Math.max(1, options.crateSize), flockId, flocks: records.flocks, records, farm, feedCost,
    days: new Map(records.flocks.map((f) => [f.id, flockDays(f, records, feedCost, today)])),
    firstDay: logged[0] ?? null,
  };
}

function flockDays(flock: Flock, records: FarmRecords, feedCost: Map<string, number>, today: Day): DayRow[] {
  const blank = () => ({ collected: null as number | null, broken: 0, deaths: 0, sold: 0, feedKg: 0, feedKobo: 0 });
  const byDay = new Map<Day, ReturnType<typeof blank>>();
  const on = (day: Day) => {
    const row = byDay.get(day) ?? blank();
    byDay.set(day, row);
    return row;
  };
  for (const e of records.egg_logs) {
    if (e.flock_id !== flock.id) continue;
    const d = on(e.date);
    d.collected = (d.collected ?? 0) + e.collected;
    d.broken += e.broken;
  }
  for (const m of records.mortality_logs) if (m.flock_id === flock.id) on(m.date).deaths += m.quantity;
  for (const s of records.sales) if (s.flock_id === flock.id && s.category === 'birds') on(s.date).sold += s.quantity;
  for (const u of records.feed_usage) {
    if (u.flock_id !== flock.id) continue;
    const d = on(u.date);
    d.feedKg += u.quantity_kg;
    d.feedKobo += feedCost.get(u.id) ?? 0;
  }

  const loggedDays = [...byDay.keys()].sort();
  const start = [flock.acquired_on, ...loggedDays.slice(0, 1)].sort()[0] as Day;
  // A closed flock ends when it closed, or at its last log if that came later.
  const closed = flock.status === 'closed' && flock.closed_on ? [flock.closed_on, ...loggedDays.slice(-1)].sort().at(-1) as Day : today;
  const end = closed < today ? closed : today;
  const rows: DayRow[] = [];
  let birds = flock.quantity;
  for (let date = start; date <= end; date = addDays(date, 1)) {
    const d = byDay.get(date) ?? blank();
    birds = Math.max(0, birds - d.deaths - d.sold);
    rows.push({ date, birds, collected: d.collected, broken: d.broken, deaths: d.deaths, feedKg: d.feedKg, feedKobo: d.feedKobo });
  }
  return rows;
}

// ---------------------------------------------------------------- periods

/** The same number of days, ending the day before. */
export function previousPeriod(from: Day, to: Day): [Day, Day] {
  return [addDays(from, -daysBetween(from, to) - 1), addDays(from, -1)];
}

/** False when records start part way through the earlier period, which would make growth look better than it was. */
export function hasComparison(book: Book, from: Day, to: Day): boolean {
  return book.firstDay !== null && book.firstDay <= previousPeriod(from, to)[0];
}

// ---------------------------------------------------------------- profit

const SALE_LABELS: Record<string, string> = { eggs: 'Egg sales', birds: 'Bird sales', manure: 'Manure sales', other: 'Other sales' };

export interface Operating {
  revenueKobo: number;
  eggKobo: number;
  crates: number;
  otherSales: Record<string, number>;
  feedKobo: number;
  feed: Record<string, { kg: number; kobo: number }>;
  runningKobo: number;
  running: Record<string, number>;
  profitKobo: number;
}

/** Feed deliveries count when eaten, and buying birds is an investment, so neither is a running cost. */
export const isRunningCost = (e: Expense) => e.source_table !== 'feed_purchase' && e.source_table !== 'flock';

export function operating(book: Book, from: Day, to: Day): Operating {
  const sales = book.records.sales.filter((s) => inRange(s.date, from, to));
  const eggSales = sales.filter((s) => s.category === 'eggs');
  const otherSales: Record<string, number> = {};
  for (const s of sales) if (s.category !== 'eggs') otherSales[s.category] = (otherSales[s.category] ?? 0) + s.amount_kobo;
  const feed: Operating['feed'] = {};
  for (const u of book.records.feed_usage) {
    if (!inRange(u.date, from, to)) continue;
    const entry = (feed[u.feed_type] ??= { kg: 0, kobo: 0 });
    entry.kg += u.quantity_kg;
    entry.kobo += book.feedCost.get(u.id) ?? 0;
  }
  const running: Record<string, number> = {};
  for (const e of book.records.expenses) {
    if (isRunningCost(e) && inRange(e.date, from, to)) running[e.category] = (running[e.category] ?? 0) + e.amount_kobo;
  }
  const revenueKobo = sum(sales, (s) => s.amount_kobo);
  const feedKobo = Math.round(sum(Object.values(feed), (f) => f.kobo));
  const runningKobo = sum(Object.values(running), (v) => v);
  return {
    revenueKobo, eggKobo: sum(eggSales, (s) => s.amount_kobo), crates: sum(eggSales, (s) => s.quantity), otherSales,
    feedKobo, feed, runningKobo, running, profitKobo: revenueKobo - feedKobo - runningKobo,
  };
}

export interface BridgeStep { id: string; label: string; kobo: number }

/**
 * Why profit changed. Quantity effects use the old price and price effects the
 * new quantity, so the steps always add up to the whole change.
 */
export function profitBridge(now: Operating, before: Operating): BridgeStep[] {
  const steps: BridgeStep[] = [];
  const add = (id: string, label: string, kobo: number) => { if (kobo !== 0) steps.push({ id, label, kobo }); };
  const price = (kobo: number, quantity: number, fallback: number) => (quantity > 0 ? kobo / quantity : fallback);

  const newPrice = price(now.eggKobo, now.crates, 0);
  const oldPrice = price(before.eggKobo, before.crates, newPrice);
  const volume = Math.round((now.crates - before.crates) * oldPrice);
  const eggPrice = now.eggKobo - before.eggKobo - volume;
  add('egg-volume', volume >= 0 ? 'More crates sold' : 'Fewer crates sold', volume);
  add('egg-price', eggPrice >= 0 ? 'Higher egg price' : 'Lower egg price', eggPrice);
  for (const c of new Set([...Object.keys(now.otherSales), ...Object.keys(before.otherSales)])) {
    add(`sale-${c}`, SALE_LABELS[c] ?? c, (now.otherSales[c] ?? 0) - (before.otherSales[c] ?? 0));
  }

  let quantity = 0;
  for (const type of new Set([...Object.keys(now.feed), ...Object.keys(before.feed)])) {
    const a = before.feed[type] ?? { kg: 0, kobo: 0 };
    const b = now.feed[type] ?? { kg: 0, kobo: 0 };
    quantity += (b.kg - a.kg) * price(a.kobo, a.kg, price(b.kobo, b.kg, 0));
  }
  quantity = Math.round(quantity);
  const feedPrice = now.feedKobo - before.feedKobo - quantity;
  add('feed-kg', quantity >= 0 ? 'More feed eaten' : 'Less feed eaten', -quantity);
  add('feed-price', feedPrice >= 0 ? 'Dearer feed' : 'Cheaper feed', -feedPrice);
  for (const c of new Set([...Object.keys(now.running), ...Object.keys(before.running)])) {
    add(`cost-${c}`, `${c} costs`, (before.running[c] ?? 0) - (now.running[c] ?? 0));
  }
  return steps.sort((x, y) => Math.abs(y.kobo) - Math.abs(x.kobo));
}

export interface TrendPoint { from: Day; to: Day; label: string; operating: Operating; crate: CrateEconomics }

const monthFormat = new Intl.DateTimeFormat('en-NG', { month: 'short', year: '2-digit', timeZone: 'UTC' });

/** Whole weeks ending on the last day, or calendar months for long periods. Short periods still get eight weeks of context. */
export function trend(book: Book, from: Day, to: Day): TrendPoint[] {
  const first = book.firstDay;
  if (first === null) return [];
  const spans: { from: Day; to: Day; label: string }[] = [];
  const length = daysBetween(from, to) + 1;
  if (length <= 100) {
    for (let i = Math.max(8, Math.floor(length / 7)) - 1; i >= 0; i--) {
      const end = addDays(to, -7 * i);
      spans.push({ from: addDays(end, -6), to: end, label: formatDayShort(addDays(end, -6)) });
    }
  } else {
    for (let start = startOfMonth(from); start <= to; start = startOfMonth(addDays(start, 32))) {
      const end = addDays(startOfMonth(addDays(start, 32)), -1);
      spans.push({ from: start, to: end < to ? end : to, label: monthFormat.format(new Date(`${start}T00:00:00Z`)) });
    }
  }
  return spans.filter((s) => s.to >= first).map((s) => ({
    ...s, operating: operating(book, s.from, s.to), crate: crateEconomics(book.records, s.from, s.to, book.crateSize, book.feedCost),
  }));
}

// ---------------------------------------------------------------- production

export interface FlockStats {
  flock: Flock;
  birds: number;
  ageDays: number;
  /** Eggs per bird per day, over the days that were logged. */
  layingRate: number | null;
  feedGrams: number | null;
  feedKgPerCrate: number | null;
  deaths: number;
  /** Deaths as a share of the birds at the start of the period. */
  mortality: number;
  collected: number;
  broken: number;
  brokenRate: number | null;
  /** Value of eggs at the farm's selling price, less feed, per bird. */
  marginPerBirdKobo: number | null;
}

export function flockStats(book: Book, flock: Flock, from: Day, to: Day): FlockStats | null {
  const rows = (book.days.get(flock.id) ?? []).filter((r) => inRange(r.date, from, to));
  const last = rows.at(-1);
  if (!last) return null;
  const eggDays = rows.filter((r) => r.collected !== null);
  const feedDays = rows.filter((r) => r.feedKg > 0);
  const collected = sum(eggDays, (r) => r.collected ?? 0);
  const broken = sum(eggDays, (r) => r.broken);
  const sellable = Math.max(0, collected - broken);
  const birdDays = sum(eggDays, (r) => r.birds);
  // Some farms log feed once a week rather than daily. Then a log covers the
  // days around it, so total feed is spread over every day instead.
  const spread = feedDays.length < rows.length / 2;
  const feedKg = sum(rows, (r) => r.feedKg);
  const feedBirdDays = sum(spread ? rows : feedDays, (r) => r.birds);
  const both = spread ? rows : rows.filter((r) => r.feedKg > 0 && r.collected !== null);
  const eggsWithFeed = sum(both, (r) => Math.max(0, (r.collected ?? 0) - r.broken));
  const deaths = sum(rows, (r) => r.deaths);
  const startBirds = (rows[0]?.birds ?? 0) + (rows[0]?.deaths ?? 0);
  const price = cratePrice(book, from, to);
  const averageBirds = mean(rows.map((r) => r.birds));
  return {
    flock, birds: last.birds, ageDays: flockAgeDays(flock, last.date),
    layingRate: birdDays > 0 ? collected / birdDays : null,
    feedGrams: feedKg > 0 && feedBirdDays > 0 ? (feedKg * 1000) / feedBirdDays : null,
    feedKgPerCrate: feedKg > 0 && eggsWithFeed > 0 ? sum(both, (r) => r.feedKg) / (eggsWithFeed / book.crateSize) : null,
    deaths, mortality: startBirds > 0 ? deaths / startBirds : 0,
    collected, broken, brokenRate: collected > 0 ? broken / collected : null,
    marginPerBirdKobo: price !== null && sellable > 0 && averageBirds > 0
      ? Math.round(((sellable / book.crateSize) * price - sum(rows, (r) => r.feedKobo)) / averageBirds)
      : null,
  };
}

/** Average price of a crate across the whole farm, so it exists even when sales aren't linked to a flock. */
function cratePrice(book: Book, from: Day, to: Day): number | null {
  const sales = book.farm.sales.filter((s) => s.category === 'eggs' && inRange(s.date, from, to));
  const crates = sum(sales, (s) => s.quantity);
  return crates > 0 ? sum(sales, (s) => s.amount_kobo) / crates : null;
}

/** Weekly laying rate by age, so flocks of different ages can be compared fairly. */
export function layingCurve(book: Book): { weeks: number[]; series: { flock: Flock; values: (number | null)[] }[] } {
  const curves = book.flocks.map((flock) => {
    const weeks = new Map<number, { eggs: number; birds: number }>();
    for (const row of book.days.get(flock.id) ?? []) {
      if (row.collected === null || row.birds === 0) continue;
      const week = Math.floor(flockAgeDays(flock, row.date) / 7);
      const entry = weeks.get(week) ?? { eggs: 0, birds: 0 };
      weeks.set(week, { eggs: entry.eggs + row.collected, birds: entry.birds + row.birds });
    }
    return { flock, weeks };
  }).filter((c) => c.weeks.size > 0);
  const seen = curves.flatMap((c) => [...c.weeks.keys()]);
  if (seen.length === 0) return { weeks: [], series: [] };
  const first = Math.min(...seen);
  const weeks = Array.from({ length: Math.max(...seen) - first + 1 }, (_, i) => first + i);
  return {
    weeks,
    series: curves.map((c) => ({
      flock: c.flock,
      values: weeks.map((w) => {
        const entry = c.weeks.get(w);
        return entry ? entry.eggs / entry.birds : null;
      }),
    })),
  };
}

// ---------------------------------------------------------------- customers

export interface CustomerStats {
  id: string | null;
  name: string;
  revenueKobo: number;
  share: number;
  crates: number;
  cratePriceKobo: number | null;
  /** Everything still owed, whenever it was sold. */
  owedKobo: number;
  /** Average wait for the money that has come in, weighted by amount. */
  daysToPay: number | null;
}

const NO_CUSTOMER = 'No customer named';

interface Balance { sale: Sale; customerId: string | null; owedKobo: number; payments: Payment[] }

/** Payments grouped once, so a long sales list doesn't search every payment for every sale. */
function balances(book: Book, names: Map<string, string>): Balance[] {
  const bySale = new Map<string, Payment[]>();
  for (const p of book.records.payments) {
    const list = bySale.get(p.sale_id);
    if (list) list.push(p); else bySale.set(p.sale_id, [p]);
  }
  return book.records.sales.map((sale) => {
    const payments = bySale.get(sale.id) ?? [];
    return {
      sale, payments, owedKobo: saleBalance(sale, payments),
      customerId: sale.customer_id && names.has(sale.customer_id) ? sale.customer_id : null,
    };
  });
}

const customerNames = (book: Book) => new Map(book.farm.customers.map((c) => [c.id, c.name]));

export function customerStats(book: Book, from: Day, to: Day): CustomerStats[] {
  const names = customerNames(book);
  const groups = new Map<string | null, Balance[]>();
  for (const row of balances(book, names)) {
    const group = groups.get(row.customerId);
    if (group) group.push(row); else groups.set(row.customerId, [row]);
  }
  const all = [...groups].map(([id, rows]) => {
    const inPeriod = rows.filter((r) => inRange(r.sale.date, from, to));
    const eggs = inPeriod.filter((r) => r.sale.category === 'eggs');
    const crates = sum(eggs, (r) => r.sale.quantity);
    const paid = inPeriod.flatMap((r) => r.payments.map((p) => ({ kobo: p.amount_kobo, days: Math.max(0, daysBetween(r.sale.date, p.date)) })));
    const paidKobo = sum(paid, (p) => p.kobo);
    return {
      id, name: (id && names.get(id)) || NO_CUSTOMER, crates,
      revenueKobo: sum(inPeriod, (r) => r.sale.amount_kobo),
      cratePriceKobo: crates > 0 ? Math.round(sum(eggs, (r) => r.sale.amount_kobo) / crates) : null,
      owedKobo: sum(rows, (r) => r.owedKobo),
      daysToPay: paidKobo > 0 ? sum(paid, (p) => p.kobo * p.days) / paidKobo : null,
    };
  }).filter((c) => c.revenueKobo > 0);
  const total = sum(all, (c) => c.revenueKobo);
  return all.map((c) => ({ ...c, share: c.revenueKobo / total })).sort((a, b) => b.revenueKobo - a.revenueKobo);
}

export interface Receivables {
  totalKobo: number;
  overdueKobo: number;
  buckets: { label: string; kobo: number }[];
  overdue: { id: string | null; name: string; owedKobo: number; oldestDays: number }[];
}

/** Money owed today, by how long it has been waiting. */
export function receivables(book: Book): Receivables {
  const names = customerNames(book);
  const limits = [OVERDUE_DAYS, 30, 60, Infinity];
  const buckets = ['Up to 14 days', '15 to 30 days', '31 to 60 days', 'Over 60 days'].map((label) => ({ label, kobo: 0 }));
  const overdue = new Map<string | null, Receivables['overdue'][number]>();
  for (const { sale, owedKobo, customerId: id } of balances(book, names)) {
    if (owedKobo <= 0) continue;
    const age = daysBetween(sale.date, book.today);
    const bucket = buckets[limits.findIndex((limit) => age <= limit)];
    if (bucket) bucket.kobo += owedKobo;
    if (age <= OVERDUE_DAYS) continue;
    const row = overdue.get(id) ?? { id, name: (id && names.get(id)) || NO_CUSTOMER, owedKobo: 0, oldestDays: 0 };
    overdue.set(id, { ...row, owedKobo: row.owedKobo + owedKobo, oldestDays: Math.max(row.oldestDays, age) });
  }
  const late = [...overdue.values()].sort((a, b) => b.owedKobo - a.owedKobo);
  return { totalKobo: sum(buckets, (b) => b.kobo), overdueKobo: sum(late, (r) => r.owedKobo), buckets, overdue: late };
}

// ---------------------------------------------------------------- forecast

export interface Range { low: number; expected: number; high: number }
export interface Forecast {
  eggs: (Range & { daily: ({ date: Day } & Range)[] }) | null;
  feed: { type: string; needKg: number; stockKg: number; buyKg: number; buyKobo: number | null }[];
  cash: { salesKobo: Range; cratePriceKobo: number; feedKobo: number; runningKobo: number; netKobo: Range } | null;
  /** What the figures leave out, and what's still needed to forecast. */
  notes: string[];
}

const MIN_LOGGED_DAYS = 14;

/**
 * The next 30 days if things carry on as they are: each flock keeps laying at
 * its rate over the last 14 logged days, less its usual deaths. The range comes
 * from how much the flock's own weekly rate has moved lately, always reaches its
 * rate over the last three logged days, and is never narrower than 5%. It doesn't foresee illness, or birds coming into or out of lay.
 */
export function forecast(book: Book, days = FORECAST_DAYS): Forecast {
  const { today } = book;
  const notes: string[] = [];
  const daily = Array.from({ length: days }, (_, i) => ({ date: addDays(today, i + 1), low: 0, expected: 0, high: 0 }));
  const sellable: Range = { low: 0, expected: 0, high: 0 };
  let forecasting = false;

  for (const flock of book.flocks) {
    if (flock.status !== 'active') continue;
    const rows = book.days.get(flock.id) ?? [];
    const birds = rows.at(-1)?.birds ?? 0;
    if (birds === 0) continue;
    const logged = rows.filter((r) => r.collected !== null && r.birds > 0);
    if (logged.length === 0) {
      notes.push(`${flock.name} has no egg logs, so its eggs aren’t counted.`);
      continue;
    }
    const recent = logged.filter((r) => r.date > addDays(today, -29)).slice(-MIN_LOGGED_DAYS);
    if (recent.length < MIN_LOGGED_DAYS) {
      notes.push(`${flock.name} needs ${MIN_LOGGED_DAYS} days of egg logs in the last four weeks. It has ${recent.length}.`);
      continue;
    }
    forecasting = true;
    const rateOf = (group: DayRow[]) => sum(group, (r) => r.collected ?? 0) / sum(group, (r) => r.birds);
    const rate = rateOf(recent);
    const history = logged.slice(-56);
    const weekly: number[] = [];
    for (let i = history.length; i >= 7; i -= 7) weekly.push(rateOf(history.slice(i - 7, i)));
    const average = mean(weekly);
    const deviation = average > 0 ? Math.sqrt(mean(weekly.map((w) => (w - average) ** 2))) / average : 0;
    const spread = Math.min(0.4, Math.max(0.05, 1.28 * deviation));
    // A sudden drop may be the new normal, so the range has to include it.
    const drift = rate > 0 ? rateOf(recent.slice(-3)) / rate - 1 : 0;
    const down = Math.min(1, Math.max(spread, -drift));
    const up = Math.max(spread, drift);
    const lately = rows.slice(-28);
    const dailyLoss = sum(lately, (r) => r.deaths) / Math.max(1, sum(lately, (r) => r.birds));
    const laid = sum(recent, (r) => r.collected ?? 0);
    const keep = laid > 0 ? Math.max(0, 1 - sum(recent, (r) => r.broken) / laid) : 1;
    daily.forEach((d, i) => {
      const alive = birds * (1 - dailyLoss) ** (i + 1);
      const expected = alive * rate;
      const low = expected * (1 - down);
      // A hen can't lay much more than an egg a day, however good the trend.
      const high = Math.max(expected, Math.min(alive, expected * (1 + up)));
      d.low += low;
      d.expected += expected;
      d.high += high;
      sellable.low += low * keep;
      sellable.expected += expected * keep;
      sellable.high += high * keep;
    });
  }
  const total = (key: keyof Range) => Math.round(sum(daily, (d) => d[key]));
  const eggs = forecasting ? { low: total('low'), expected: total('expected'), high: total('high'), daily } : null;

  const feed = feedNeeds(book, days, notes);
  return { eggs, feed, cash: eggs ? cashFlow(book, days, sellable, feed, notes) : null, notes };
}

function feedNeeds(book: Book, days: number, notes: string[]): Forecast['feed'] {
  const { today } = book;
  const stock = new Map(feedStock(book.farm.feed_purchases, book.farm.feed_usage, today).map((s) => [s.feedType, s.stockKg]));
  const feed: Forecast['feed'] = [];
  for (const type of [...new Set(book.records.feed_usage.map((u) => u.feed_type))].sort()) {
    const usage = book.records.feed_usage.filter((u) => u.feed_type === type && u.date <= today);
    const used = sum(usage.filter((u) => u.date >= addDays(today, -13)), (u) => u.quantity_kg);
    const first = usage.map((u) => u.date).sort()[0];
    if (!first || used <= 0) continue;
    const window = Math.min(14, daysBetween(first, today) + 1);
    if (window < 7) {
      notes.push(`${type} needs a week of feed logs before its use can be projected.`);
      continue;
    }
    const needKg = Math.round((used / window) * days);
    const stockKg = Math.max(0, stock.get(type) ?? 0);
    const buyKg = Math.max(0, Math.round(needKg - stockKg));
    const perKg = latestFeedPrice(book, type);
    feed.push({ type, needKg, stockKg, buyKg, buyKobo: perKg === null ? null : Math.round(buyKg * perKg) });
  }
  return feed;
}

function cashFlow(book: Book, days: number, sellable: Range, feed: Forecast['feed'], notes: string[]): Forecast['cash'] {
  const { today } = book;
  if (book.flockId) {
    notes.push('Cash needs the whole farm, because feed stock and wages are shared between flocks.');
    return null;
  }
  const price = cratePrice(book, addDays(today, -29), today);
  if (price === null) {
    notes.push('Cash needs at least one egg sale in the last 30 days.');
    return null;
  }
  const history = book.firstDay ? Math.min(90, daysBetween(book.firstDay, today) + 1) : 0;
  if (history < 28) {
    notes.push('Cash needs four weeks of records.');
    return null;
  }
  const value = (eggs: number) => Math.round((eggs / book.crateSize) * price);
  const salesKobo = { low: value(sellable.low), expected: value(sellable.expected), high: value(sellable.high) };
  const feedKobo = sum(feed, (f) => f.buyKobo ?? 0);
  const recent = book.records.expenses.filter((e) => isRunningCost(e) && inRange(e.date, addDays(today, 1 - history), today));
  const runningKobo = Math.round((sum(recent, (e) => e.amount_kobo) / history) * days);
  if (feed.some((f) => f.buyKg > 0 && f.buyKobo === null)) notes.push('Some feed has no recorded price, so its cost isn’t in the cash figure.');
  const net = (kobo: number) => kobo - feedKobo - runningKobo;
  return {
    salesKobo, cratePriceKobo: Math.round(price), feedKobo, runningKobo,
    netKobo: { low: net(salesKobo.low), expected: net(salesKobo.expected), high: net(salesKobo.high) },
  };
}

export function latestFeedPrice(book: Book, type: string): number | null {
  const paid = new Map(book.farm.expenses.filter((e) => e.source_table === 'feed_purchase').map((e) => [e.source_id, e.amount_kobo]));
  const last = book.farm.feed_purchases
    .filter((p) => p.feed_type === type && p.quantity_kg > 0 && paid.has(p.id))
    .sort((a, b) => a.date.localeCompare(b.date))
    .at(-1);
  return last ? (paid.get(last.id) ?? 0) / last.quantity_kg : null;
}

// ---------------------------------------------------------------- what if

export interface Scenario { feedPct: number; eggPct: number; layPct: number }

/** Operating profit had prices or laying been different, with everything else the same and every extra egg sold. */
export function whatIf(now: Operating, { feedPct, eggPct, layPct }: Scenario): number {
  const eggs = now.eggKobo * ((1 + eggPct / 100) * (1 + layPct / 100) - 1);
  const feed = now.feedKobo * (feedPct / 100);
  return now.profitKobo + Math.round(eggs - feed);
}

// ---------------------------------------------------------------- insights

export interface Insight {
  id: string;
  tone: 'good' | 'bad' | 'info';
  title: string;
  detail: string;
  /** Size of the effect, for ranking. */
  kobo: number;
  to?: string;
}

const naira = (kobo: number) => formatMoney(Math.round(Math.abs(kobo) / 100) * 100);
const pct = (fraction: number, digits = 0) => `${(fraction * 100).toFixed(digits)}%`;

/** `good` is whether the step raised profit. */
function causeTitle(step: BridgeStep): string {
  const amount = naira(step.kobo);
  const good = step.kobo > 0;
  switch (step.id) {
    case 'egg-volume': return good ? `Selling more crates added ${amount}` : `Selling fewer crates cost you ${amount}`;
    case 'egg-price': return good ? `A higher egg price added ${amount}` : `A lower egg price cost you ${amount}`;
    case 'feed-kg': return good ? `Using less feed saved ${amount}` : `Using more feed cost you ${amount}`;
    case 'feed-price': return good ? `Cheaper feed saved ${amount}` : `Dearer feed cost you ${amount}`;
    default:
      return step.id.startsWith('sale-')
        ? `${step.label} ${good ? 'rose' : 'fell'} by ${amount}`
        : `${step.label} ${good ? 'fell' : 'rose'} by ${amount}`;
  }
}

function causeDetail(id: string, now: Operating, before: Operating): string {
  const kg = (o: Operating) => sum(Object.values(o.feed), (f) => f.kg);
  const count = (n: number) => Math.round(n).toLocaleString();
  const each = (kobo: number, quantity: number) => (quantity > 0 ? naira(kobo / quantity) : 'nothing');
  switch (id) {
    case 'egg-volume': return `${count(now.crates)} crates sold, against ${count(before.crates)} in the period before.`;
    case 'egg-price': return `A crate averaged ${each(now.eggKobo, now.crates)}, against ${each(before.eggKobo, before.crates)}.`;
    case 'feed-kg': return `${count(kg(now))} kg eaten, against ${count(kg(before))} kg.`;
    case 'feed-price': return `Feed averaged ${each(now.feedKobo, kg(now))} a kg, against ${each(before.feedKobo, kg(before))}.`;
    default: return 'Compared with the period before.';
  }
}

/** The flock behind most of a rise in feed, when there's more than one it could be. */
function hungriest(book: Book, now: [Day, Day], before: [Day, Day]): string | null {
  const kg = (flock: Flock, [from, to]: [Day, Day]) => sum((book.days.get(flock.id) ?? []).filter((r) => inRange(r.date, from, to)), (r) => r.feedKg);
  const rises = book.flocks.map((flock) => ({ name: flock.name, kg: kg(flock, now) - kg(flock, before) })).sort((a, b) => b.kg - a.kg);
  const top = rises[0];
  return top && rises.length > 1 && top.kg > sum(rises, (r) => r.kg) / 2 ? top.name : null;
}

/** The handful of things most worth knowing about the period, biggest naira effect first. */
export function insights(book: Book, from: Day, to: Day): Insight[] {
  const found: Insight[] = [];
  const now = operating(book, from, to);
  const [beforeFrom, beforeTo] = previousPeriod(from, to);
  const compare = hasComparison(book, from, to);
  const price = cratePrice(book, from, to);
  const eggValue = (eggs: number) => (price === null ? 0 : (eggs / book.crateSize) * price);
  const worthSaying = Math.max(100_000, now.revenueKobo * 0.01);

  if (compare) {
    const before = operating(book, beforeFrom, beforeTo);
    for (const step of profitBridge(now, before).filter((s) => Math.abs(s.kobo) >= worthSaying).slice(0, 3)) {
      const eater = step.id === 'feed-kg' && step.kobo < 0 ? hungriest(book, [from, to], [beforeFrom, beforeTo]) : null;
      found.push({
        id: step.id, tone: step.kobo > 0 ? 'good' : 'bad', kobo: Math.abs(step.kobo),
        title: causeTitle(step), detail: causeDetail(step.id, now, before) + (eater ? ` ${eater} accounts for most of the rise.` : ''),
      });
    }
  }

  const crate = crateEconomics(book.records, from, to, book.crateSize, book.feedCost);
  if (crate.marginPerCrateKobo !== null && crate.marginPerCrateKobo < 0) {
    found.push({
      id: 'crate-loss', tone: 'bad', kobo: Math.abs(crate.marginPerCrateKobo) * crate.cratesSold,
      title: `You lose ${naira(crate.marginPerCrateKobo)} on every crate`,
      detail: `A crate costs ${naira(crate.costPerCrateKobo ?? 0)} to produce and sells for ${naira(crate.pricePerCrateKobo ?? 0)}.`,
    });
  }

  for (const flock of book.flocks) {
    const link = `/app/flocks/${flock.id}`;
    // Compare the last week with the weeks before it: a drop hidden in a long average is found too late.
    const recent = flockStats(book, flock, addDays(to, -6), to);
    const earlier = flockStats(book, flock, addDays(to, -34), addDays(to, -7));
    if (recent?.layingRate != null && earlier?.layingRate != null && earlier.layingRate - recent.layingRate >= 0.03) {
      const lost = eggValue((earlier.layingRate - recent.layingRate) * recent.birds * 30);
      found.push({
        id: `laying-${flock.id}`, tone: 'bad', kobo: lost, to: link,
        title: `${flock.name} is laying less`,
        detail: `${pct(recent.layingRate)} in the last 7 days, against ${pct(earlier.layingRate)} in the four weeks before.${lost > 0 ? ` If it lasts a month, that’s about ${naira(lost)} of eggs.` : ''}`,
      });
    }
    const stats = flockStats(book, flock, from, to);
    if (!stats) continue;
    const prior = compare ? flockStats(book, flock, beforeFrom, beforeTo) : null;
    if (prior && stats.deaths >= 5 && stats.mortality > prior.mortality * 1.5) {
      found.push({
        id: `deaths-${flock.id}`, tone: 'bad', kobo: 0, to: link,
        title: `More deaths in ${flock.name}`,
        detail: `${stats.deaths} birds (${pct(stats.mortality, 1)}), against ${prior.deaths} in the period before.`,
      });
    }
    if (prior?.feedGrams && stats.feedGrams && stats.feedGrams > prior.feedGrams * 1.08) {
      found.push({
        id: `feed-${flock.id}`, tone: 'info', kobo: 0, to: link,
        title: `${flock.name} is eating more per bird`,
        detail: `${Math.round(stats.feedGrams)} g a day, against ${Math.round(prior.feedGrams)} g. Growing birds do this. In a mature flock, check for waste.`,
      });
    }
    if (stats.brokenRate !== null && eggValue(stats.broken) >= worthSaying) {
      found.push({
        id: `broken-${flock.id}`, tone: 'bad', kobo: eggValue(stats.broken),
        title: `Broken eggs in ${flock.name} cost about ${naira(eggValue(stats.broken))}`,
        detail: `${stats.broken.toLocaleString()} eggs, ${pct(stats.brokenRate, 1)} of those collected.`,
      });
    }
  }

  const owed = receivables(book);
  const worst = owed.overdue[0];
  if (worst) {
    found.push({
      id: 'overdue', tone: 'bad', kobo: owed.overdueKobo, to: '/app/finance',
      title: `${naira(owed.overdueKobo)} has been owed for over ${OVERDUE_DAYS} days`,
      detail: worst.id === null
        ? `The oldest is from ${worst.oldestDays} days ago, with no customer named.`
        : `${worst.name} owes the most: ${naira(worst.owedKobo)}, the oldest from ${worst.oldestDays} days ago.`,
    });
  }
  const customers = customerStats(book, from, to);
  const top = customers.find((c) => c.id !== null);
  if (top && top.share >= 0.4 && customers.length > 1) {
    found.push({
      id: 'top-customer', tone: 'info', kobo: 0,
      title: `${top.name} brings in ${pct(top.share)} of your sales`,
      detail: 'Losing one large customer would hurt. Building up a second spreads the risk.',
    });
  }
  // A rise in deaths can mean disease, so it leads whatever the money says.
  const urgent = (i: Insight) => Number(i.id.startsWith('deaths-'));
  return found.sort((a, b) => urgent(b) - urgent(a) || b.kobo - a.kobo).slice(0, 6);
}

/** Missing records that would make the figures misleading, in words the farmer can act on. */
export function dataGaps(book: Book, from: Day, to: Day): string[] {
  const gaps: string[] = [];
  // Today's eggs may still be on their way, so today never counts as missing.
  const lastFull = to < book.today ? to : addDays(book.today, -1);
  for (const flock of book.flocks) {
    const rows = book.days.get(flock.id) ?? [];
    const first = rows.find((r) => r.collected !== null)?.date;
    if (!first) continue;
    const expected = rows.filter((r) => r.date >= first && inRange(r.date, from, lastFull));
    const logged = expected.filter((r) => r.collected !== null).length;
    if (logged < expected.length * 0.9) gaps.push(`${flock.name}: eggs logged on ${logged} of ${expected.length} days. Rates use the logged days only.`);
  }
  const active = book.flocks.some((f) => (book.days.get(f.id) ?? []).some((r) => inRange(r.date, from, to)));
  if (active && book.farm.feed_purchases.length > 0 && !book.records.feed_usage.some((u) => inRange(u.date, from, to))) {
    gaps.push('No feed use is logged in this period, so costs look lower and profit higher than they are.');
  }
  const paid = new Set(book.farm.expenses.filter((e) => e.source_table === 'feed_purchase').map((e) => e.source_id));
  if (book.farm.feed_purchases.some((p) => !paid.has(p.id))) gaps.push('Some feed purchases have no cost recorded. They’re counted at your average price.');
  return gaps;
}
