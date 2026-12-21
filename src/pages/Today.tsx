import { Bird, CaretRight, CheckCircle, CurrencyCircleDollar, Egg, FirstAidKit, Grains, HeartBreak, Info, Warning, WarningOctagon } from '@phosphor-icons/react';
import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { addDays, formatDay, formatDayShort, lastNDays, startOfMonth } from '../domain/dates';
import { computeAlerts, missingEggLogs } from '../domain/health';
import { birdsAlive, eggsCrates, feedStock, layingRate, profitAndLoss } from '../domain/metrics';
import { formatMoney } from '../domain/money';
import { LineChart } from '../ui/charts';
import { useFarm } from '../ui/farm';
import { useForms } from '../ui/forms';
import { Empty, PageHead, Tile, type Delta } from '../ui/kit';
import { AskBar } from '../ui/AskAi';
import type { Alert } from '../domain/health';
import { QuickButton } from '../ui/Shell';

const LEVEL_ORDER: Record<Alert['level'], number> = { critical: 0, warning: 1, info: 2 };
const LEVEL_ICON = { critical: WarningOctagon, warning: Warning, info: Info } as const;

/** Percentage change, or null when there is nothing to compare against. */
function change(now: number, before: number, label: string): Delta | undefined {
  if (before <= 0 || now === before) return undefined;
  const pct = Math.round(((now - before) / before) * 100);
  if (pct === 0) return undefined;
  const up = pct > 0;
  return { text: `${up ? '+' : '−'}${Math.abs(pct)}%`, tone: up ? 'good' : 'bad', label: `${up ? 'up' : 'down'} ${Math.abs(pct)}% on ${label}` };
}

function greeting(): string {
  const hour = new Date().getHours();
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
}

