import { describe, expect, it } from 'vitest';
import type { Customer, Expense, FarmRecords, Flock, Payment, Sale } from '../domain/types';
import { checkEntries, describeEntry, saveEntry, type EntryContext } from './entries';
import { reportTool, runReport } from './reports';

const base = { farm_id: 'f', created_by: null, created_at: '', updated_at: '', deleted_at: null };
const flock: Flock = {
  ...base, id: 'a', name: 'Pen A', breed: 'Isa Brown', source: null, house: null, acquired_on: '2026-10-01',
  age_at_acquisition_days: 126, quantity: 100, status: 'active', closed_on: null, notes: null,
};
const customers: Customer[] = [{ ...base, id: 'c1', name: 'Mama Bisi', phone: null }];
const sale = (id: string, date: string, kobo: number, customer_id: string | null = 'c1'): Sale =>
  ({ ...base, id, date, category: 'eggs', description: null, quantity: 5, amount_kobo: kobo, customer_id, flock_id: null });
const expense = (date: string, category: string, kobo: number): Expense =>
  ({ ...base, id: `e${date}${category}`, date, category, amount_kobo: kobo, vendor: null, description: null, flock_id: null, source_table: null, source_id: null });
const payments: Payment[] = [{ ...base, id: 'p1', date: '2026-12-02', sale_id: 's1', amount_kobo: 1_000_000 }];

const records: FarmRecords = {
  flocks: [flock], egg_logs: [{ ...base, id: 'g', date: '2026-12-10', flock_id: 'a', collected: 90, broken: 3, dirty: 1 }],
  mortality_logs: [], feed_purchases: [], feed_usage: [], health_events: [], schedule_items: [], customers,
  sales: [sale('s1', '2026-12-01', 2_500_000), sale('s2', '2026-12-05', 1_500_000), sale('s3', '2026-12-06', 500_000, null)],
  payments, expenses: [expense('2026-12-03', 'Labour', 2_000_000), expense('2026-11-01', 'Rent', 9_000_000)], bird_sales: [],
};
const ctx = (canManage = true): EntryContext => ({ records, today: '2026-12-11', canManage, farmName: 'Test', crateSize: 30 });

describe('runReport', () => {
  it('works out profit for the period asked', () => {
    const r = runReport({ report: 'profit', from: '2026-12-01', to: '2026-12-31' }, ctx());
    expect(r.isError).toBeUndefined();
    expect(r.content).toContain('Income: ₦45,000');
    expect(r.content).toContain('Expenses: ₦20,000 (Labour ₦20,000)');
    expect(r.content).toContain('Profit: ₦25,000');
    expect(r.label).toBe('profit, 2026-12-01 to 2026-12-11');
  });

  it('defaults to the last 30 days and lists expenses', () => {
    const r = runReport({ report: 'expenses' }, ctx());
    expect(r.content).toMatch(/^Expenses 2026-11-12 to 2026-12-11: ₦20,000 in 1 records/);
    expect(r.content).not.toContain('Rent');
  });

  it('adds up what each customer still owes', () => {
    const r = runReport({ report: 'debts' }, ctx());
    expect(r.content).toContain('Owed by customers in total: ₦35,000');
    expect(r.content).toContain('Mama Bisi: ₦30,000 over 2 sales, oldest from 2026-12-01');
  });

  it('keeps money away from workers but answers egg questions', () => {
    expect(runReport({ report: 'profit' }, ctx(false))).toMatchObject({ isError: true, content: expect.stringMatching(/Only owners and managers/) });
    expect(runReport({ report: 'eggs', flock: 'pen a' }, ctx(false)).content).toContain('90 collected (3 crates and 0), 86 good, 3 broken, 1 dirty');
    const reports = (reportTool(false).parameters as { properties: { report: { enum: string[] } } }).properties.report.enum;
    expect(reports).not.toContain('profit');
  });
});

describe('new entry kinds', () => {
  it('adds a flock with its cost, like the form', async () => {
    const { entries, errors } = checkEntries({ entries: [{ type: 'flock', name: 'Batch B', birds: 500, breed: 'Isa Brown', cost_naira: 450000 }] }, ctx());
    expect(errors).toEqual([]);
    expect(describeEntry(entries[0]!, ctx()).title).toBe('New flock Batch B: 500 birds Isa Brown');
    const calls: [string, Record<string, unknown>, Record<string, unknown> | undefined][] = [];
    await saveEntry(entries[0]!, async (t, d, o) => { calls.push([t, d, o]); return { id: 'x' }; }, true);
    expect(calls[0]![0]).toBe('flocks');
    expect(calls[0]![1]).toMatchObject({ name: 'Batch B', quantity: 500, status: 'active', acquired_on: '2026-12-11' });
    expect(calls[0]![2]).toMatchObject({ cost: { kobo: 45_000_000, source: 'flock', flockId: calls[0]![1].id } });
  });

  it('refuses a second active flock with the same name', () => {
    expect(checkEntries({ entries: [{ type: 'flock', name: 'pen a', birds: 10 }] }, ctx()).errors[0]).toMatch(/already an active flock/);
  });

  it('spreads a payment over the oldest debts first', async () => {
    const { entries } = checkEntries({ entries: [{ type: 'payment', customer: 'bisi', amount_naira: 20000 }] }, ctx());
    expect(entries[0]).toMatchObject({ kind: 'payment', customerName: 'Mama Bisi', allocations: [{ saleId: 's1', kobo: 1_500_000 }, { saleId: 's2', kobo: 500_000 }] });
    const saved: unknown[] = [];
    await saveEntry(entries[0]!, async (t, d) => { saved.push([t, d]); return { id: 'x' }; }, true);
    expect(saved).toHaveLength(2);
    expect(checkEntries({ entries: [{ type: 'payment', customer: 'Mama Bisi', amount_naira: 40000 }] }, ctx()).errors[0]).toMatch(/owes only ₦30,000/);
  });

  it('keeps workers from adding flocks, customers and payments', () => {
    const { errors } = checkEntries({ entries: [{ type: 'flock', name: 'X', birds: 1 }, { type: 'customer', name: 'Y' }, { type: 'payment', customer: 'Mama Bisi', amount_naira: 1 }] }, ctx(false));
    expect(errors).toHaveLength(3);
    for (const e of errors) expect(e).toMatch(/only owners and managers/);
  });
});
