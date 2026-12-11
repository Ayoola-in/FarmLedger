// Lets the assistant look things up: profit, expenses, sales, debts, eggs, feed
// and more. Every figure comes from the same functions as the Reports and
// Finance screens, so the chat never disagrees with them. Read-only.
import { addDays, inRange } from '../domain/dates';
import { birdsAlive, crateEconomics, eggStore, eggsCrates, feedStock, flockAgeDays, flockPnl, goodEggs, layingRate, profitAndLoss, saleBalance } from '../domain/metrics';
import { formatMoney } from '../domain/money';
import type { Day } from '../domain/types';
import type { EntryContext, ToolSpec } from './entries';

export const REPORT_TOOL = 'get_farm_data';

const WORKER_REPORTS = ['overview', 'flocks', 'eggs', 'deaths', 'feed', 'health'] as const;
const MANAGER_REPORTS = [...WORKER_REPORTS, 'profit', 'flock_profit', 'expenses', 'sales', 'debts'] as const;
const MAX_ROWS = 150;

export function reportTool(canManage: boolean): ToolSpec {
  return {
    name: REPORT_TOOL,
    description:
      'Look up the farm’s own records to answer a question. Always use this for numbers instead of guessing. ' +
      'overview = today at a glance; flocks = every flock with birds, age and status; eggs, deaths, feed, health = daily records in the period' +
      (canManage ? '; profit = income, expenses and profit for the period, with cost per crate; flock_profit = profit and costs per flock since it arrived; expenses, sales = itemised lists; debts = unpaid sales by customer' : '') +
      '. Leave out the dates for the last 30 days.',
    parameters: {
      type: 'object',
      properties: {
        report: { type: 'string', enum: [...(canManage ? MANAGER_REPORTS : WORKER_REPORTS)], description: 'What to look up' },
        from: { type: 'string', description: 'First day, YYYY-MM-DD' },
        to: { type: 'string', description: 'Last day, YYYY-MM-DD. Leave out for today.' },
        flock: { type: 'string', description: 'Only this flock, by name' },
      },
      required: ['report'],
    },
  };
}