export default function Today() {
  const { records, today, canManage, workspace } = useFarm();
  const forms = useForms();
  const farm = workspace.farm;

  const view = useMemo(() => {
    const active = records.flocks.filter((f) => f.status === 'active');
    const birds = active.reduce((n, f) => n + birdsAlive(f, records.mortality_logs, records.sales), 0);
    const todayLogs = records.egg_logs.filter((e) => e.date === today);
    const eggsToday = todayLogs.reduce((n, e) => n + e.collected, 0);
    const yesterday = addDays(today, -1);
    const eggsYesterday = records.egg_logs.filter((e) => e.date === yesterday).reduce((n, e) => n + e.collected, 0);
    const stock = feedStock(records.feed_purchases, records.feed_usage, today, farm.daily_feed);
    const feedKg = stock.reduce((n, s) => n + Math.max(0, s.estimatedKg), 0);
    const soonest = stock.map((s) => s.daysLeft).filter((d): d is number => d !== null).sort((a, b) => a - b)[0];
    const rates = active
      .map((f) => ({ rate: layingRate(f, records.egg_logs, records.mortality_logs, records.sales, today), alive: birdsAlive(f, records.mortality_logs, records.sales) }))
      .filter((r) => r.rate !== null);
    const weight = rates.reduce((n, r) => n + r.alive, 0);
    const laying = weight > 0 ? rates.reduce((n, r) => n + (r.rate as number) * r.alive, 0) / weight : null;
    // The same figure for the week before, to show which way laying is heading.
    const prevRates = active
      .map((f) => ({ rate: layingRate(f, records.egg_logs, records.mortality_logs, records.sales, addDays(today, -7)), alive: birdsAlive(f, records.mortality_logs, records.sales) }))
      .filter((r) => r.rate !== null);
    const prevWeight = prevRates.reduce((n, r) => n + r.alive, 0);
    const layingPrev = prevWeight > 0 ? prevRates.reduce((n, r) => n + (r.rate as number) * r.alive, 0) / prevWeight : null;
    // Deaths in active flocks: today, and the last 7 days against the birds there were.
    const activeIds = new Set(active.map((f) => f.id));
    const weekAgo = addDays(today, -6);
    const deathLogs = records.mortality_logs.filter((m) => activeIds.has(m.flock_id) && m.date <= today);
    const deathsToday = deathLogs.filter((m) => m.date === today).reduce((n, m) => n + m.quantity, 0);
    const deathsWeek = deathLogs.filter((m) => m.date >= weekAgo).reduce((n, m) => n + m.quantity, 0);
    const days = lastNDays(todayLogs.length > 0 ? today : yesterday, 30);
    const eggSeries = days.map((d) => records.egg_logs.filter((e) => e.date === d).reduce((n, e) => n + e.collected, 0));
    const logged = eggSeries.filter((v) => v > 0);
    const eggAverage = logged.length > 0 ? Math.round(logged.reduce((n, v) => n + v, 0) / logged.length) : 0;
    return {
      active, birds, eggsToday, eggsYesterday, deathsToday, deathsWeek, feedKg, soonest, laying, layingPrev, days, eggSeries, eggAverage,
      missing: missingEggLogs(records, today),
      alerts: computeAlerts(records, today, farm.low_feed_days, canManage ? { crateSize: farm.crate_size } : undefined, farm.daily_feed)
        .sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]),
      month: canManage ? profitAndLoss(records, startOfMonth(today), today) : null,
    };
  }, [records, today, canManage, farm.low_feed_days, farm.crate_size, farm.daily_feed]);

  const crates = eggsCrates(view.eggsToday, farm.crate_size);

  if (records.flocks.length === 0) {
    return (
      <>
        <PageHead title={`${greeting()}`} sub={farm.name} />
        {canManage && <section className="card log-panel" style={{ marginBottom: 16 }}><AskBar canManage /></section>}
        <div className="card" data-tour="first-flock">
          <Empty
            icon={<Bird size={26} />}
            title="Add your first flock"
            body={canManage ? 'Everything in Pullet starts with a flock. It takes less than a minute.' : 'Your manager hasn’t added a flock yet. You can log records once they do.'}
            action={canManage ? <button type="button" className="btn btn-primary" onClick={() => forms.open({ type: 'flock' })}>Add a flock</button> : undefined}
          />
        </div>
      </>
    );
  }

  const critical = view.alerts.filter((a) => a.level === 'critical').length;
  const attentionCount = view.alerts.length + view.missing.length;
  const layingDelta: Delta | undefined = view.laying !== null && view.layingPrev !== null && Math.round(view.laying * 100) !== Math.round(view.layingPrev * 100)
    ? (() => {
      const pts = Math.round(view.laying * 100) - Math.round(view.layingPrev * 100);
      return { text: `${pts > 0 ? '+' : '−'}${Math.abs(pts)} pts`, tone: pts > 0 ? 'good' : 'bad', label: `${pts > 0 ? 'up' : 'down'} ${Math.abs(pts)} points on the week before` };
    })()
    : undefined;

  return (
    <div className="stack-lg">
      <PageHead title={greeting()} sub={<><span className="hide-sm">{farm.name} · </span>{formatDay(today)}</>} />

      <section className="card log-panel" aria-label="Log today’s work">
        <AskBar canManage={canManage} />
        <div className="quick-grid" data-tour="quick">
          <QuickButton icon={<Egg size={20} />} label="Log eggs" onClick={() => forms.open({ type: 'eggs' })} />
          <QuickButton icon={<Grains size={20} />} label="Feed used" onClick={() => forms.open({ type: 'feed-usage' })} />
          <QuickButton icon={<HeartBreak size={20} />} label="Deaths" onClick={() => forms.open({ type: 'mortality' })} />
          <QuickButton
            icon={canManage ? <CurrencyCircleDollar size={20} /> : <FirstAidKit size={20} />}
            label={canManage ? 'Record sale' : 'Treatment'}
            onClick={() => forms.open({ type: canManage ? 'sale' : 'health' })}
          />
        </div>
      </section>

      <section className="grid-tiles" aria-label="Key figures">
        <Tile
          label="Eggs today"
          value={view.eggsToday.toLocaleString()}
          delta={view.eggsToday > 0 ? change(view.eggsToday, view.eggsYesterday, 'yesterday') : undefined}
          note={view.eggsToday >= farm.crate_size ? `${crates.crates} crates, ${crates.loose} eggs` : `Yesterday: ${view.eggsYesterday.toLocaleString()}`}
        />
        <Tile label="Birds alive" value={view.birds.toLocaleString()} note={`${view.active.length} active flock${view.active.length === 1 ? '' : 's'}`} />
        <Tile
          label="Deaths today"
          value={view.deathsToday.toLocaleString()}
          tone={view.deathsToday > 0 ? 'neg' : undefined}
          note={`Last 7 days: ${view.deathsWeek.toLocaleString()}${view.birds + view.deathsWeek > 0 ? ` (${((view.deathsWeek / (view.birds + view.deathsWeek)) * 100).toFixed(1)}%)` : ''}`}
        />
        <Tile label="Laying rate" value={view.laying === null ? '–' : `${Math.round(view.laying * 100)}%`} delta={layingDelta} note="Last 7 days" />
        <Tile label="Feed in stock" value={`${Math.round(view.feedKg).toLocaleString()} kg`} note={view.soonest !== undefined ? `Lowest type: ${view.soonest} days left` : 'No recent use'} />
        {view.month && (
          <Tile
            label="Profit this month"
            value={formatMoney(view.month.profitKobo)}
            tone={view.month.profitKobo < 0 ? 'neg' : undefined}
            note={view.month.owedKobo > 0 ? `${formatMoney(view.month.owedKobo)} still owed` : 'Nothing owed'}
          />
        )}
      </section>

      <div className="grid-main">
        <section className="card">
          <div className="card-head">
            <div>
              <h2>Eggs collected</h2>
              <div className="card-sub">Last 30 days</div>
            </div>
            {view.eggAverage > 0 && (
              <div className="card-head-figure">
                <b>{view.eggAverage.toLocaleString()}</b>
                <span className="card-sub"><span className="dash" aria-hidden="true" />a day on average</span>
              </div>
            )}
          </div>
          <div className="card-pad">
            <LineChart
              labels={view.days.map(formatDayShort)}
              fullLabels={view.days.map(formatDay)}
              series={[{ name: 'Eggs', color: 'var(--chart-1)', values: view.eggSeries }]}
              caption={`Eggs collected per day for the last 30 days. Latest full day: ${view.eggsYesterday}.`}
              format={(v) => v.toLocaleString()}
              area
              reference={view.eggAverage > 0 ? { value: view.eggAverage } : undefined}
            />
          </div>
        </section>

        <section className="card" aria-labelledby="attention">
          <div className="card-head">
            <h2 id="attention">
              Needs attention
              {attentionCount > 0 && <span className={`count ${critical > 0 ? 'bad' : ''}`}><span className="sr-only">: </span>{attentionCount}</span>}
            </h2>
          </div>
          {attentionCount === 0 ? (
            <Empty icon={<CheckCircle size={26} weight="fill" />} title="All caught up" body="Nothing is overdue and today’s eggs are logged." />
          ) : (
            <ul className="list" style={{ marginTop: 10 }}>
              {view.alerts.filter((a) => a.level === 'critical').map((alert) => <AlertRow key={alert.id} alert={alert} />)}
              {view.missing.map((flock) => (
                <li key={flock.id} className="alert-row">
                  <span className="icon-chip"><Egg size={18} /></span>
                  <div className="grow"><strong>{flock.name}</strong><div className="small muted">No eggs logged today</div></div>
                  <button type="button" className="btn btn-sm" onClick={() => forms.open({ type: 'eggs', flockId: flock.id })}>Log</button>
                </li>
              ))}
              {view.alerts.filter((a) => a.level !== 'critical').map((alert) => <AlertRow key={alert.id} alert={alert} />)}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function AlertRow({ alert }: { alert: Alert }) {
  const LevelIcon = LEVEL_ICON[alert.level];
  return (
    <li className="alert-row">
      <Link className="row-link" to={alert.link}>
        <span className={`icon-chip ${alert.level}`}><LevelIcon size={18} weight="fill" /></span>
        <div className="grow"><strong>{alert.title}</strong><div className="small muted">{alert.detail}</div></div>
        <CaretRight size={16} aria-hidden="true" />
      </Link>
    </li>
  );
}
