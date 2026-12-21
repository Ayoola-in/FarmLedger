import {
  ArrowsClockwise, Bird, Calculator, ChartBar, ChartLineUp, CheckCircle, CloudSlash, CurrencyCircleDollar, Egg, FirstAidKit, Gear, Grains, House,
  List, Plus, HeartBreak, Question, Sparkle, WarningCircle, type Icon,
} from '@phosphor-icons/react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { db } from '../data/db';
import { useSession } from '../data/session';
import { syncStatus } from '../data/syncController';
import { useFarm } from './farm';
import { useForms } from './forms';
import { Sheet } from './kit';
import { NotificationBell } from './Notifications';
import { useTour } from './Tour';

type Group = 'farm' | 'business' | 'tools';
const NAV: { to: string; label: string; icon: Icon; end?: boolean; managers?: boolean; group: Group }[] = [
  { to: '/app', label: 'Today', icon: House, end: true, group: 'farm' },
  { to: '/app/flocks', label: 'Flocks', icon: Bird, group: 'farm' },
  { to: '/app/eggs', label: 'Eggs', icon: Egg, group: 'farm' },
  { to: '/app/feed', label: 'Feed', icon: Grains, group: 'farm' },
  { to: '/app/health', label: 'Health', icon: FirstAidKit, group: 'farm' },
  { to: '/app/finance', label: 'Finance', icon: CurrencyCircleDollar, managers: true, group: 'business' },
  { to: '/app/analytics', label: 'Analytics', icon: ChartLineUp, managers: true, group: 'business' },
  { to: '/app/reports', label: 'Reports', icon: ChartBar, managers: true, group: 'business' },
  { to: '/app/assistant', label: 'Assistant', icon: Sparkle, group: 'tools' },
  { to: '/app/calculator', label: 'Calculator', icon: Calculator, group: 'tools' },
  { to: '/app/settings', label: 'Settings', icon: Gear, group: 'tools' },
];
const GROUPS: { id: Group; label: string }[] = [
  { id: 'farm', label: 'Farm' },
  { id: 'business', label: 'Business' },
  { id: 'tools', label: 'Workspace' },
];

/** Always says plainly whether this person's records are safe. */
export function SyncPill() {
  const { workspace } = useSession();
  const status = useSyncExternalStore(syncStatus.subscribe, syncStatus.get);
  const outbox = useLiveQuery(async () => {
    const all = await db.outbox.toArray();
    return { pending: all.filter((e) => e.status === 'pending').length, failed: all.filter((e) => e.status === 'failed').length };
  }, [], { pending: 0, failed: 0 });

  if (workspace?.mode !== 'cloud') return null;

  let icon: ReactNode = <CheckCircle size={16} weight="fill" />;
  let text = 'Synced';
  let tone = '';
  if (outbox.failed > 0) {
    icon = <WarningCircle size={16} weight="fill" />;
    text = `${outbox.failed} need${outbox.failed === 1 ? 's' : ''} attention`;
    tone = 'bad';
  } else if (status.state === 'offline') {
    icon = <CloudSlash size={16} />;
    text = outbox.pending > 0 ? `Offline, ${outbox.pending} saved here` : 'Offline';
    tone = outbox.pending > 0 ? 'warn' : '';
  } else if (status.state === 'syncing' || outbox.pending > 0) {
    icon = <ArrowsClockwise size={16} className="spin" />;
    text = 'Syncing';
  }
  return <Link to="/app/settings#data" className={`sync-pill ${tone}`} aria-live="polite" data-tour="sync">{icon}<span className="sync-text">{text}</span></Link>;
}

function QuickLogSheet({ onClose }: { onClose: () => void }) {
  const forms = useForms();
  const navigate = useNavigate();
  const { canManage } = useFarm();
  const go = (fn: () => void) => () => { onClose(); fn(); };
  return (
    <Sheet title="Quick log" onClose={onClose}>
      <div className="sheet-body">
        <div className="quick-grid" style={{ gridTemplateColumns: 'repeat(2, 1fr)' }}>
          <QuickButton icon={<Egg size={26} />} label="Eggs" onClick={go(() => forms.open({ type: 'eggs' }))} />
          <QuickButton icon={<Grains size={26} />} label="Feed used" onClick={go(() => forms.open({ type: 'feed-usage' }))} />
          <QuickButton icon={<HeartBreak size={26} />} label="Deaths" onClick={go(() => forms.open({ type: 'mortality' }))} />
          <QuickButton icon={<FirstAidKit size={26} />} label="Treatment" onClick={go(() => forms.open({ type: 'health' }))} />
          {canManage && <QuickButton icon={<CurrencyCircleDollar size={26} />} label="Sale" onClick={go(() => forms.open({ type: 'sale' }))} />}
          {canManage && <QuickButton icon={<List size={26} />} label="Expense" onClick={go(() => forms.open({ type: 'expense' }))} />}
        </div>
        <button type="button" className="btn btn-block" onClick={go(() => navigate('/app/assistant'))}><Sparkle size={18} />Or just type it to the assistant</button>
      </div>
    </Sheet>
  );
}

export function QuickButton({ icon, label, onClick }: { icon: ReactNode; label: string; onClick: () => void }) {
  return <button type="button" className="quick" onClick={onClick}><span className="quick-icon" aria-hidden="true">{icon}</span>{label}</button>;
}