const isDay = (v: unknown): v is Day => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** Runs a lookup and returns plain text for the AI, or an error it can act on. */
export function runReport(args: unknown, ctx: EntryContext): { content: string; isError?: boolean; label: string } {
  const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
  const { records, today, canManage, crateSize } = ctx;
  const allowed: readonly string[] = canManage ? MANAGER_REPORTS : WORKER_REPORTS;
  const report = String(a.report ?? '');
  if (!allowed.includes(report)) {
    const money = (MANAGER_REPORTS as readonly string[]).includes(report);
    return { label: 'a report', isError: true, content: money ? 'Only owners and managers can see money. Tell the farmer to ask their manager.' : `report must be one of ${allowed.join(', ')}.` };
  }
  const to = isDay(a.to) && a.to <= today ? a.to : today;
  const from = isDay(a.from) && a.from <= to ? a.from : addDays(to, -29);
  const period = `${from} to ${to}`;
  const money = (k: number) => formatMoney(k);

  let flockId: string | null = null;
  if (typeof a.flock === 'string' && a.flock.trim()) {
    const wanted = a.flock.trim().toLowerCase();
    const match = records.flocks.filter((f) => f.name.toLowerCase() === wanted || f.name.toLowerCase().includes(wanted));
    if (match.length !== 1) return { label: 'a report', isError: true, content: `No single flock matches "${a.flock}". Flocks: ${records.flocks.map((f) => f.name).join(', ') || 'none'}.` };
    flockId = match[0]!.id;
  }
  const name = (id: string | null) => records.flocks.find((f) => f.id === id)?.name ?? 'whole farm';
  const inPeriod = <T extends { date: Day; flock_id?: string | null }>(rows: T[]) =>
    rows.filter((r) => inRange(r.date, from, to) && (!flockId || r.flock_id === flockId)).sort((x, y) => x.date.localeCompare(y.date));
  const capped = (lines: string[]) => (lines.length > MAX_ROWS ? [...lines.slice(-MAX_ROWS), `(only the latest ${MAX_ROWS} of ${lines.length} shown)`] : lines);
  const flocks = records.flocks.filter((f) => !flockId || f.id === flockId);
  const label = `${report.replace('_', ' ')}${report === 'overview' || report === 'flocks' || report === 'debts' || report === 'flock_profit' ? '' : `, ${period}`}${flockId ? ` · ${name(flockId)}` : ''}`;
  const done = (lines: string[]) => ({ label, content: lines.join('\n') });

  switch (report) {
    case 'overview': {
      const store = eggStore(records, crateSize, today);
      const crates = eggsCrates(store.eggs, crateSize);
      return done([
        `Today is ${today}.`,
        ...flocks.filter((f) => f.status === 'active').map((f) => {
          const eggsToday = records.egg_logs.filter((l) => l.flock_id === f.id && l.date === today).reduce((s, l) => s + l.collected, 0);
          const rate = layingRate(f, records.egg_logs, records.mortality_logs, records.sales, today);
          return `${f.name}: ${birdsAlive(f, records.mortality_logs, records.sales)} birds alive, ${Math.floor(flockAgeDays(f, today) / 7)} weeks old, eggs today ${eggsToday}, 7-day laying rate ${rate === null ? 'n/a' : `${Math.round(rate * 100)}%`}.`;
        }),
        `Eggs in store: ${store.eggs} (${crates.crates} crates and ${crates.loose} eggs)${store.oldestDays !== null ? `, oldest ${store.oldestDays} days old` : ''}.`,
        `Feed in store: ${feedStock(records.feed_purchases, records.feed_usage, today).map((s) => `${s.feedType} ${Math.round(s.stockKg)} kg`).join(', ') || 'none recorded'}.`,
      ]);
    }
    case 'flocks':
      return done(flocks.map((f) =>
        `${f.name}: ${f.breed || 'breed not set'}, ${f.status}${f.closed_on ? ` (closed ${f.closed_on})` : ''}, received ${f.quantity} on ${f.acquired_on}, ${birdsAlive(f, records.mortality_logs, records.sales)} alive, ${Math.floor(flockAgeDays(f, today) / 7)} weeks old${f.house ? `, house ${f.house}` : ''}.`,
      ).concat(flocks.length ? [] : ['No flocks yet.']));
    case 'eggs': {
      const rows = inPeriod(records.egg_logs);
      const total = rows.reduce((s, l) => s + l.collected, 0);
      const good = rows.reduce((s, l) => s + goodEggs(l), 0);
      const c = eggsCrates(total, crateSize);
      return done([
        `Eggs ${period}: ${total} collected (${c.crates} crates and ${c.loose}), ${good} good, ${rows.reduce((s, l) => s + l.broken, 0)} broken, ${rows.reduce((s, l) => s + l.dirty, 0)} dirty, over ${new Set(rows.map((r) => r.date)).size} days.`,
        ...capped(rows.map((l) => `${l.date} ${name(l.flock_id)}: ${l.collected} collected, ${l.broken} broken, ${l.dirty} dirty`)),
      ]);
    }
    case 'deaths': {
      const rows = inPeriod(records.mortality_logs);
      return done([
        `Deaths ${period}: ${rows.reduce((s, l) => s + l.quantity, 0)} birds.`,
        ...capped(rows.map((l) => `${l.date} ${name(l.flock_id)}: ${l.quantity}${l.cause ? ` (${l.cause})` : ''}`)),
      ]);
    }
    case 'feed': {
      const used = inPeriod(records.feed_usage);
      const bought = flockId ? [] : records.feed_purchases.filter((p) => inRange(p.date, from, to)).sort((x, y) => x.date.localeCompare(y.date));
      return done([
        `Feed used ${period}: ${used.reduce((s, u) => s + u.quantity_kg, 0)} kg. Feed bought: ${bought.reduce((s, p) => s + p.quantity_kg, 0)} kg.`,
        `In store now: ${feedStock(records.feed_purchases, records.feed_usage, today).map((s) => `${s.feedType} ${Math.round(s.stockKg)} kg`).join(', ') || 'none recorded'}.`,
        ...capped([
          ...used.map((u) => `${u.date} used ${u.quantity_kg} kg ${u.feed_type} for ${name(u.flock_id)}`),
          ...bought.map((p) => `${p.date} bought ${p.quantity_kg} kg ${p.feed_type}${p.supplier ? ` from ${p.supplier}` : ''}`),
        ]),
      ]);
    }
    case 'health': {
      const rows = inPeriod(records.health_events);
      return done([
        `Treatments ${period}: ${rows.length}.`,
        ...capped(rows.map((h) => `${h.date} ${name(h.flock_id)}: ${h.kind} ${h.product}${h.notes ? ` (${h.notes})` : ''}`)),
      ]);
    }
    case 'profit': {
      const pnl = profitAndLoss(records, from, to);
      const crates = crateEconomics(records, from, to, crateSize);
      const list = (byCat: Record<string, number>) => Object.entries(byCat).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k} ${money(v)}`).join(', ') || 'none';
      return done([
        `Period ${period} (whole farm; sales on credit count on the day they were made).`,
        `Income: ${money(pnl.revenueKobo)} (${list(pnl.revenueByCategory)}).`,
        `Expenses: ${money(pnl.expensesKobo)} (${list(pnl.expensesByCategory)}).`,
        `Profit: ${money(pnl.profitKobo)}.`,
        `Still owed by customers from these sales: ${money(pnl.owedKobo)}.`,
        `Eggs: ${crates.cratesLaid} crates laid, cost per crate ${crates.costPerCrateKobo === null ? 'n/a' : money(crates.costPerCrateKobo)}, ${crates.cratesSold} crates sold at ${crates.pricePerCrateKobo === null ? 'n/a' : money(crates.pricePerCrateKobo)} each, margin per crate ${crates.marginPerCrateKobo === null ? 'n/a' : money(crates.marginPerCrateKobo)}.`,
      ]);
    }
    case 'flock_profit':
      return done(flocks.map((f) => {
        const p = flockPnl(f, records);
        return `${f.name} (since ${f.acquired_on}): income ${money(p.revenueKobo)}, costs ${money(p.totalCostKobo)} (birds ${money(p.purchaseKobo)}, feed eaten ${money(p.feedKobo)} for ${p.feedKg} kg, health ${money(p.healthKobo)}, other ${money(p.otherKobo)}), profit ${money(p.profitKobo)}, cost per bird ${money(p.costPerBirdKobo)}, ${p.eggsCollected} eggs collected.`;
      }).concat(flocks.length ? [] : ['No flocks yet.']));
    case 'expenses': {
      const rows = inPeriod(records.expenses);
      const byCat: Record<string, number> = {};
      for (const e of rows) byCat[e.category] = (byCat[e.category] ?? 0) + e.amount_kobo;
      return done([
        `Expenses ${period}: ${money(rows.reduce((s, e) => s + e.amount_kobo, 0))} in ${rows.length} records.`,
        `By category: ${Object.entries(byCat).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k} ${money(v)}`).join(', ') || 'none'}.`,
        ...capped(rows.map((e) => `${e.date} ${e.category} ${money(e.amount_kobo)}${e.vendor ? ` to ${e.vendor}` : ''}${e.description ? ` (${e.description})` : ''}${e.flock_id ? ` · ${name(e.flock_id)}` : ''}`)),
      ]);
    }
    case 'sales': {
      const rows = inPeriod(records.sales);
      const customer = (id: string | null) => records.customers.find((c) => c.id === id)?.name ?? 'walk-in';
      return done([
        `Sales ${period}: ${money(rows.reduce((s, x) => s + x.amount_kobo, 0))} in ${rows.length} sales, ${money(rows.reduce((s, x) => s + saleBalance(x, records.payments), 0))} not yet paid.`,
        ...capped(rows.map((x) => {
          const owed = saleBalance(x, records.payments);
          return `${x.date} ${x.quantity} ${x.category === 'eggs' ? 'crates of eggs' : x.category} to ${customer(x.customer_id)} for ${money(x.amount_kobo)}${owed ? `, ${money(owed)} still owed` : ', paid'}`;
        })),
      ]);
    }
    case 'debts': {
      const owing = new Map<string, { kobo: number; oldest: Day; count: number }>();
      for (const s of records.sales) {
        const owed = saleBalance(s, records.payments);
        if (!owed) continue;
        const who = records.customers.find((c) => c.id === s.customer_id)?.name ?? 'Walk-in customers';
        const cur = owing.get(who) ?? { kobo: 0, oldest: s.date, count: 0 };
        owing.set(who, { kobo: cur.kobo + owed, oldest: s.date < cur.oldest ? s.date : cur.oldest, count: cur.count + 1 });
      }
      const rows = [...owing.entries()].sort((x, y) => y[1].kobo - x[1].kobo);
      return done([
        `Owed by customers in total: ${money(rows.reduce((s, [, v]) => s + v.kobo, 0))}.`,
        ...rows.map(([who, v]) => `${who}: ${money(v.kobo)} over ${v.count} sales, oldest from ${v.oldest}`),
      ]);
    }
  }
  return { label, isError: true, content: 'Unknown report.' };
}
