import { ArrowDownRight, ArrowUpRight, CaretRight, ChartBar, Info } from '@phosphor-icons/react';
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  customerStats, dataGaps, flockStats, forecast, FORECAST_DAYS, hasComparison, insights, layingCurve, openBook, operating, OVERDUE_DAYS,
  previousPeriod, profitBridge, receivables, trend, whatIf, type Book, type FlockStats, type Insight, type Operating, type TrendPoint,
} from '../domain/analytics';
import { addDays, formatDay, formatDayShort } from '../domain/dates';
import { crateEconomics } from '../domain/metrics';
import { MIN_PAYBACK_DAYS, payback, paybackBasis, type PaybackBasis } from '../domain/payback';
import { formatMoney, formatMoneyShort, koboToInput, parseNaira } from '../domain/money';
import { BarChart, DivergingBars, LineChart, RankedBars } from '../ui/charts';
import { useFarm } from '../ui/farm';
import { DecimalField, Empty, Field, MoneyField, PageHead, Tile, type Delta } from '../ui/kit';

type Preset = '30' | '90' | '365' | 'custom';
type Tab = 'profit' | 'production' | 'sales' | 'forecast' | 'what-if';

const TABS: [Tab, string][] = [['profit', 'Profit'], ['production', 'Production'], ['sales', 'Sales'], ['forecast', 'Forecast'], ['what-if', 'What if']];
const FLOCK_COLORS = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)'];

/** To the nearest naira. Kobo in an average or an estimate is noise. */
const naira = (kobo: number) => formatMoney(Math.round(kobo / 100) * 100);
const signed = (kobo: number) => `${kobo > 0 ? '+' : ''}${naira(kobo)}`;
const pct = (fraction: number | null, digits = 0) => (fraction === null ? '–' : `${(fraction * 100).toFixed(digits)}%`);
const count = (n: number) => Math.round(n).toLocaleString();

/** Change on the earlier period. Null when there's nothing fair to compare with. */
function change(now: number, before: number | null, goodWhenUp: boolean | null): Delta | undefined {
  if (before === null || before === 0) return undefined;
  const percent = Math.round(((now - before) / Math.abs(before)) * 100);
  if (percent === 0 || Math.abs(percent) > 300) return undefined;
  return {
    text: `${percent > 0 ? '+' : '−'}${Math.abs(percent)}%`,
    tone: goodWhenUp === null ? undefined : (percent > 0) === goodWhenUp ? 'good' : 'bad',
    label: `${percent > 0 ? 'up' : 'down'} ${Math.abs(percent)}% on the period before`,
  };
}

