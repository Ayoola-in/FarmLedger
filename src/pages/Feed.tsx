import { Grains, PencilSimple, Plus, Trash } from '@phosphor-icons/react';
import { useMemo, useState } from 'react';
import { formatDay } from '../domain/dates';
import { URGENT_FEED_DAYS } from '../domain/health';
import { feedStock, linkedCosts } from '../domain/metrics';
import { formatMoney } from '../domain/money';
import { useFarm } from '../ui/farm';
import { useForms } from '../ui/forms';
import { Empty, PageHead } from '../ui/kit';
import { RecordCard, RecordCards, useRecordView, ViewToggle } from '../ui/records';
import { SpendTiles } from '../ui/SpendTiles';

const PAGE = 20;
const kgText = (kg: number) => kg.toLocaleString(undefined, { maximumFractionDigits: kg < 10 ? 1 : 0 });

export default function Feed() {

  const { records, today, canManage, canEdit, remove, workspace } = useFarm();
  const forms = useForms();
  const stock = useMemo(() => feedStock(records.feed_purchases, records.feed_usage, today, workspace.farm.daily_feed), [records, today, workspace.farm.daily_feed]);
  const [usageLimit, setUsageLimit] = useState(PAGE);
  const [purchaseLimit, setPurchaseLimit] = useState(PAGE);
  const allPurchases = useMemo(() => [...records.feed_purchases].sort((a, b) => b.date.localeCompare(a.date) || b.created_at.localeCompare(a.created_at)), [records.feed_purchases]);
  const allUsage = useMemo(() => [...records.feed_usage].sort((a, b) => b.date.localeCompare(a.date) || b.created_at.localeCompare(a.created_at)), [records.feed_usage]);
  const purchases = allPurchases.slice(0, purchaseLimit);
  const usage = allUsage.slice(0, usageLimit);
  const flockName = new Map(records.flocks.map((f) => [f.id, f.name]));
  const costs = useMemo(() => linkedCosts(records.expenses, 'feed_purchase'), [records.expenses]);
  const [view, setView] = useRecordView();
  const low = workspace.farm.low_feed_days;

  return (
    <div className="stack-lg">
      <PageHead title="Feed">
        <button type="button" className="btn" onClick={() => forms.open({ type: 'feed-usage' })}>Log feed used</button>
        {canManage && <button type="button" className="btn btn-primary" onClick={() => forms.open({ type: 'feed-purchase' })}><Plus size={18} weight="bold" />Record purchase</button>}
      </PageHead>

      {stock.length === 0 ? (
        <div className="card" data-tour="feed">
          <Empty icon={<Grains size={26} />} title="No feed recorded yet" body="Record a purchase to see your stock and how many days it will last." />
        </div>
      ) : (
        <section className="grid-2" aria-label="Feed stock" data-tour="feed">
          {stock.map((s) => {
            const isLow = s.estimatedKg <= 0 || (s.daysLeft !== null && s.daysLeft <= Math.max(low, URGENT_FEED_DAYS));
            const share = s.purchasedKg > 0 ? Math.max(0, Math.min(1, s.estimatedKg / s.purchasedKg)) : 0;
            const finished = s.estimatedKg <= 0;
            const allowed = Math.round(s.stockKg - s.estimatedKg);
            return (
              <article className="card card-pad stack" key={s.feedType} style={{ gap: 10 }} aria-label={s.feedType}>
                <div className="row between">
                  <h2>{s.feedType}</h2>
                  {isLow && <span className="badge bad">{!finished ? 'Low' : s.estimated ? 'Probably finished' : 'Out of stock'}</span>}
                </div>
                <div className="tile-value">{Math.max(0, s.estimatedKg).toLocaleString()} kg{s.estimated && <span className="small muted"> estimated</span>}</div>
                <div className={`progress ${isLow ? 'low' : ''}`} aria-hidden="true"><i style={{ width: `${share * 100}%` }} /></div>
                {s.daysLeft === null ? (
                  <p className="small muted">No use recorded in the last 14 days</p>
                ) : (
                  <p className="small muted">{kgText(s.dailyUseKg)} kg a day{s.planned ? '' : ', from your logs'} · {s.daysLeft < 1 ? 'less than a day' : `about ${s.daysLeft} day${s.daysLeft === 1 ? '' : 's'}`} left</p>
                )}
                {!finished && s.runsOutOn && s.buyBy && (
                  <p>{s.buyBy <= today ? <strong>Buy more today</strong> : <>Buy by <strong>{formatDay(s.buyBy)}</strong></>}<span className="muted"> · Runs out {formatDay(s.runsOutOn)}</span></p>
                )}
                {s.estimated && <p className="small muted">Your records show {s.stockKg.toLocaleString()} kg. About {allowed.toLocaleString()} kg is taken off for days with no feed logged.</p>}
                {canManage && (
                  <div><button type="button" className="btn btn-sm" aria-label={`${s.planned ? 'Change' : 'Set'} daily feed for ${s.feedType}`} onClick={() => forms.open({ type: 'daily-feed', feedType: s.feedType, ...(s.planned ? { kg: s.dailyUseKg } : {}) })}>{s.planned ? 'Change daily feed' : 'Set daily feed'}</button></div>
                )}
              </article>
            );
          })}
        </section>
      )}

      <SpendTiles category="Feed" />

      <div className="grid-2">
        <section className="card">
          <div className="card-head"><h2>Recent use</h2></div>
          {usage.length === 0 ? <p className="card-pad muted">Nothing logged yet.</p> : (
            <div className="table-wrap">
              <table className="rtable">
                <thead><tr><th>Date</th><th>Flock</th><th>Type</th><th className="r">Kg</th><th><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>
                  {usage.map((u) => (
                    <tr key={u.id}>
                      <td className="nowrap">{formatDay(u.date)}<span className="show-sm"> · {flockName.get(u.flock_id) ?? 'Removed flock'}</span></td>
                      <td className="hide-sm">{flockName.get(u.flock_id) ?? 'Removed flock'}</td>
                      <td className="c-main">{u.feed_type}</td>
                      <td className="r c-end">{u.quantity_kg.toLocaleString()}<span className="show-sm"> kg</span></td>
                      <td className="c-act">
                        {canEdit(u) && (
                          <div className="actions">
                            <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label="Edit feed use" onClick={() => forms.open({ type: 'feed-usage', record: u })}><PencilSimple size={17} /></button>
                            <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label="Delete feed use" onClick={() => void remove('feed_usage', u.id, 'Feed record')}><Trash size={17} /></button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {allUsage.length > usageLimit && (
            <div className="card-pad"><button type="button" className="btn btn-block" onClick={() => setUsageLimit(usageLimit + PAGE)}>Show more</button></div>
          )}
        </section>
        <section className="card">
          <div className="card-head"><h2>Purchases</h2>{purchases.length > 0 && <ViewToggle view={view} onChange={setView} />}</div>
          {purchases.length === 0 ? <p className="card-pad muted">Nothing recorded yet.</p> : view === 'cards' ? (
            <RecordCards>
              {purchases.map((p) => {
                const cost = costs.get(p.id);
                return (
                  <RecordCard
                    key={p.id}
                    title={p.feed_type}
                    amount={canManage ? (cost === undefined ? 'No cost' : formatMoney(cost)) : undefined}
                    sub={formatDay(p.date)}
                    details={[
                      ['Quantity', `${p.quantity_kg.toLocaleString()} kg`],
                      ['Price per kg', canManage && cost !== undefined && p.quantity_kg > 0 ? formatMoney(Math.round(cost / p.quantity_kg)) : null],
                      ['Supplier', p.supplier],
                    ]}
                    actions={canManage && <>
                      <button type="button" className="btn btn-sm" aria-label="Edit purchase" onClick={() => forms.open({ type: 'feed-purchase', record: p })}>Edit</button>
                      <button type="button" className="btn btn-sm" aria-label="Delete purchase" onClick={() => void remove('feed_purchases', p.id, 'Feed purchase')}>Delete</button>
                    </>}
                  />
                );
              })}
            </RecordCards>
          ) : (
            <div className="table-wrap">
              <table className="rtable">
                <thead><tr><th>Purchase</th><th className="r">Kg</th>{canManage && <th className="r">Cost</th>}<th><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>
                  {purchases.map((p) => (
                    <tr key={p.id}>
                      <td className="c-main">{p.feed_type}<div className="small muted hide-sm">{formatDay(p.date)}{p.supplier && ` · ${p.supplier}`}</div></td>
                      <td className="show-sm">{formatDay(p.date)}{p.supplier && ` · ${p.supplier}`}</td>
                      <td className="r c-end">{p.quantity_kg.toLocaleString()}<span className="show-sm"> kg</span></td>
                      {canManage && <td className="r c-end2">{costs.has(p.id) ? formatMoney(costs.get(p.id)!) : '–'}</td>}
                      <td className="c-act">
                        {canManage && (
                          <div className="actions">
                            <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label="Edit purchase" onClick={() => forms.open({ type: 'feed-purchase', record: p })}><PencilSimple size={17} /></button>
                            <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label="Delete purchase" onClick={() => void remove('feed_purchases', p.id, 'Feed purchase')}><Trash size={17} /></button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {allPurchases.length > purchaseLimit && (
            <div className="card-pad"><button type="button" className="btn btn-block" onClick={() => setPurchaseLimit(purchaseLimit + PAGE)}>Show more</button></div>
          )}
        </section>
      </div>
    </div>
  );
}