function MoreSheet({ onClose, items, onTour }: { onClose: () => void; items: typeof NAV; onTour: () => void }) {
  return (
    <Sheet title="More" onClose={onClose}>
      <div className="sheet-body">
        <ul className="more-grid">
          {items.map(({ to, label, icon: Icon }) => (
            <li key={to}>
              <NavLink to={to} className={({ isActive }) => `more-link ${isActive ? 'active' : ''}`} onClick={onClose}>
                <span className="quick-icon" aria-hidden="true"><Icon size={22} /></span>{label}
              </NavLink>
            </li>
          ))}
        </ul>
        <button type="button" className="btn btn-ghost tour-link" onClick={() => { onClose(); onTour(); }}><Question size={18} />Take the tour</button>
      </div>
    </Sheet>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const { workspace, signOut } = useSession();
  const { canManage } = useFarm();
  const tour = useTour();
  const { pathname } = useLocation();
  const [quickOpen, setQuickOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const items = NAV.filter((n) => !n.managers || canManage);
  const primary = items.filter((n) => ['Today', 'Flocks'].includes(n.label));
  const fourth = canManage ? items.find((n) => n.label === 'Finance') : items.find((n) => n.label === 'Eggs');
  const inMore = items.filter((n) => !primary.includes(n) && n !== fourth);
  const farmName = workspace?.farm.name ?? '';
  const moreActive = inMore.some((n) => pathname === n.to || pathname.startsWith(`${n.to}/`));

  return (
    <div className="shell">
      <nav className="sidebar" aria-label="Main">
        <div className="sidebar-head">
          <Link to="/app" className="brand"><img src="/logo-mark.webp" alt="" width="32" height="32" />Pullet</Link>
          <NotificationBell placement="side" />
        </div>
        <button type="button" className="btn btn-primary sidebar-log" data-tour="quick-log" onClick={() => setQuickOpen(true)}><Plus size={17} weight="bold" />Quick log</button>
        <div data-tour="nav">
          {GROUPS.map((group) => {
            const links = items.filter((n) => n.group === group.id);
            if (links.length === 0) return null;
            return (
              <div className="nav-group" key={group.id}>
                <div className="eyebrow" aria-hidden="true">{group.label}</div>
                <ul className="nav-list">
                  {links.map(({ to, label, icon: Icon, end }) => (
                    <li key={to}>
                      <NavLink to={to} end={end} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                        {({ isActive }) => <><Icon size={19} weight={isActive ? 'fill' : 'regular'} />{label}</>}
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
        <div className="sidebar-foot">
          <SyncPill />
          <button type="button" className="btn btn-ghost btn-sm tour-link" onClick={tour.start}><Question size={17} />Take the tour</button>
          <Link to="/app/settings" className="account-chip">
            <span className="avatar" aria-hidden="true">{(workspace?.member.display_name || farmName || '?').trim().charAt(0).toUpperCase()}</span>
            <span className="grow">
              <span className="account-farm">{farmName}</span>
              <span className="account-who">{workspace?.member.display_name} · {workspace?.member.role}</span>
            </span>
          </Link>

        </div>
      </nav>

      {workspace?.demo && (
        <aside className="demo-banner" aria-label="Demo notice">
          <span>You’re exploring a demo farm<span className="hide-sm"> with sample data</span></span>
          <button type="button" className="demo-exit" onClick={() => void signOut()}>Exit demo</button>
        </aside>
      )}

      <main className="main">
        <div className="topbar">
          <Link to="/app" className="brand"><img src="/logo-mark.webp" alt="" width="30" height="30" /><span className="topbar-name">{farmName || 'Pullet'}</span></Link>
          <div className="topbar-end">
            <SyncPill />
            {!pathname.startsWith('/app/assistant') && (
              <Link to="/app/assistant" className="btn btn-ghost btn-icon" aria-label="Ask AI"><Sparkle size={22} /></Link>
            )}
            <NotificationBell placement="top" />
          </div>
        </div>
        {children}
      </main>

      <nav className="tabbar" aria-label="Main" data-tour="nav">
        {primary.map(({ to, label, icon: Icon, end }) => (
          <NavLink key={to} to={to} end={end} className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
            {({ isActive }) => <><span className="tab-icon"><Icon size={22} weight={isActive ? 'fill' : 'regular'} /></span>{label}</>}
          </NavLink>
        ))}
        <button type="button" className="tab-add" aria-label="Quick log" data-tour="quick-log" onClick={() => setQuickOpen(true)}><Plus size={26} weight="bold" /></button>
        {fourth && (
          <NavLink to={fourth.to} className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
            {({ isActive }) => <><span className="tab-icon"><fourth.icon size={22} weight={isActive ? 'fill' : 'regular'} /></span>{fourth.label}</>}
          </NavLink>
        )}
        <button type="button" className={`tab ${moreActive ? 'active' : ''}`} aria-current={moreActive ? 'page' : undefined} onClick={() => setMoreOpen(true)}>
          <span className="tab-icon"><List size={22} weight={moreActive ? 'bold' : 'regular'} /></span>More
        </button>
      </nav>

      {quickOpen && <QuickLogSheet onClose={() => setQuickOpen(false)} />}
      {moreOpen && <MoreSheet items={inMore} onTour={tour.start} onClose={() => setMoreOpen(false)} />}
    </div>
  );
}