export default function Analytics() {
  const { records, today, workspace } = useFarm();
  const crateSize = workspace.farm.crate_size;
  const [preset, setPreset] = useState<Preset>('30');
  const [customFrom, setCustomFrom] = useState(addDays(today, -59));
  const [customTo, setCustomTo] = useState(today);
  const [flockId, setFlockId] = useState('');
  const [tab, setTab] = useState<Tab>('profit');

  // A date input can be emptied, so fall back to today rather than break the sums.
  const start = customFrom || today;
  const end = customTo || today;
  const [from, to] = preset === 'custom'
    ? (start <= end ? [start, end] : [end, start])
    : [addDays(today, 1 - Number(preset)), today];

  const book = useMemo(() => openBook(records, { today, crateSize, flockId: flockId || null }), [records, today, crateSize, flockId]);
  const view = useMemo(() => {
    const [beforeFrom, beforeTo] = previousPeriod(from, to);
    return {
      now: operating(book, from, to),
      before: hasComparison(book, from, to) ? operating(book, beforeFrom, beforeTo) : null,
      crate: crateEconomics(book.records, from, to, book.crateSize, book.feedCost),
      insights: insights(book, from, to),
      gaps: dataGaps(book, from, to),
    };
  }, [book, from, to]);
  const points = useMemo(() => trend(book, from, to), [book, from, to]);

  if (records.flocks.length === 0) {
    return (
      <div className="stack-lg">
        <PageHead title="Analytics" sub={workspace.farm.name} />
        <section className="card" data-tour="analytics">
          <Empty
            icon={<ChartBar size={26} />}
            title="Nothing to analyse yet"
            body="Add a flock and log eggs, feed and sales. Figures appear here as soon as there are records."
            action={<Link to="/app/flocks" className="btn btn-primary">Go to flocks</Link>}
          />
        </section>
      </div>
    );
  }

  const { now, before, crate } = view;
  const costs = now.feedKobo + now.runningKobo;
  const beforeCosts = before ? before.feedKobo + before.runningKobo : null;

  return (
    <div className="stack-lg">
      <PageHead title="Analytics" sub={`${workspace.farm.name} · ${formatDay(from)} to ${formatDay(to)}`} />

      <div className="stack no-print" style={{ gap: 10 }}>
        <div className="analytics-filters">
          <div className="segments" role="group" aria-label="Analytics period">
            {([['30', '30 days'], ['90', '90 days'], ['365', '12 months'], ['custom', 'Custom']] as [Preset, string][]).map(([id, label]) => (
              <button key={id} type="button" className="segment" aria-pressed={preset === id} onClick={() => setPreset(id)}>{label}</button>
            ))}
          </div>
          <label className="sr-only" htmlFor="analytics-flock">Flock</label>
          <select id="analytics-flock" className="input filter-select" value={flockId} onChange={(e) => setFlockId(e.target.value)}>
            <option value="">All flocks</option>
            {records.flocks.map((f) => <option key={f.id} value={f.id}>{f.name}{f.status === 'closed' ? ' (closed)' : ''}</option>)}
          </select>
        </div>
        {preset === 'custom' && (
          <div className="field-row" style={{ maxWidth: 420 }}>
            <Field label="From" type="date" value={customFrom} onChange={setCustomFrom} max={today} />
            <Field label="To" type="date" value={customTo} onChange={setCustomTo} max={today} />
          </div>
        )}
      </div>

      <section className="grid-tiles" aria-label="Key figures" data-wrap>
        <Tile label={now.profitKobo < 0 ? 'Operating loss' : 'Operating profit'} value={naira(now.profitKobo)} tone={now.profitKobo < 0 ? 'neg' : undefined} delta={change(now.profitKobo, before?.profitKobo ?? null, true)} note={now.revenueKobo > 0 ? `${pct(now.profitKobo / now.revenueKobo)} of sales` : 'No sales in this period'} />
        <Tile label="Sales" value={naira(now.revenueKobo)} delta={change(now.revenueKobo, before?.revenueKobo ?? null, true)} note={`${count(now.crates)} crates of eggs`} />
        <Tile label="Feed and running costs" value={naira(costs)} delta={change(costs, beforeCosts, null)} note={costs > 0 ? `Feed is ${pct(now.feedKobo / costs)} of it` : 'None recorded'} />
        <Tile label="Cost to produce a crate" value={crate.costPerCrateKobo === null ? '–' : naira(crate.costPerCrateKobo)} note={crate.pricePerCrateKobo === null ? 'Laying flocks only' : `Laying flocks only. Sells at ${naira(crate.pricePerCrateKobo)}`} />
      </section>

      {view.gaps.length > 0 && (
        <div className="notice warn" role="note">
          <strong>Some records are missing</strong>
          <ul className="plain-list">{view.gaps.map((g) => <li key={g}>{g}</li>)}</ul>
        </div>
      )}

      <section className="card" aria-labelledby="insights">
        <div className="card-head"><h2 id="insights">What matters most</h2></div>
        {view.insights.length === 0
          ? <p className="card-pad muted">Nothing stands out in this period.</p>
          : <ul className="list" style={{ marginTop: 10 }}>{view.insights.map((i) => <InsightRow key={i.id} insight={i} />)}</ul>}
        {!before && <p className="small muted card-pad insight-foot">{book.firstDay ? `Comparisons start once records cover the whole period before. Yours begin on ${formatDay(book.firstDay)}.` : 'Log eggs, feed or sales to see comparisons.'}</p>}
      </section>

      <div className="segments" role="tablist" aria-label="Analysis">
        {TABS.map(([id, label]) => (
          <button key={id} type="button" role="tab" id={`tab-${id}`} aria-controls="analysis" className="segment" aria-selected={tab === id} onClick={() => setTab(id)}>{label}</button>
        ))}
      </div>

      <div className="stack-lg" role="tabpanel" id="analysis" aria-labelledby={`tab-${tab}`}>
        {tab === 'profit' && <Profit now={now} before={before} points={points} oneFlock={!!flockId} />}
        {tab === 'production' && <Production book={book} from={from} to={to} />}
        {tab === 'sales' && <Sales book={book} from={from} to={to} points={points} />}
        {tab === 'forecast' && <Outlook book={book} />}
        {tab === 'what-if' && <><MoneyBack /><WhatIf now={now} /></>}
      </div>
    </div>
  );
}

