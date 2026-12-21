import { CaretRight, CurrencyCircleDollar, PencilSimple, Plus, Receipt, Trash, Users, WhatsappLogo } from '@phosphor-icons/react';
import { useMemo, useRef, useState } from 'react';
import { formatDay } from '../domain/dates';
import { saleReceipt, toCsv, whatsappLink } from '../domain/exports';
import { categoryKey, expenseBreakdown, profitAndLoss, saleBalance, salePaid } from '../domain/metrics';
import { formatMoney } from '../domain/money';
import type { Expense, Sale } from '../domain/types';
import { useFarm } from '../ui/farm';
import { saleCategoryLabel, useForms } from '../ui/forms';
import { FilterBar, matches, PERIOD_LABELS, periodRange, type Period } from '../ui/filters';
import { RecordCard, RecordCards, useRecordView, ViewToggle } from '../ui/records';
import { download, Empty, PageHead, Tile } from '../ui/kit';

type Tab = 'sales' | 'expenses' | 'owed' | 'customers';
const PAGE = 25;

const percent = (share: number) => (share > 0 && share < 0.01 ? '<1%' : `${Math.round(share * 100)}%`);

export default function Finance() {
  const { records, today, remove, workspace } = useFarm();
  const forms = useForms();
  const [tab, setTab] = useState<Tab>('sales');
  const [limit, setLimit] = useState(PAGE);
  const [query, setQuery] = useState('');
  const [period, setPeriod] = useState<Period>('all');
  const [kind, setKind] = useState('');

  const customer = useMemo(() => new Map(records.customers.map((c) => [c.id, c])), [records.customers]);
  const sales = useMemo(() => [...records.sales].sort((a, b) => b.date.localeCompare(a.date)), [records.sales]);
  const expenses = useMemo(() => [...records.expenses].sort((a, b) => b.date.localeCompare(a.date)), [records.expenses]);
  const range = useMemo(() => periodRange(period, today), [period, today]);
  const totals = useMemo(() => profitAndLoss(records, range.from, range.to), [records, range]);
  const groups = useMemo(() => expenseBreakdown(records.expenses, range.from, range.to), [records.expenses, range]);
  const owing = useMemo(
    () => sales.filter((s) => s.date >= range.from && s.date <= range.to && saleBalance(s, records.payments) > 0),
    [sales, records.payments, range],
  );
  const [view, setView] = useRecordView();
  const recordsTop = useRef<HTMLDivElement>(null);

  const buyerName = (sale: Sale) => (sale.customer_id ? customer.get(sale.customer_id)?.name : undefined) ?? 'Walk-in';
  const shownSales = sales.filter((s) => s.date >= range.from && s.date <= range.to && (!kind || s.category === kind)
    && matches(query, s.description, buyerName(s), saleCategoryLabel(s.category)));
  const shownExpenses = expenses.filter((e) => e.date >= range.from && e.date <= range.to && (!kind || categoryKey(e.category) === kind)
    && matches(query, e.category, e.description, e.vendor));
  const expenseCategories = [...new Map(expenses.map((e) => [categoryKey(e.category), e.category.trim() || 'Other']))].sort((a, b) => a[1].localeCompare(b[1]));
  const shownTotal = tab === 'sales'
    ? shownSales.reduce((n, s) => n + s.amount_kobo, 0)
    : shownExpenses.reduce((n, e) => n + e.amount_kobo, 0);
  const flockName = new Map(records.flocks.map((f) => [f.id, f.name]));

  const exportCsv = () => {
    const span = period === 'all' ? 'all' : `${range.from}-to-${range.to}`;
    if (tab === 'sales') {
      download(`pullet-sales-${span}.csv`, toCsv([
        ['Date', 'Category', 'Description', 'Quantity', 'Customer', 'Flock', 'Total (NGN)', 'Paid (NGN)', 'Balance (NGN)'],
        ...shownSales.map((s) => [s.date, saleCategoryLabel(s.category), s.description, s.quantity, buyerName(s), s.flock_id ? flockName.get(s.flock_id) : '',
          s.amount_kobo / 100, salePaid(s, records.payments) / 100, saleBalance(s, records.payments) / 100]),
      ]), 'text/csv;charset=utf-8');
    } else {
      download(`pullet-expenses-${span}.csv`, toCsv([
        ['Date', 'Category', 'Paid to', 'Note', 'Flock', 'Amount (NGN)'],
        ...shownExpenses.map((e) => [e.date, e.category, e.vendor, e.description, e.flock_id ? flockName.get(e.flock_id) : '', e.amount_kobo / 100]),
      ]), 'text/csv;charset=utf-8');
    }
  };
  const showCategory = (key: string) => {
    setTab('expenses');
    setKind(key);
    setQuery('');
    setLimit(PAGE);
    recordsTop.current?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };
  /** Opens a cost where it was entered: its own form, or the purchase, treatment or flock it belongs to. */
  const openExpense = (e: Expense): { label: string; run: () => void } | null => {
    const find = <T extends { id: string }>(rows: T[]) => rows.find((row) => row.id === e.source_id);
    if (!e.source_table) return { label: 'Edit', run: () => forms.open({ type: 'expense', record: e }) };
    if (e.source_table === 'feed_purchase') {
      const record = find(records.feed_purchases);
      return record ? { label: 'Edit feed purchase', run: () => forms.open({ type: 'feed-purchase', record }) } : null;
    }
    if (e.source_table === 'health_event') {
      const record = find(records.health_events);
      return record ? { label: 'Edit treatment', run: () => forms.open({ type: 'health', record }) } : null;
    }
    const record = find(records.flocks);
    return record ? { label: 'Edit flock', run: () => forms.open({ type: 'flock', record }) } : null;
  };
  const filtering = query.trim() !== '' || period !== 'all' || kind !== '';
  const filterBar = (count: number, noun: string, options: { value: string; label: string }[]) => (
    <FilterBar
      search={{ value: query, onChange: (v) => { setQuery(v); setLimit(PAGE); }, placeholder: tab === 'sales' ? 'Search customer or note' : 'Search category, payee or note' }}
      select={{ label: 'Category', value: kind, onChange: (v) => { setKind(v); setLimit(PAGE); }, options: [{ value: '', label: 'All categories' }, ...options] }}
      onExport={count > 0 ? exportCsv : undefined}
      summary={filtering ? <>{count} {noun}{count === 1 ? '' : 's'} · <strong className="num">{formatMoney(shownTotal)}</strong></> : undefined}
    />
  );
  const noMatch = (
    <div className="empty">
      <p>Nothing matches these filters.</p>
      <button type="button" className="btn btn-sm" onClick={() => { setQuery(''); setPeriod('all'); setKind(''); }}>Clear filters</button>
    </div>
  );

  const shareLink = (sale: Sale) => {
    const buyer = sale.customer_id ? customer.get(sale.customer_id) : undefined;
    return whatsappLink(
      saleReceipt({
        farmName: workspace.farm.name,
        date: sale.date,
        description: sale.description || `${sale.quantity} × ${saleCategoryLabel(sale.category)}`,
        amountKobo: sale.amount_kobo,
        paidKobo: salePaid(sale, records.payments),
        customer: buyer?.name,
      }),
      buyer?.phone,
    );
  };

  const saleLabel = (sale: Sale) => sale.description || `${sale.quantity} ${saleCategoryLabel(sale.category).toLowerCase()}`;

  return (
    <div className="stack-lg">
      <PageHead title="Finance">
        <button type="button" className="btn" onClick={() => forms.open({ type: 'expense' })}>Record expense</button>
        <button type="button" className="btn btn-primary" onClick={() => forms.open({ type: 'sale' })}><Plus size={18} weight="bold" />Record sale</button>
      </PageHead>

      <div>
        <select className="input" style={{ width: 'auto', maxWidth: '100%' }} aria-label="Period" value={period} onChange={(e) => { setPeriod(e.target.value as Period); setLimit(PAGE); }}>
          {(Object.keys(PERIOD_LABELS) as Period[]).map((p) => <option key={p} value={p}>{PERIOD_LABELS[p]}</option>)}
        </select>
      </div>

      <section className="grid-tiles" aria-label="Overall figures">
        <Tile label="Total sales" value={formatMoney(totals.revenueKobo)} />
        <Tile label="Total expenses" value={formatMoney(totals.expensesKobo)} />
        <Tile label={totals.profitKobo < 0 ? 'Overall loss' : 'Overall profit'} value={formatMoney(Math.abs(totals.profitKobo))} tone={totals.profitKobo < 0 ? 'neg' : undefined} note="Sales less everything spent" />
        <Tile label="Owed by customers" value={formatMoney(totals.owedKobo)} note={`${owing.length} unpaid sale${owing.length === 1 ? '' : 's'}`} />
      </section>

      <section className="card" aria-labelledby="money-went">
        <div className="card-head"><div><h2 id="money-went">Where your money went</h2><p className="card-sub">{PERIOD_LABELS[period]}. Tap one to see each expense.</p></div></div>
        <ul className="spend-list">
          {groups.map((g) => (
            <li key={g.key}>
              <button type="button" className="spend-row" disabled={g.kobo === 0} onClick={() => showCategory(g.key)}>
                <span className="spend-label">{g.label}</span>
                <span className="spend-bar" aria-hidden="true"><i style={{ width: `${g.share * 100}%` }} /></span>
                <span className="spend-amount num">{formatMoney(g.kobo)}</span>
                <span className="spend-share num muted">{percent(g.share)}</span>
                <CaretRight size={15} className="muted" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      </section>

      <div className="records-head" ref={recordsTop}>
      <div className="segments" role="tablist" aria-label="Finance records">
        {([['sales', 'Sales'], ['expenses', 'Expenses'], ['owed', `Owed (${owing.length})`], ['customers', 'Customers']] as [Tab, string][]).map(([id, label]) => (
          <button key={id} type="button" role="tab" className="segment" aria-selected={tab === id} onClick={() => { setTab(id); setLimit(PAGE); setKind(''); }}>{label}</button>
        ))}
      </div>

        {(tab === 'sales' || tab === 'expenses') && <ViewToggle view={view} onChange={setView} />}
      </div>

      <section className="card">
        {tab === 'sales' && (sales.length === 0 ? (
          <Empty icon={<CurrencyCircleDollar size={26} />} title="No sales yet" body="Record a sale to start tracking revenue and who owes you." />
        ) : (<>
          {filterBar(shownSales.length, 'sale', (['eggs', 'birds', 'manure', 'other'] as const).map((c) => ({ value: c, label: saleCategoryLabel(c) })))}
          {shownSales.length === 0 ? noMatch : view === 'cards' ? (
            <RecordCards>
              {shownSales.slice(0, limit).map((sale) => {
                const balance = saleBalance(sale, records.payments);
                return (
                  <RecordCard
                    key={sale.id}
                    title={saleLabel(sale)}
                    amount={formatMoney(sale.amount_kobo)}
                    sub={formatDay(sale.date)}
                    badge={balance > 0 ? <span className="badge warn">{formatMoney(balance)} owed</span> : <span className="badge good">Paid</span>}
                    details={[
                      ['Customer', buyerName(sale)],
                      ['Category', saleCategoryLabel(sale.category)],
                      [sale.category === 'eggs' ? 'Crates' : 'Quantity', sale.quantity.toLocaleString()],
                      [sale.category === 'eggs' ? 'Price per crate' : 'Price each', sale.quantity > 0 ? formatMoney(Math.round(sale.amount_kobo / sale.quantity / 100) * 100) : null],
                      ['Paid', balance > 0 ? formatMoney(salePaid(sale, records.payments)) : null],
                      ['Flock', sale.flock_id ? flockName.get(sale.flock_id) ?? 'Removed flock' : null],
                    ]}
                    actions={<>
                      <a className="btn btn-sm" href={shareLink(sale)} target="_blank" rel="noreferrer" aria-label={`Send receipt for ${saleLabel(sale)} on WhatsApp`}><WhatsappLogo size={16} />Receipt</a>
                      <button type="button" className="btn btn-sm" aria-label={`Edit ${saleLabel(sale)}`} onClick={() => forms.open({ type: 'sale', record: sale })}>Edit</button>
                      <button type="button" className="btn btn-sm" aria-label={`Delete ${saleLabel(sale)}`} onClick={() => void remove('sales', sale.id, 'Sale')}>Delete</button>
                    </>}
                  />
                );
              })}
            </RecordCards>
          ) : (
          <div className="table-wrap">
            <table className="rtable">
              <thead><tr><th>Date</th><th>Sale</th><th className="hide-sm">Customer</th><th className="r">Total</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {shownSales.slice(0, limit).map((sale) => {
                  const balance = saleBalance(sale, records.payments);
                  return (
                    <tr key={sale.id}>
                      <td className="nowrap">{formatDay(sale.date)}<span className="show-sm"> · {buyerName(sale)}</span></td>
                      <td className="c-main">{saleLabel(sale)}</td>
                      <td className="hide-sm">{buyerName(sale)}</td>
                      <td className="r c-end">{formatMoney(sale.amount_kobo)}</td>
                      <td className="c-end2">{balance > 0 ? <span className="badge warn">{formatMoney(balance)} owed</span> : <span className="badge good">Paid</span>}</td>
                      <td className="c-act">
                        <div className="actions">
                          <a className="btn btn-ghost btn-sm btn-icon" href={shareLink(sale)} target="_blank" rel="noreferrer" aria-label={`Send receipt for ${saleLabel(sale)} on WhatsApp`}><WhatsappLogo size={17} /></a>
                          <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label={`Edit ${saleLabel(sale)}`} onClick={() => forms.open({ type: 'sale', record: sale })}><PencilSimple size={17} /></button>
                          <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label={`Delete ${saleLabel(sale)}`} onClick={() => void remove('sales', sale.id, 'Sale')}><Trash size={17} /></button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          )}
        </>))}

        {tab === 'expenses' && (expenses.length === 0 ? (
          <Empty icon={<Receipt size={26} />} title="No expenses yet" body="Flock, feed and treatment costs appear here automatically. Add anything else, like wages or diesel." />
        ) : (<>
          {filterBar(shownExpenses.length, 'expense', expenseCategories.map(([value, label]) => ({ value, label })))}
          {shownExpenses.length === 0 ? noMatch : view === 'cards' ? (
            <RecordCards>
              {shownExpenses.slice(0, limit).map((expense) => {
                const edit = openExpense(expense);
                return (
                  <RecordCard
                    key={expense.id}
                    title={expense.category}
                    amount={formatMoney(expense.amount_kobo)}
                    sub={`${formatDay(expense.date)} · ${expense.flock_id ? flockName.get(expense.flock_id) ?? 'Removed flock' : 'Whole farm'}`}
                    details={[['Paid to', expense.vendor], ['Note', expense.description]]}
                    actions={<>
                      {edit && <button type="button" className="btn btn-sm" aria-label={expense.source_table ? undefined : `Edit ${expense.category} expense`} onClick={edit.run}>{edit.label}</button>}
                      {!expense.source_table && <button type="button" className="btn btn-sm" aria-label={`Delete ${expense.category} expense`} onClick={() => void remove('expenses', expense.id, 'Expense')}>Delete</button>}
                    </>}
                  />
                );
              })}
            </RecordCards>
          ) : (
          <div className="table-wrap">
            <table className="rtable">
              <thead><tr><th>Date</th><th>Category</th><th className="hide-sm">Details</th><th className="r">Amount</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {shownExpenses.slice(0, limit).map((expense) => {
                  const edit = openExpense(expense);
                  return (
                    <tr key={expense.id}>
                      <td className="nowrap">{formatDay(expense.date)}{(expense.description || expense.vendor) && <span className="show-sm"> · {expense.description || expense.vendor}</span>}</td>
                      <td className="c-main">{expense.category}</td>
                      <td className="hide-sm">{expense.description || expense.vendor || '–'}</td>
                      <td className="r c-end">{formatMoney(expense.amount_kobo)}</td>
                      <td className="c-act">
                        <div className="actions">
                          {edit && <button type="button" className="btn btn-ghost btn-sm btn-icon" title={edit.label} aria-label={expense.source_table ? `${edit.label}: ${expense.description ?? expense.category}` : `Edit ${expense.category} expense`} onClick={edit.run}><PencilSimple size={17} /></button>}
                          {!expense.source_table && <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label={`Delete ${expense.category} expense`} onClick={() => void remove('expenses', expense.id, 'Expense')}><Trash size={17} /></button>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          )}
        </>))}

        {tab === 'owed' && (owing.length === 0 ? (
          <Empty icon={<CurrencyCircleDollar size={26} />} title="Nobody owes you" body="Sales on credit will appear here until they’re paid." />
        ) : (
          <ul className="list">
            {owing.map((sale) => {
              const buyer = sale.customer_id ? customer.get(sale.customer_id) : undefined;
              return (
                <li key={sale.id}>
                  <div className="grow">
                    <strong>{buyer?.name ?? 'Walk-in customer'}</strong>
                    <div className="small muted">{saleLabel(sale)} · {formatDay(sale.date)}</div>
                  </div>
                  <strong className="num nowrap">{formatMoney(saleBalance(sale, records.payments))}</strong>
                  <a className="btn btn-ghost btn-sm btn-icon" href={shareLink(sale)} target="_blank" rel="noreferrer" aria-label={`Send reminder to ${buyer?.name ?? 'customer'} on WhatsApp`}><WhatsappLogo size={17} /></a>
                  <button type="button" className="btn btn-sm" onClick={() => forms.open({ type: 'payment', sale })}>Record payment</button>
                </li>
              );
            })}
          </ul>
        ))}

        {((tab === 'sales' && shownSales.length > limit) || (tab === 'expenses' && shownExpenses.length > limit)) && (

          <div className="card-pad"><button type="button" className="btn btn-block" onClick={() => setLimit(limit + PAGE)}>Show more</button></div>
        )}

        {tab === 'customers' && (
          <>
            <div className="card-head"><h2>Customers</h2><button type="button" className="btn btn-sm" onClick={() => forms.open({ type: 'customer' })}><Plus size={15} />Add</button></div>
            {records.customers.length === 0 ? (
              <Empty icon={<Users size={26} />} title="No customers yet" body="Save regular buyers to track what they owe and send receipts on WhatsApp." />
            ) : (
              <ul className="list" style={{ marginTop: 8 }}>
                {records.customers.map((c) => {
                  const theirs = records.sales.filter((s) => s.customer_id === c.id);
                  const owed = theirs.reduce((n, s) => n + saleBalance(s, records.payments), 0);
                  return (
                    <li key={c.id}>
                      <div className="grow">
                        <strong>{c.name}</strong>
                        <div className="small muted">{c.phone ?? 'No phone'} · {theirs.length} sale{theirs.length === 1 ? '' : 's'}</div>
                      </div>
                      {owed > 0 && <span className="badge warn">{formatMoney(owed)} owed</span>}
                      <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label={`Edit ${c.name}`} onClick={() => forms.open({ type: 'customer', record: c })}><PencilSimple size={17} /></button>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </section>
    </div>
  );
}
