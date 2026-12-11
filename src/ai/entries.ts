// What the assistant may record, how its answers are checked, and how they are
// saved. The AI only proposes: every entry is checked here against the farm's
// own records, shown to the farmer, and saved only when they tap Save.
import { addDays, daysBetween, formatDay } from '../domain/dates';
import { checkEggEntry } from '../domain/health';
import { birdsAlive, feedStock, saleBalance } from '../domain/metrics';
import { formatMoney, koboToInput, parseNaira } from '../domain/money';
import type { Day, FarmRecords, Flock, SaleCategory } from '../domain/types';

export const TOOL_NAME = 'record_entries';

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface EntryContext {
  records: FarmRecords;
  today: Day;
  /** Owners and managers. Workers can't record money. */
  canManage: boolean;
  farmName: string;
  crateSize: number;
}

export type Entry =
  | { kind: 'eggs'; date: Day; flockId: string; collected: number; broken: number; dirty: number; warning?: string }
  | { kind: 'deaths'; date: Day; flockId: string; quantity: number; cause: string | null }
  | { kind: 'feed_used'; date: Day; flockId: string; feedType: string; kg: number; warning?: string }
  | { kind: 'feed_purchase'; date: Day; feedType: string; kg: number; supplier: string | null; costKobo: number | null }
  | { kind: 'treatment'; date: Day; flockId: string; healthKind: 'vaccine' | 'medication'; product: string; notes: string | null; costKobo: number | null }
  | { kind: 'sale'; date: Day; category: SaleCategory; quantity: number; amountKobo: number; paidKobo: number; customerId: string | null; newCustomer: string | null; flockId: string | null; description: string | null }
  | { kind: 'expense'; date: Day; category: string; amountKobo: number; vendor: string | null; description: string | null; flockId: string | null }
  | { kind: 'flock'; date: Day; name: string; breed: string; house: string | null; source: string | null; quantity: number; ageDays: number; costKobo: number | null }
  | { kind: 'payment'; date: Day; customerName: string; totalKobo: number; allocations: { saleId: string; kobo: number }[] }
  | { kind: 'customer'; date: Day; name: string; phone: string | null };

const WORKER_KINDS = ['eggs', 'deaths', 'feed_used', 'feed_purchase', 'treatment'] as const;
const MANAGER_KINDS = [...WORKER_KINDS, 'sale', 'expense', 'payment', 'flock', 'customer'] as const;
const MONEY_KINDS = ['sale', 'expense', 'payment', 'flock', 'customer'];
const DEFAULT_FEEDS = ['Chick Mash', 'Grower Mash', 'Layers Mash'];
const EXPENSE_CATEGORIES = ['Labour', 'Utilities', 'Transport', 'Repairs', 'Equipment', 'Rent', 'Packaging', 'Other'];
const SALE_CATEGORIES: SaleCategory[] = ['eggs', 'birds', 'manure', 'other'];

// ---------------------------------------------------------------- tool definition