function InsightRow({ insight }: { insight: Insight }) {
  const Icon = insight.tone === 'good' ? ArrowUpRight : insight.tone === 'bad' ? ArrowDownRight : Info;
  const body = (
    <>
      <span className={`icon-chip ${insight.tone === 'good' ? 'good' : insight.tone === 'bad' ? 'critical' : ''}`} aria-hidden="true"><Icon size={18} weight="bold" /></span>
      <div className="grow"><strong>{insight.title}</strong><div className="small muted">{insight.detail}</div></div>
    </>
  );
  return (
    <li className="alert-row">
      {insight.to ? <Link className="row-link" to={insight.to}>{body}<CaretRight size={16} aria-hidden="true" /></Link> : body}
    </li>
  );
}

function Card({ title, sub, children }: { title: string; sub?: ReactNode; children: ReactNode }) {
  return (
    <section className="card card-pad stack" aria-label={title}>
      <div><h2>{title}</h2>{sub && <p className="card-sub">{sub}</p>}</div>
      {children}
    </section>
  );
}

const weekly = (points: TrendPoint[]) => points.length > 0 && points[0]!.to === addDays(points[0]!.from, 6);
const spanLabels = (points: TrendPoint[]) => points.map((p) => `${formatDayShort(p.from)} to ${formatDayShort(p.to)}`);

function Profit({ now, before, points, oneFlock }: { now: Operating; before: Operating | null; points: TrendPoint[]; oneFlock: boolean }) {
  const steps = before ? profitBridge(now, before) : [];
  const every = weekly(points) ? 'week' : 'month';
  return (
    <>
      <Card title="Why profit changed" sub={before ? `${naira(before.profitKobo)} in the period before, ${naira(now.profitKobo)} in this one: ${signed(now.profitKobo - before.profitKobo)}` : undefined}>
        {!before ? <p className="muted">This needs records covering the whole period before. Try a shorter period.</p>
          : steps.length === 0 ? <p className="muted">Nothing changed between the two periods.</p>
            : <DivergingBars items={steps.map((s) => ({ label: s.label, value: s.kobo }))} format={signed} />}
      </Card>
      <div className="grid-2">
        <Card title={`Sales and costs by ${every}`}>
          <BarChart
            labels={points.map((p) => p.label)} fullLabels={spanLabels(points)}
            series={[
              { name: 'Sales', color: 'var(--chart-1)', values: points.map((p) => p.operating.revenueKobo) },
              { name: 'Costs', color: 'var(--chart-2)', values: points.map((p) => p.operating.feedKobo + p.operating.runningKobo) },
            ]}
            format={naira} axisFormat={formatMoneyShort} caption={`Sales against feed and running costs for each ${every}.`}
          />
        </Card>
        <Card title="Crate price against crate cost">
          <CratePrices points={points} every={every} />
        </Card>
      </div>
      <p className="small muted">
        Operating profit is sales, less feed eaten at the price paid for it, less running costs such as labour, power and medicine. Buying birds is left out. Reports counts feed when it’s bought, so its profit will differ.
        {oneFlock && ' With one flock chosen, only sales and costs linked to it are counted.'}
      </p>
    </>
  );
}

function CratePrices({ points, every }: { points: TrendPoint[]; every: string }) {
  if (!points.some((p) => p.crate.costPerCrateKobo !== null || p.crate.pricePerCrateKobo !== null)) return <p className="muted">Appears once eggs are logged or sold.</p>;
  return (
    <LineChart
      labels={points.map((p) => p.label)} fullLabels={spanLabels(points)}
      series={[
        { name: 'Selling price', color: 'var(--chart-1)', values: points.map((p) => p.crate.pricePerCrateKobo) },
        { name: 'Cost to produce', color: 'var(--chart-2)', values: points.map((p) => p.crate.costPerCrateKobo) },
      ]}
      height={240} format={naira} axisFormat={formatMoneyShort} caption={`Average selling price and cost of a crate for each ${every}.`}
    />
  );
}

/** Each row says which direction is better, so the best flock can be marked. */
const FLOCK_ROWS: { label: string; value: (s: FlockStats) => number | null; show: (v: number) => string; best?: 'high' | 'low' }[] = [
  { label: 'Birds alive', value: (s) => s.birds, show: count },
  { label: 'Age in weeks', value: (s) => Math.floor(s.ageDays / 7), show: count },
  { label: 'Laying rate', value: (s) => s.layingRate, show: (v) => pct(v, 1), best: 'high' },
  { label: 'Feed per bird a day', value: (s) => s.feedGrams, show: (v) => `${count(v)} g` },
  { label: 'Feed per crate', value: (s) => s.feedKgPerCrate, show: (v) => `${v.toFixed(1)} kg`, best: 'low' },
  { label: 'Deaths', value: (s) => s.deaths, show: count },
  { label: 'Deaths, share of flock', value: (s) => s.mortality, show: (v) => pct(v, 1), best: 'low' },
  { label: 'Broken eggs', value: (s) => s.brokenRate, show: (v) => pct(v, 1), best: 'low' },
  { label: 'Egg value less feed, per bird', value: (s) => s.marginPerBirdKobo, show: naira, best: 'high' },
];