/** Kept to plain JSON Schema that Claude, OpenAI and Gemini all accept. */
export function recordTool(canManage: boolean): ToolSpec {
  const properties: Record<string, unknown> = {
    type: {
      type: 'string',
      enum: [...(canManage ? MANAGER_KINDS : WORKER_KINDS)],
      description: 'eggs = eggs collected; deaths = birds that died; feed_used = feed given to a flock; feed_purchase = feed bought into the store; treatment = vaccine or medication given' +
        (canManage ? '; sale = anything sold; expense = any other cost; payment = money a customer paid towards what they owe; flock = a new batch of birds; customer = a new customer' : ''),
    },
    date: { type: 'string', description: 'Day it happened, YYYY-MM-DD. Leave out for today.' },
    flock: { type: 'string', description: 'Flock name exactly as listed. Needed for eggs, deaths, feed_used and treatment, and for sales of birds.' },
    name: { type: 'string', description: 'flock: name for the new flock / customer: the customer’s name' },
    eggs_collected: { type: 'integer', description: 'eggs: total eggs collected, including broken and dirty ones. Convert crates to eggs using the crate size.' },
    eggs_broken: { type: 'integer', description: 'eggs: how many of them were broken' },
    eggs_dirty: { type: 'integer', description: 'eggs: how many of them were dirty' },
    birds: { type: 'integer', description: 'deaths: number of birds that died / flock: number of birds received' },
    cause: { type: 'string', description: 'deaths: cause, if the farmer said' },
    feed_type: { type: 'string', description: 'feed_used / feed_purchase: feed type, e.g. Layers Mash' },
    kg: { type: 'number', description: 'feed_used / feed_purchase: amount in kg. A bag is 25 kg unless the farmer says otherwise.' },
    supplier: { type: 'string', description: 'feed_purchase / flock: who sold it' },
    treatment_kind: { type: 'string', enum: ['vaccine', 'medication'], description: 'treatment: vaccine or medication' },
    product: { type: 'string', description: 'treatment: product name, e.g. Gumboro vaccine' },
    note: { type: 'string', description: 'Any extra note' },
  };
  if (canManage) {
    Object.assign(properties, {
      cost_naira: { type: 'number', description: 'feed_purchase / treatment / flock: total cost in naira' },
      breed: { type: 'string', description: 'flock: breed, e.g. Isa Brown' },
      house: { type: 'string', description: 'flock: pen or house' },
      age_days: { type: 'integer', description: 'flock: age in days on arrival, 0 for day-old chicks. Point-of-lay birds are about 126 days.' },
      phone: { type: 'string', description: 'customer: phone number' },
      sale_category: { type: 'string', enum: SALE_CATEGORIES, description: 'sale: what was sold' },
      quantity: { type: 'number', description: 'sale: crates for eggs, number of birds for birds, otherwise the quantity' },
      amount_naira: { type: 'number', description: 'sale: total charged / expense: amount paid / payment: amount the customer paid, in naira' },
      paid_naira: { type: 'number', description: 'sale: amount paid so far. Leave out when paid in full; 0 when sold on credit.' },
      customer: { type: 'string', description: 'sale / payment: customer name' },
      expense_category: { type: 'string', description: `expense: one of ${EXPENSE_CATEGORIES.join(', ')}` },
      vendor: { type: 'string', description: 'expense: who was paid' },
    });
  }
  return {
    name: TOOL_NAME,
    description:
      'Propose farm records to save. The app shows them to the farmer, who taps Save or Discard; nothing is saved before that. ' +
      'Put everything from one message in a single call.',
    parameters: {
      type: 'object',
      properties: {
        entries: { type: 'array', description: 'The records to save', items: { type: 'object', properties, required: ['type'] } },
      },
      required: ['entries'],
    },
  };
}

// ---------------------------------------------------------------- checking

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Accepts numbers or numeric strings such as "1,200"; null when absent or invalid. */
function number(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? v : null;
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v.replace(/[,\s₦]/g, ''));
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  return null;
}

const present = (v: unknown) => v !== undefined && v !== null && v !== '';
const titleCase = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());

function kobo(v: unknown): number | null {
  const n = number(v);
  return n === null ? null : parseNaira(n.toFixed(2));
}

function activeFlocks(records: FarmRecords): Flock[] {
  return records.flocks.filter((f) => f.status === 'active');
}

function findFlock(name: string | null, records: FarmRecords): { flock?: Flock; error?: string } {
  const flocks = activeFlocks(records);
  if (!flocks.length) return { error: 'the farm has no active flock yet. Ask the farmer to add one under Flocks first.' };
  if (!name) {
    if (flocks.length === 1) return { flock: flocks[0] };
    return { error: `say which flock: ${flocks.map((f) => f.name).join(', ')}.` };
  }
  const wanted = name.toLowerCase();
  const exact = flocks.filter((f) => f.name.toLowerCase() === wanted);
  const loose = exact.length ? exact : flocks.filter((f) => f.name.toLowerCase().includes(wanted) || wanted.includes(f.name.toLowerCase()));
  if (loose.length === 1) return { flock: loose[0] };
  return { error: `no single active flock matches "${name}". Active flocks: ${flocks.map((f) => f.name).join(', ')}.` };
}

function knownFeedTypes(records: FarmRecords): string[] {
  return [...new Set([...DEFAULT_FEEDS, ...records.feed_purchases.map((p) => p.feed_type), ...records.feed_usage.map((u) => u.feed_type)])];
}

const matchName = (name: string, list: string[]) => list.find((x) => x.toLowerCase() === name.toLowerCase());