function Production({ book, from, to }: { book: Book; from: string; to: string }) {
  const stats = useMemo(() => book.flocks.map((f) => flockStats(book, f, from, to)).filter((s) => s !== null), [book, from, to]);
  const curve = useMemo(() => layingCurve(book), [book]);
  // Colour belongs to the flock, worked out from the whole farm, so filtering never repaints it.
  const colored = useMemo(() => {
    const laying = new Set(book.farm.egg_logs.map((l) => l.flock_id));
    return book.farm.flocks.filter((f) => laying.has(f.id)).sort((a, b) => b.acquired_on.localeCompare(a.acquired_on)).slice(0, FLOCK_COLORS.length).map((f) => f.id);
  }, [book]);
  const shown = curve.series.filter((s) => book.flockId !== null || colored.includes(s.flock.id));
  const hidden = curve.series.length - shown.length;
  return (
    <>
      <Card title="Laying rate by age" sub="Eggs per bird each day, lined up by the flock’s age in weeks, so flocks can be compared at the same stage">
        {shown.length === 0 ? <p className="muted">Appears once eggs are logged.</p> : (
          <>
            <LineChart
              labels={curve.weeks.map(String)} fullLabels={curve.weeks.map((w) => `Week ${w}`)}
              series={shown.map((s) => ({ name: s.flock.name, color: FLOCK_COLORS[Math.max(0, colored.indexOf(s.flock.id))]!, values: s.values }))}
              height={260} format={(v) => pct(v, 1)} axisFormat={(v) => pct(v)} caption="Weekly laying rate for each flock by age in weeks."
            />
            {hidden > 0 && <p className="small muted">Showing your {shown.length} newest laying flocks. Choose a flock above to see an older one.</p>}
          </>
        )}
      </Card>
      <section className="card" aria-label="Flocks side by side">
        <div className="card-head"><h2>Flocks side by side</h2></div>
        {stats.length === 0 ? <p className="card-pad muted">No flock was on the farm in this period.</p> : (
          <div className="table-wrap" style={{ marginTop: 8 }} tabIndex={0} role="group" aria-label="Flock comparison table">
            <table>
              <thead><tr><th scope="col">Measure</th>{stats.map((s) => <th key={s.flock.id} scope="col" className="r">{s.flock.name}</th>)}</tr></thead>
              <tbody>
                {FLOCK_ROWS.map((row) => {
                  const values = stats.map(row.value);
                  const known = values.filter((v): v is number => v !== null);
                  const best = row.best && known.length > 1 && new Set(known).size > 1 ? (row.best === 'high' ? Math.max(...known) : Math.min(...known)) : null;
                  return (
                    <tr key={row.label}>
                      <td>{row.label}</td>
                      {values.map((v, i) => (
                        <td key={stats[i]!.flock.id} className="r">
                          {v !== null && v === best ? <strong>{row.show(v)}<span className="sr-only"> (best)</span></strong> : v === null ? '–' : row.show(v)}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="small muted card-pad">The best figure in a row is in bold. Egg value uses your farm’s average selling price in this period.</p>
      </section>
    </>
  );
}

function Sales({ book, from, to, points }: { book: Book; from: string; to: string; points: TrendPoint[] }) {
  const customers = useMemo(() => customerStats(book, from, to), [book, from, to]);
  const owed = useMemo(() => receivables(book), [book]);
  return (
    <>
      <section className="card" aria-label="Customers">
        <div className="card-head"><h2>Customers</h2></div>
        {customers.length === 0 ? <p className="card-pad muted">No sales in this period.</p> : (
          <div className="table-wrap" style={{ marginTop: 8 }} tabIndex={0} role="group" aria-label="Customer table">
            <table>
              <thead><tr><th scope="col">Customer</th><th scope="col" className="r">Sales</th><th scope="col" className="r hide-sm">Share</th><th scope="col" className="r hide-sm">Per crate</th><th scope="col" className="r">Days to pay</th><th scope="col" className="r">Owes now</th></tr></thead>
              <tbody>
                {customers.slice(0, 10).map((c) => (
                  <tr key={c.id ?? 'none'}>
                    <td>{c.name}</td>
                    <td className="r">{naira(c.revenueKobo)}</td>
                    <td className="r hide-sm">{pct(c.share)}</td>
                    <td className="r hide-sm">{c.cratePriceKobo === null ? '–' : naira(c.cratePriceKobo)}</td>
                    <td className="r">{c.daysToPay === null ? '–' : c.daysToPay < 0.5 ? 'Same day' : c.daysToPay.toFixed(0)}</td>
                    <td className="r">{c.owedKobo > 0 ? naira(c.owedKobo) : '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="small muted card-pad">{customers.length > 10 ? `Showing the top 10 of ${customers.length}. ` : ''}Days to pay covers money already received, so a customer who hasn’t paid yet can look quicker than they are.</p>
      </section>
      <div className="grid-2">
        <Card title="Average crate price">
          {points.some((p) => p.crate.pricePerCrateKobo !== null) ? (
            <LineChart
              labels={points.map((p) => p.label)} fullLabels={spanLabels(points)}
              series={[{ name: 'Crate price', color: 'var(--chart-1)', values: points.map((p) => p.crate.pricePerCrateKobo) }]}
              height={240} format={naira} axisFormat={formatMoneyShort} caption="Average selling price of a crate over time."
            />
          ) : <p className="muted">Appears once eggs are sold.</p>}
        </Card>
        <Card title="Money owed today" sub={owed.totalKobo > 0 ? `${naira(owed.totalKobo)} in all, ${naira(owed.overdueKobo)} of it for over ${OVERDUE_DAYS} days` : undefined}>
          {owed.totalKobo === 0 ? <p className="muted">Nobody owes you anything.</p> : (
            <>
              <RankedBars items={owed.buckets.map((b) => ({ label: b.label, value: b.kobo }))} format={naira} keepOrder />
              {owed.overdue.length > 0 && (
                <ul className="plain-list small">
                  {owed.overdue.slice(0, 5).map((o) => <li key={o.id ?? 'none'}>{o.name}: {naira(o.owedKobo)}, oldest from {o.oldestDays} days ago</li>)}
                </ul>
              )}
              <Link to="/app/finance" className="btn btn-sm" style={{ justifySelf: 'start' }}>See unpaid sales</Link>
            </>
          )}
        </Card>
      </div>
    </>
  );
}

const HISTORY_DAYS = 28;

function Outlook({ book }: { book: Book }) {
  const plan = useMemo(() => forecast(book), [book]);
  const { eggs, cash, feed } = plan;
  const chart = useMemo(() => {
    if (!eggs) return null;
    const past = Array.from({ length: HISTORY_DAYS }, (_, i) => addDays(book.today, i + 1 - HISTORY_DAYS));
    const logged = new Map<string, number>();
    for (const rows of book.days.values()) for (const r of rows) if (r.collected !== null) logged.set(r.date, (logged.get(r.date) ?? 0) + r.collected);
    const dates = [...past, ...eggs.daily.map((d) => d.date)];
    const gap = past.map(() => null);
    return {
      labels: dates.map(formatDayShort), fullLabels: dates.map(formatDay),
      logged: [...past.map((d) => logged.get(d) ?? null), ...eggs.daily.map(() => null)],
      expected: [...gap, ...eggs.daily.map((d) => Math.round(d.expected))],
      low: [...gap, ...eggs.daily.map((d) => Math.round(d.low))],
      high: [...gap, ...eggs.daily.map((d) => Math.round(d.high))],
    };
  }, [eggs, book]);
  const crates = (n: number) => count(n / book.crateSize);
  return (
    <>
      <Card title={`Eggs in the next ${FORECAST_DAYS} days`} sub={eggs ? `About ${crates(eggs.expected)} crates, likely between ${crates(eggs.low)} and ${crates(eggs.high)}` : undefined}>
        {chart ? (
          <LineChart
            labels={chart.labels} fullLabels={chart.fullLabels}
            series={[
              { name: 'Logged', color: 'var(--chart-1)', values: chart.logged },
              { name: 'Expected', color: 'var(--chart-1)', values: chart.expected, dashed: true },
            ]}
            band={{ name: 'Likely range', low: chart.low, high: chart.high, color: 'var(--chart-1)' }}
            height={260} format={count} caption="Eggs logged each day, then the expected number with its likely range."
          />
        ) : <p className="muted">A forecast needs at least two weeks of egg logs.</p>}
      </Card>
      <div className="grid-2">
        <section className="card" aria-label="Cash in the next 30 days">
          <div className="card-head"><h2>Cash in the next {FORECAST_DAYS} days</h2></div>
          {cash ? (
            <div className="table-wrap">
              <table className="statement">
                <tbody>
                  <tr><td>Egg sales at {naira(cash.cratePriceKobo)} a crate</td><td className="r">{naira(cash.salesKobo.expected)}</td></tr>
                  <tr><td>Feed to buy</td><td className="r">{naira(-cash.feedKobo)}</td></tr>
                  <tr><td>Running costs at your recent average</td><td className="r">{naira(-cash.runningKobo)}</td></tr>
                  <tr className="total"><td>Left over</td><td className={`r ${cash.netKobo.expected < 0 ? 'neg' : 'pos'}`}>{naira(cash.netKobo.expected)}</td></tr>
                </tbody>
              </table>
              <p className="small muted card-pad">Likely between {naira(cash.netKobo.low)} and {naira(cash.netKobo.high)}, if every good egg is sold and paid for. Bird sales, new birds and money already owed to you aren’t included.</p>
            </div>
          ) : <p className="card-pad muted">Not available yet. The reasons are below.</p>}
        </section>
        <section className="card" aria-label="Feed needed">
          <div className="card-head"><h2>Feed needed</h2></div>
          {feed.length === 0 ? <p className="card-pad muted">Appears once a week of feed use is logged.</p> : (
            <div className="table-wrap" style={{ marginTop: 8 }} tabIndex={0} role="group" aria-label="Feed needed table">
              <table>
                <thead><tr><th scope="col">Feed</th><th scope="col" className="r">Need</th><th scope="col" className="r">In store</th>{!book.flockId && <th scope="col" className="r">To buy</th>}</tr></thead>
                <tbody>
                  {feed.map((f) => (
                    <tr key={f.type}>
                      <td>{f.type}</td><td className="r">{count(f.needKg)} kg</td><td className="r">{count(f.stockKg)} kg</td>
                      {!book.flockId && <td className="r">{f.buyKg === 0 ? 'None' : `${count(f.buyKg)} kg`}{f.buyKobo ? <div className="small muted">{naira(f.buyKobo)}</div> : null}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
      <div className="small muted">
        <p>The forecast assumes each flock keeps laying at its rate over the last 14 logged days. It can’t foresee illness, or birds coming into or out of lay. The range reflects how much your own figures have moved lately, including the last three days.</p>
        {plan.notes.length > 0 && <ul className="plain-list">{plan.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
      </div>
    </>
  );
}

function MoneyBack() {
  const { records, today, workspace } = useFarm();
  const { crate_size: crateSize, daily_feed: dailyFeed } = workspace.farm;
  // Always the whole farm: feed stock and wages are shared, so one flock has no fair share of them.
  const basis = useMemo(() => paybackBasis(openBook(records, { today, crateSize }), dailyFeed), [records, today, crateSize, dailyFeed]);
  if (!basis) {
    return <Card title="Get your money back"><p className="muted">This needs {MIN_PAYBACK_DAYS} days of egg, feed or sales records to work out your weekly costs.</p></Card>;
  }
  return <MoneyBackForm basis={basis} />;
}

function MoneyBackForm({ basis }: { basis: PaybackBasis }) {
  const [price, setPrice] = useState(basis.priceKobo === null ? '' : koboToInput(Math.round(basis.priceKobo / 100) * 100));
  const [crates, setCrates] = useState(basis.cratesPerWeek === null ? '' : String(basis.cratesPerWeek < 10 ? Math.round(basis.cratesPerWeek * 10) / 10 : Math.round(basis.cratesPerWeek)));
  const result = payback(basis, parseNaira(price) ?? 0, Number(crates.replace(/,/g, '')));
  const recovered = basis.toRecoverKobo <= 0;
  return (
    <Card title="Get your money back" sub="Enter the price you want to sell at to see how long it takes to recover everything you’ve spent. Covers the whole farm.">
      <div className="what-if">
        <div className="stack">
          <div className="field-row" style={{ alignItems: 'start' }}>
            <MoneyField label="Price per crate" value={price} onChange={setPrice} />
            <DecimalField label="Crates sold a week" value={crates} onChange={setCrates} hint={basis.cratesPerWeek === null ? undefined : `You’ve been laying about ${count(basis.cratesPerWeek)}`} />
          </div>
          <table className="statement">
            <tbody>
              <tr><td>Spent so far, birds included</td><td className="r">{naira(basis.spentKobo)}</td></tr>
              <tr><td>Less sales so far</td><td className="r">{naira(basis.salesKobo)}</td></tr>
              {basis.feedInStoreKobo > 0 && <tr><td>Less feed still in store</td><td className="r">{naira(basis.feedInStoreKobo)}</td></tr>}
              <tr className="total"><td>{recovered ? 'Ahead by' : 'Still to recover'}</td><td className="r">{naira(Math.abs(basis.toRecoverKobo))}</td></tr>
              <tr><td>Feed and running costs a week</td><td className="r">{naira(basis.weeklyCostKobo)}</td></tr>
            </tbody>
          </table>
        </div>
        <div className="payback-result" role="status">
          {!result ? <p className="muted">Enter a price and the crates you sell in a week.</p> : (
            <>
              <div className="tile-label">{recovered ? 'Your money is back' : result.weeks === null ? 'At this price' : 'You recover your money in'}</div>
              <div className={`what-if-figure num ${result.weeklyProfitKobo <= 0 ? 'neg' : ''}`}>
                {recovered ? (result.weeklyProfitKobo > 0 ? 'All profit now' : 'But this price loses money')
                  : result.weeks === null ? 'You never recover it'
                  : result.doneOn === null ? 'Over 10 years'
                  : `About ${result.weeks} week${result.weeks === 1 ? '' : 's'}`}
              </div>
              {!recovered && result.doneOn && <p className="small muted">Around {formatDay(result.doneOn)}</p>}
              <dl className="payback-lines">
                <div><dt>{result.profitPerCrateKobo < 0 ? 'Loss on each crate' : 'Profit on each crate'}</dt><dd className="num">{naira(Math.abs(result.profitPerCrateKobo))}</dd></div>
                <div><dt>{result.weeklyProfitKobo < 0 ? 'Loss a week' : result.weeks ? 'Profit a week after that' : 'Profit a week'}</dt><dd className="num">{naira(Math.abs(result.weeklyProfitKobo))}</dd></div>
                <div><dt>Sell above</dt><dd className="num">{naira(result.costPerCrateKobo)}</dd></div>
              </dl>
            </>
          )}
        </div>
      </div>
      {basis.notes.map((note) => <p className="notice warn" key={note}>{note}</p>)}
      <p className="small muted">Assumes laying and costs stay as they are now, though older birds lay less. Costs cover every flock, including any not laying yet, so “Sell above” can be higher than the cost to produce a crate. Sales on credit count as sales.</p>
    </Card>
  );
}

function WhatIf({ now }: { now: Operating }) {
  const [egg, setEgg] = useState(0);
  const [feed, setFeed] = useState(0);
  const [lay, setLay] = useState(0);
  const profit = whatIf(now, { feedPct: feed, eggPct: egg, layPct: lay });
  const difference = profit - now.profitKobo;
  if (now.eggKobo === 0 && now.feedKobo === 0) {
    return <Card title="What if prices or laying changed?"><p className="muted">This needs egg sales or feed use in the period. Try a longer one.</p></Card>;
  }
  return (
    <Card title="What if prices or laying changed?" sub="Replays the period you chose with different numbers. Everything else stays the same.">
      <div className="what-if">
        <div className="stack">
          <Slider label="Egg price" value={egg} onChange={setEgg} detail={now.crates > 0 ? `${naira((now.eggKobo / now.crates) * (1 + egg / 100))} a crate` : undefined} />
          <Slider label="Feed price" value={feed} onChange={setFeed} detail={`${naira(now.feedKobo * (1 + feed / 100))} on feed`} />
          <Slider label="Eggs laid" value={lay} onChange={setLay} detail={`${count(now.crates * (1 + lay / 100))} crates sold`} />
          <button type="button" className="btn btn-sm" style={{ justifySelf: 'start' }} disabled={egg === 0 && feed === 0 && lay === 0} onClick={() => { setEgg(0); setFeed(0); setLay(0); }}>Reset</button>
        </div>
        <div className="what-if-result" role="status">
          <div className="tile-label">{profit < 0 ? 'Operating loss would be' : 'Operating profit would be'}</div>
          <div className={`what-if-figure num ${profit < 0 ? 'neg' : ''}`}>{naira(profit)}</div>
          <div className="small muted">{difference === 0 ? 'The same as it was' : `${naira(Math.abs(difference))} ${difference > 0 ? 'more' : 'less'} than the ${naira(now.profitKobo)} you made`}</div>
        </div>
      </div>
      <p className="small muted">Assumes every extra egg is sold, and that laying more takes no more feed.</p>
    </Card>
  );
}

function Slider({ label, value, onChange, detail }: { label: string; value: number; onChange: (v: number) => void; detail?: string }) {
  const id = `what-if-${label.toLowerCase().replace(/\s/g, '-')}`;
  const text = value === 0 ? 'No change' : `${value > 0 ? '+' : '−'}${Math.abs(value)}%`;
  return (
    <div className="slider">
      <div className="row between"><label htmlFor={id} className="field-label">{label}</label><span className="num small"><strong>{text}</strong>{detail && <span className="muted"> · {detail}</span>}</span></div>
      <input id={id} type="range" min={-30} max={30} step={1} value={value} aria-valuetext={detail ? `${text}, ${detail}` : text} onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  );
}