function checkDate(v: unknown, today: Day): { date?: Day; error?: string } {
  if (!present(v)) return { date: today };
  const s = String(v).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`)) || addDays(s, 0) !== s) {
    return { error: `"${s}" is not a date. Use YYYY-MM-DD.` };
  }
  if (s > today) return { error: `${s} is in the future. Today is ${today}.` };
  return { date: s };
}

/**
 * Turns the AI's tool arguments into entries ready to save, or explains what is
 * wrong so the AI can fix it or ask the farmer.
 */
export function checkEntries(args: unknown, ctx: EntryContext): { entries: Entry[]; errors: string[] } {
  const entries: Entry[] = [];
  const errors: string[] = [];
  const list = args && typeof args === 'object' ? (args as { entries?: unknown }).entries : undefined;
  if (!Array.isArray(list) || list.length === 0) return { entries, errors: ['No entries were given.'] };

  const { records, today, canManage } = ctx;
  const allowed: readonly string[] = canManage ? MANAGER_KINDS : WORKER_KINDS;

  list.forEach((raw, i) => {
    const e = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const kind = text(e.type);
    const fail = (msg: string) => errors.push(`Entry ${i + 1} (${kind ?? 'unknown'}): ${msg}`);
    if (!kind || !allowed.includes(kind)) {
      if (kind && MONEY_KINDS.includes(kind)) return fail('only owners and managers can do this. Tell the farmer to ask their manager.');
      return fail(`type must be one of ${allowed.join(', ')}.`);
    }
    const { date, error: dateError } = checkDate(e.date, today);
    if (!date) return fail(dateError as string);
    const note = text(e.note);

    switch (kind) {
      case 'eggs': {
        const { flock, error } = findFlock(text(e.flock), records);
        if (!flock) return fail(error as string);
        const collected = number(e.eggs_collected);
        const broken = present(e.eggs_broken) ? number(e.eggs_broken) : 0;
        const dirty = present(e.eggs_dirty) ? number(e.eggs_dirty) : 0;
        if (collected === null || !Number.isInteger(collected)) return fail('eggs_collected must be a whole number of eggs.');
        if (broken === null || dirty === null || !Number.isInteger(broken) || !Number.isInteger(dirty)) return fail('broken and dirty eggs must be whole numbers.');
        const alive = birdsAlive(flock, records.mortality_logs, records.sales);
        const check = checkEggEntry({ collected, broken, dirty }, alive);
        if (check.error) return fail(check.error);
        const duplicate = records.egg_logs.some((l) => l.flock_id === flock.id && l.date === date);
        const warning = check.warning ?? (duplicate ? 'Eggs are already logged for this flock on this day. This adds a second collection.' : undefined);
        entries.push({ kind, date, flockId: flock.id, collected, broken, dirty, ...(warning ? { warning } : {}) });
        return;
      }
      case 'deaths': {
        const { flock, error } = findFlock(text(e.flock), records);
        if (!flock) return fail(error as string);
        const quantity = number(e.birds ?? e.quantity);
        if (!quantity || !Number.isInteger(quantity)) return fail('birds must be a whole number above 0.');
        const alive = birdsAlive(flock, records.mortality_logs, records.sales);
        if (quantity > alive) return fail(`${flock.name} has only ${alive} birds alive.`);
        entries.push({ kind, date, flockId: flock.id, quantity, cause: text(e.cause) ?? note });
        return;
      }
      case 'feed_used': {
        const { flock, error } = findFlock(text(e.flock), records);
        if (!flock) return fail(error as string);
        const kg = number(e.kg);
        if (!kg) return fail('kg must be above 0.');
        const stock = feedStock(records.feed_purchases, records.feed_usage, today);
        const given = text(e.feed_type);
        let feedType = given ? matchName(given, knownFeedTypes(records)) : undefined;
        if (given && !feedType) return fail(`"${given}" is not a feed type on this farm. Known types: ${knownFeedTypes(records).join(', ')}.`);
        if (!feedType) {
          const last = [...records.feed_usage].filter((u) => u.flock_id === flock.id).sort((a, b) => b.date.localeCompare(a.date))[0];
          feedType = last?.feed_type ?? (stock.length === 1 ? stock[0]?.feedType : undefined);
        }
        if (!feedType) return fail(`say which feed type: ${knownFeedTypes(records).join(', ')}.`);
        const available = stock.find((s) => s.feedType === feedType)?.stockKg ?? 0;
        const warning = kg > available ? `That’s more than the ${available.toLocaleString()} kg of ${feedType} in stock.` : undefined;
        entries.push({ kind, date, flockId: flock.id, feedType, kg, ...(warning ? { warning } : {}) });
        return;
      }
      case 'feed_purchase': {
        const given = text(e.feed_type);
        const kg = number(e.kg);
        if (!given) return fail('feed_type is needed.');
        if (!kg) return fail('kg must be above 0.');
        const cost = canManage && present(e.cost_naira) ? kobo(e.cost_naira) : null;
        if (canManage && present(e.cost_naira) && cost === null) return fail('cost_naira must be a number.');
        entries.push({ kind, date, feedType: matchName(given, knownFeedTypes(records)) ?? titleCase(given), kg, supplier: text(e.supplier), costKobo: cost });
        return;
      }
      case 'treatment': {
        const { flock, error } = findFlock(text(e.flock), records);
        if (!flock) return fail(error as string);
        const product = text(e.product);
        if (!product) return fail('product is needed, e.g. Newcastle vaccine.');
        const healthKind = e.treatment_kind === 'vaccine' || e.treatment_kind === 'medication'
          ? e.treatment_kind
          : /vacc/i.test(product) ? 'vaccine' : 'medication';
        const cost = canManage && present(e.cost_naira) ? kobo(e.cost_naira) : null;
        if (canManage && present(e.cost_naira) && cost === null) return fail('cost_naira must be a number.');
        entries.push({ kind, date, flockId: flock.id, healthKind, product, notes: note, costKobo: cost });
        return;
      }
      case 'sale': {
        const category = SALE_CATEGORIES.find((c) => c === e.sale_category) ?? null;
        if (!category) return fail(`sale_category must be one of ${SALE_CATEGORIES.join(', ')}.`);
        const quantity = number(e.quantity ?? e.birds);
        const amount = kobo(e.amount_naira);
        if (!quantity) return fail('quantity must be above 0.');
        if (!amount) return fail('amount_naira (the total charged) is needed.');
        let flockId: string | null = null;
        if (category === 'birds' || text(e.flock)) {
          const { flock, error } = findFlock(text(e.flock), records);
          if (!flock) return fail(error as string);
          if (category === 'birds') {
            if (!Number.isInteger(quantity)) return fail('whole birds only.');
            const alive = birdsAlive(flock, records.mortality_logs, records.sales);
            if (quantity > alive) return fail(`${flock.name} has only ${alive} birds alive.`);
          }
          flockId = flock.id;
        }
        const paid = present(e.paid_naira) ? kobo(e.paid_naira) : amount;
        if (paid === null || paid > amount) return fail('paid_naira must be between 0 and the total charged.');
        const name = text(e.customer);
        const existing = name ? records.customers.find((c) => c.name.toLowerCase() === name.toLowerCase()) : undefined;
        entries.push({
          kind, date, category, quantity, amountKobo: amount, paidKobo: paid, flockId, description: note,
          customerId: existing?.id ?? null, newCustomer: name && !existing ? name : null,
        });
        return;
      }
      case 'expense': {
        const amount = kobo(e.amount_naira);
        if (!amount) return fail('amount_naira is needed.');
        const given = text(e.expense_category);
        const category = given ? matchName(given, EXPENSE_CATEGORIES) ?? titleCase(given) : 'Other';
        let flockId: string | null = null;
        if (text(e.flock)) {
          const { flock, error } = findFlock(text(e.flock), records);
          if (!flock) return fail(error as string);
          flockId = flock.id;
        }
        entries.push({ kind, date, category, amountKobo: amount, vendor: text(e.vendor), description: note, flockId });
        return;
      }
      case 'flock': {
        const name = text(e.name) ?? text(e.flock);
        const quantity = number(e.birds ?? e.quantity);
        const ageDays = present(e.age_days) ? number(e.age_days) : 0;
        if (!name) return fail('name for the new flock is needed.');
        if (records.flocks.some((f) => f.status === 'active' && f.name.toLowerCase() === name.toLowerCase())) return fail(`there is already an active flock called ${name}. Pick another name.`);
        if (!quantity || !Number.isInteger(quantity)) return fail('birds (how many were received) must be a whole number above 0.');
        if (ageDays === null || !Number.isInteger(ageDays)) return fail('age_days must be a whole number of days; 0 for day-old chicks.');
        const cost = present(e.cost_naira) ? kobo(e.cost_naira) : null;
        if (present(e.cost_naira) && cost === null) return fail('cost_naira must be a number.');
        entries.push({ kind, date, name, breed: text(e.breed) ?? '', house: text(e.house), source: text(e.supplier), quantity, ageDays, costKobo: cost });
        return;
      }
      case 'payment': {
        const who = text(e.customer) ?? text(e.name);
        const amount = kobo(e.amount_naira);
        if (!who) return fail('customer is needed.');
        if (!amount) return fail('amount_naira is needed.');
        const wanted = who.toLowerCase();
        const exact = records.customers.filter((c) => c.name.toLowerCase() === wanted);
        const found = exact.length ? exact : records.customers.filter((c) => c.name.toLowerCase().includes(wanted));
        if (found.length !== 1) return fail(`no single customer matches "${who}". Customers: ${records.customers.map((c) => c.name).join(', ') || 'none'}.`);
        const customer = found[0] as (typeof found)[number];
        // Pays off the oldest debts first, the way farmers usually count it.
        const unpaid = records.sales.filter((x) => x.customer_id === customer.id && saleBalance(x, records.payments) > 0).sort((x, y) => x.date.localeCompare(y.date));
        const owed = unpaid.reduce((sum, x) => sum + saleBalance(x, records.payments), 0);
        if (!owed) return fail(`${customer.name} owes nothing.`);
        if (amount > owed) return fail(`${customer.name} owes only ${formatMoney(owed)}.`);
        let left = amount;
        const allocations: { saleId: string; kobo: number }[] = [];
        for (const x of unpaid) {
          if (!left) break;
          const pay = Math.min(left, saleBalance(x, records.payments));
          allocations.push({ saleId: x.id, kobo: pay });
          left -= pay;
        }
        entries.push({ kind, date, customerName: customer.name, totalKobo: amount, allocations });
        return;
      }
      case 'customer': {
        const name = text(e.name) ?? text(e.customer);
        if (!name) return fail('name is needed.');
        if (records.customers.some((c) => c.name.toLowerCase() === name.toLowerCase())) return fail(`${name} is already a customer.`);
        entries.push({ kind, date, name, phone: text(e.phone) });
        return;
      }
    }
  });
  return { entries, errors };
}

// ---------------------------------------------------------------- showing

const flockName = (id: string | null, records: FarmRecords) => records.flocks.find((f) => f.id === id)?.name ?? '';
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** One line per entry for the confirmation card and the AI's tool result. */
export function describeEntry(entry: Entry, ctx: Pick<EntryContext, 'records' | 'today'>): { title: string; detail: string } {
  const when = entry.date === ctx.today ? 'Today' : entry.date === addDays(ctx.today, -1) ? 'Yesterday' : formatDay(entry.date);
  const flock = 'flockId' in entry && entry.flockId ? ` · ${flockName(entry.flockId, ctx.records)}` : '';
  switch (entry.kind) {
    case 'eggs': {
      const extra = [entry.broken && `${entry.broken} broken`, entry.dirty && `${entry.dirty} dirty`].filter(Boolean).join(', ');
      return { title: `${plural(entry.collected, 'egg')} collected${extra ? ` (${extra})` : ''}`, detail: `${when}${flock}` };
    }
    case 'deaths':
      return { title: `${plural(entry.quantity, 'bird')} died${entry.cause ? ` · ${entry.cause}` : ''}`, detail: `${when}${flock}` };
    case 'feed_used':
      return { title: `${entry.kg.toLocaleString()} kg of ${entry.feedType} used`, detail: `${when}${flock}` };
    case 'feed_purchase':
      return {
        title: `Bought ${entry.kg.toLocaleString()} kg of ${entry.feedType}${entry.costKobo ? ` for ${formatMoney(entry.costKobo)}` : ''}`,
        detail: `${when}${entry.supplier ? ` · from ${entry.supplier}` : ''}`,
      };
    case 'treatment':
      return {
        title: `${entry.healthKind === 'vaccine' ? 'Vaccine' : 'Medication'}: ${entry.product}${entry.costKobo ? ` · ${formatMoney(entry.costKobo)}` : ''}`,
        detail: `${when}${flock}`,
      };
    case 'sale': {
      const unit = entry.category === 'eggs' ? plural(entry.quantity, 'crate') : entry.category === 'birds' ? plural(entry.quantity, 'bird') : `${entry.quantity.toLocaleString()} ${entry.category}`;
      const paid = entry.paidKobo === entry.amountKobo ? 'paid in full' : entry.paidKobo === 0 ? 'on credit' : `${formatMoney(entry.paidKobo)} paid`;
      const who = entry.newCustomer ?? ctx.records.customers.find((c) => c.id === entry.customerId)?.name;
      return { title: `Sold ${unit} for ${formatMoney(entry.amountKobo)}`, detail: `${when}${flock} · ${paid}${who ? ` · ${who}` : ''}` };
    }
    case 'expense':
      return { title: `${entry.category}: ${formatMoney(entry.amountKobo)}`, detail: `${when}${flock}${entry.vendor ? ` · ${entry.vendor}` : ''}${entry.description ? ` · ${entry.description}` : ''}` };
    case 'flock':
      return {
        title: `New flock ${entry.name}: ${plural(entry.quantity, 'bird')}${entry.breed ? ` ${entry.breed}` : ''}`,
        detail: `Received ${when.toLowerCase() === 'today' ? 'today' : when}${entry.ageDays ? ` at ${entry.ageDays} days old` : ' as day-old chicks'}${entry.house ? ` · ${entry.house}` : ''}${entry.source ? ` · from ${entry.source}` : ''}${entry.costKobo ? ` · ${formatMoney(entry.costKobo)}` : ''}`,
      };
    case 'payment':
      return { title: `${entry.customerName} paid ${formatMoney(entry.totalKobo)}`, detail: `${when} · towards ${plural(entry.allocations.length, 'unpaid sale')}` };
    case 'customer':
      return { title: `New customer: ${entry.name}`, detail: entry.phone ?? 'No phone number' };
  }
}

// ---------------------------------------------------------------- correcting

/** One editable value on a proposed entry. `key` is the tool argument it feeds. */
export interface EditField {
  key: string;
  label: string;
  input: 'date' | 'text' | 'count' | 'decimal' | 'money' | 'select';
  options?: { value: string; label: string }[];
}

/** Values the farmer can correct, keyed like the AI's tool arguments. */
export type EditValues = Record<string, string>;

const str = (v: string | number | null | undefined) => (v === null || v === undefined ? '' : String(v));
const naira = (k: number | null) => (k === null ? '' : koboToInput(k));

/** The fields shown when the farmer corrects an entry, in order. */
export function editFields(kind: Entry['kind'], ctx: Pick<EntryContext, 'records' | 'canManage'>): EditField[] {
  const flocks = activeFlocks(ctx.records).map((f) => ({ value: f.name, label: f.name }));
  const date: EditField = { key: 'date', label: 'Date', input: 'date' };
  const flock: EditField = { key: 'flock', label: 'Flock', input: 'select', options: flocks };
  const optionalFlock: EditField = { ...flock, options: [{ value: '', label: 'No flock' }, ...flocks] };
  const feeds = knownFeedTypes(ctx.records).map((f) => ({ value: f, label: f }));
  const cost: EditField[] = ctx.canManage ? [{ key: 'cost_naira', label: 'Cost', input: 'money' }] : [];
  switch (kind) {
    case 'eggs':
      return [date, flock, { key: 'eggs_collected', label: 'Eggs collected', input: 'count' }, { key: 'eggs_broken', label: 'Broken', input: 'count' }, { key: 'eggs_dirty', label: 'Dirty', input: 'count' }];
    case 'deaths':
      return [date, flock, { key: 'birds', label: 'Birds died', input: 'count' }, { key: 'cause', label: 'Cause', input: 'text' }];
    case 'feed_used':
      return [date, flock, { key: 'feed_type', label: 'Feed', input: 'select', options: feeds }, { key: 'kg', label: 'Kg used', input: 'decimal' }];
    case 'feed_purchase':
      return [date, { key: 'feed_type', label: 'Feed', input: 'text' }, { key: 'kg', label: 'Kg bought', input: 'decimal' }, { key: 'supplier', label: 'Supplier', input: 'text' }, ...cost];
    case 'treatment':
      return [date, flock, { key: 'treatment_kind', label: 'Type', input: 'select', options: [{ value: 'vaccine', label: 'Vaccine' }, { value: 'medication', label: 'Medication' }] },
        { key: 'product', label: 'Product', input: 'text' }, { key: 'note', label: 'Notes', input: 'text' }, ...cost];
    case 'sale':
      return [date, { key: 'sale_category', label: 'What was sold', input: 'select', options: SALE_CATEGORIES.map((c) => ({ value: c, label: titleCase(c) })) },
        { key: 'quantity', label: 'Quantity', input: 'decimal' }, { key: 'amount_naira', label: 'Total charged', input: 'money' }, { key: 'paid_naira', label: 'Paid so far', input: 'money' },
        { key: 'customer', label: 'Customer', input: 'text' }, optionalFlock, { key: 'note', label: 'Note', input: 'text' }];
    case 'expense':
      return [date, { key: 'expense_category', label: 'Category', input: 'select', options: EXPENSE_CATEGORIES.map((c) => ({ value: c, label: c })) },
        { key: 'amount_naira', label: 'Amount', input: 'money' }, { key: 'vendor', label: 'Paid to', input: 'text' }, optionalFlock, { key: 'note', label: 'Note', input: 'text' }];
    case 'flock':
      return [date, { key: 'name', label: 'Flock name', input: 'text' }, { key: 'breed', label: 'Breed', input: 'text' }, { key: 'birds', label: 'Birds', input: 'count' },
        { key: 'age_days', label: 'Age on arrival (days)', input: 'count' }, { key: 'house', label: 'House', input: 'text' }, { key: 'supplier', label: 'Bought from', input: 'text' }, ...cost];
    case 'payment':
      return [date, { key: 'customer', label: 'Customer', input: 'text' }, { key: 'amount_naira', label: 'Amount paid', input: 'money' }];
    case 'customer':
      return [{ key: 'name', label: 'Name', input: 'text' }, { key: 'phone', label: 'Phone', input: 'text' }];
  }
}

/** Turns a checked entry back into the values the farmer edits. */
export function entryValues(entry: Entry, ctx: Pick<EntryContext, 'records'>): EditValues {
  const flock = (id: string | null) => (id ? flockName(id, ctx.records) : '');
  switch (entry.kind) {
    case 'eggs':
      return { date: entry.date, flock: flock(entry.flockId), eggs_collected: str(entry.collected), eggs_broken: str(entry.broken), eggs_dirty: str(entry.dirty) };
    case 'deaths':
      return { date: entry.date, flock: flock(entry.flockId), birds: str(entry.quantity), cause: str(entry.cause) };
    case 'feed_used':
      return { date: entry.date, flock: flock(entry.flockId), feed_type: entry.feedType, kg: str(entry.kg) };
    case 'feed_purchase':
      return { date: entry.date, feed_type: entry.feedType, kg: str(entry.kg), supplier: str(entry.supplier), cost_naira: naira(entry.costKobo) };
    case 'treatment':
      return { date: entry.date, flock: flock(entry.flockId), treatment_kind: entry.healthKind, product: entry.product, note: str(entry.notes), cost_naira: naira(entry.costKobo) };
    case 'sale':
      return {
        date: entry.date, sale_category: entry.category, quantity: str(entry.quantity), amount_naira: naira(entry.amountKobo), paid_naira: naira(entry.paidKobo),
        customer: entry.newCustomer ?? ctx.records.customers.find((c) => c.id === entry.customerId)?.name ?? '', flock: flock(entry.flockId), note: str(entry.description),
      };
    case 'expense':
      return { date: entry.date, expense_category: entry.category, amount_naira: naira(entry.amountKobo), vendor: str(entry.vendor), flock: flock(entry.flockId), note: str(entry.description) };
    case 'flock':
      return { date: entry.date, name: entry.name, breed: entry.breed, birds: str(entry.quantity), age_days: str(entry.ageDays), house: str(entry.house), supplier: str(entry.source), cost_naira: naira(entry.costKobo) };
    case 'payment':
      return { date: entry.date, customer: entry.customerName, amount_naira: naira(entry.totalKobo) };
    case 'customer':
      return { name: entry.name, phone: str(entry.phone) };
  }
}

/**
 * Checks the farmer's corrections with the same rules as the AI's answers.
 * Problems come back per entry, worded for the farmer.
 */
export function checkEdits(edits: { kind: Entry['kind']; values: EditValues }[], ctx: EntryContext): { entries: Entry[]; errors: (string | undefined)[] } {
  const errors: (string | undefined)[] = edits.map(() => undefined);
  const { entries, errors: found } = checkEntries({ entries: edits.map((e) => ({ ...e.values, type: e.kind })) }, ctx);
  for (const message of found) {
    const match = /^Entry (\d+) \([^)]*\): (.*)$/.exec(message);
    const i = match ? Number(match[1]) - 1 : 0;
    const text = match?.[2] ?? message;
    errors[i] = text.charAt(0).toUpperCase() + text.slice(1);
  }
  return { entries: found.length ? [] : entries, errors };
}

// ---------------------------------------------------------------- saving

type SaveFn = (table: string, draft: Record<string, unknown>, options?: Record<string, unknown>) => Promise<{ id: string }>;

/** Saves one entry exactly the way the matching form does. */
export async function saveEntry(entry: Entry, save: SaveFn, canManage: boolean): Promise<void> {
  switch (entry.kind) {
    case 'eggs':
      await save('egg_logs', { date: entry.date, flock_id: entry.flockId, collected: entry.collected, broken: entry.broken, dirty: entry.dirty });
      return;
    case 'deaths':
      await save('mortality_logs', { date: entry.date, flock_id: entry.flockId, quantity: entry.quantity, cause: entry.cause });
      return;
    case 'feed_used':
      await save('feed_usage', { date: entry.date, flock_id: entry.flockId, feed_type: entry.feedType, quantity_kg: entry.kg });
      return;
    case 'feed_purchase':
      await save('feed_purchases', { date: entry.date, feed_type: entry.feedType, supplier: entry.supplier, quantity_kg: entry.kg },
        canManage && entry.costKobo
          ? { cost: { kobo: entry.costKobo, date: entry.date, category: 'Feed', description: `${entry.kg} kg of ${entry.feedType}`, vendor: entry.supplier, source: 'feed_purchase' } }
          : {});
      return;
    case 'treatment':
      await save('health_events', { date: entry.date, flock_id: entry.flockId, kind: entry.healthKind, product: entry.product, schedule_item_id: null, notes: entry.notes },
        canManage && entry.costKobo
          ? { cost: { kobo: entry.costKobo, date: entry.date, category: 'Health', description: entry.product, source: 'health_event', flockId: entry.flockId } }
          : {});
      return;
    case 'sale': {
      const customerId = entry.newCustomer ? (await save('customers', { name: entry.newCustomer, phone: null })).id : entry.customerId;
      const sale = await save('sales', {
        date: entry.date, category: entry.category, description: entry.description, quantity: entry.quantity,
        amount_kobo: entry.amountKobo, customer_id: customerId, flock_id: entry.flockId,
      });
      if (entry.paidKobo > 0) await save('payments', { date: entry.date, sale_id: sale.id, amount_kobo: entry.paidKobo });
      return;
    }
    case 'flock': {
      const id = crypto.randomUUID();
      await save('flocks', {
        id, name: entry.name, breed: entry.breed, house: entry.house, source: entry.source, acquired_on: entry.date,
        age_at_acquisition_days: entry.ageDays, quantity: entry.quantity, status: 'active', closed_on: null, notes: null,
      }, canManage && entry.costKobo
        ? { cost: { kobo: entry.costKobo, date: entry.date, category: 'Birds', description: `Purchase of ${entry.name}`, vendor: entry.source, source: 'flock', flockId: id } }
        : {});
      return;
    }
    case 'payment':
      for (const a of entry.allocations) await save('payments', { date: entry.date, sale_id: a.saleId, amount_kobo: a.kobo });
      return;
    case 'customer':
      await save('customers', { name: entry.name, phone: entry.phone });
      return;
    case 'expense':
      await save('expenses', {
        date: entry.date, category: entry.category, amount_kobo: entry.amountKobo, vendor: entry.vendor, description: entry.description,
        flock_id: entry.flockId, source_table: null, source_id: null,
      });
      return;
  }
}

// ---------------------------------------------------------------- instructions

/** What the AI knows about the farm. Rebuilt for every message, so it sees new records. */
export function systemPrompt(ctx: EntryContext): string {
  const { records, today, canManage } = ctx;
  const weekAgo = addDays(today, -6);
  const flocks = activeFlocks(records).map((f) => {
    const alive = birdsAlive(f, records.mortality_logs, records.sales);
    const ageWeeks = Math.floor((daysBetween(f.acquired_on, today) + f.age_at_acquisition_days) / 7);
    const eggs = records.egg_logs.filter((l) => l.flock_id === f.id && l.date >= weekAgo).reduce((s, l) => s + l.collected, 0);
    const deaths = records.mortality_logs.filter((l) => l.flock_id === f.id && l.date >= weekAgo).reduce((s, l) => s + l.quantity, 0);
    const loggedToday = records.egg_logs.some((l) => l.flock_id === f.id && l.date === today);
    return `- ${f.name}: ${f.breed}, ${alive} birds alive, ${ageWeeks} weeks old${f.house ? `, house ${f.house}` : ''}. Last 7 days: ${eggs} eggs, ${deaths} deaths. Eggs logged today: ${loggedToday ? 'yes' : 'no'}.`;
  });
  const stock = feedStock(records.feed_purchases, records.feed_usage, today).map((s) => `${s.feedType} ${Math.round(s.stockKg)} kg`);

  return [
    `You are the FarmLedger assistant for ${ctx.farmName}, a poultry farm. You turn what the farmer types into records in the app, and answer short questions about the farm.`,
    `Today is ${today} (${formatDay(today)}). Money is Nigerian naira (₦). One crate holds ${ctx.crateSize} eggs.`,
    canManage
      ? 'This person is an owner or manager and can record everything, including sales and expenses.'
      : 'This person is a farm worker. They can record eggs, deaths, feed and treatments, but not sales, expenses or prices. Never ask them for money amounts.',
    '',
    'Active flocks:',
    ...(flocks.length ? flocks : ['- none yet. The farmer must add a flock under Flocks before recording eggs, deaths, feed use or treatments.']),
    `Feed types: ${knownFeedTypes(records).join(', ')}.`,
    `Feed in store: ${stock.length ? stock.join(', ') : 'nothing recorded'}.`,
    ...(canManage && records.customers.length ? [`Customers: ${records.customers.slice(0, 50).map((c) => c.name).join(', ')}.`] : []),
    '',
    'How to work:',
    `- For any question about numbers (eggs, deaths, feed, profit, expenses, sales, debts, a flock's costs), call get_farm_data first and answer from what it returns. Say which dates the figures cover. Never make up figures.`,
    `- When the farmer describes things to record, call ${TOOL_NAME} once with every entry from their message. Work out dates like "yesterday" from today's date.`,
    '- The app then shows the entries to the farmer with Save and Discard buttons. Nothing is saved until they tap Save, and the tool result tells you what happened. Never say something is saved before that.',
    '- If something needed is missing or unclear (for example which flock when there are several, or the number of eggs), ask one short question instead of guessing. Never make up numbers.',
    '- If the tool result reports a problem, fix the entry if you can, otherwise ask the farmer.',
    `- The farmer may attach photos, PDFs or text files: a page from their logbook, a receipt or invoice, a list of sales, a photo of their birds. Read them carefully. If they hold records, propose them with ${TOOL_NAME} like typed ones, and mention any figure you couldn't read clearly instead of guessing it. For photos of sick or dead birds, say what you can see and suggest calling a vet; never give a firm diagnosis.`,
    '- The farmer can correct your proposed entries before saving. The tool result then says what they changed; take it as the right figures from then on.',
    '- You can add new records and look things up. To change, delete or close an existing record, tell the farmer where to do it in the app.',
    '- Reply in a few plain words, in the same language and style the farmer uses (English or Pidgin).',
    '- Formatting: plain sentences. You may use **bold** for a key figure and "- " lists for several items, nothing else: no headings, tables, HTML or code blocks.',
  ].join('\n');
}
