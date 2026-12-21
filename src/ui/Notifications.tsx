// The bell: the farm's alerts in one place, with a count of the ones not seen yet.
import { Bell, CaretRight, CheckCircle, Info, Warning, WarningCircle } from '@phosphor-icons/react';
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import type { Alert } from '../domain/health';
import { farmNotices, noticeKey, unseenCount } from '../domain/notifications';
import { useFarm } from './farm';

// ---------------------------------------------------------------- seen, per farm and device

const listeners = new Set<() => void>();
const cache = new Map<string, ReadonlySet<string>>();
const storageKey = (farmId: string) => `farmledger.seen-notices.${farmId}`;

function readSeen(farmId: string): ReadonlySet<string> {
  let seen = cache.get(farmId);
  if (!seen) {
    try {
      seen = new Set(JSON.parse(localStorage.getItem(storageKey(farmId)) ?? '[]') as string[]);
    } catch {
      seen = new Set();
    }
    cache.set(farmId, seen);
  }
  return seen;
}

/** Only what is showing now is kept, so a problem that clears and comes back is new again. */
function markSeen(farmId: string, notices: Alert[]) {
  const keys = notices.map(noticeKey);
  cache.set(farmId, new Set(keys));
  try {
    localStorage.setItem(storageKey(farmId), JSON.stringify(keys));
  } catch {
    // Private browsing or full storage: still marked seen for this visit.
  }
  listeners.forEach((l) => l());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The farmer's local hour, checked every few minutes so the afternoon egg reminder turns up on time. */
function useHour(): number {
  const [hour, setHour] = useState(() => new Date().getHours());
  useEffect(() => {
    const timer = setInterval(() => setHour(new Date().getHours()), 5 * 60_000);
    return () => clearInterval(timer);
  }, []);
  return hour;
}

export function useNotices() {
  const { records, today, canManage, workspace } = useFarm();
  const farm = workspace.farm;
  const hour = useHour();
  const notices = useMemo(
    () => farmNotices(records, today, { lowFeedDays: farm.low_feed_days, dailyFeed: farm.daily_feed, hour, ...(canManage ? { eggs: { crateSize: farm.crate_size } } : {}) }),
    [records, today, hour, canManage, farm.low_feed_days, farm.crate_size, farm.daily_feed],
  );
  const seen = useSyncExternalStore(subscribe, () => readSeen(farm.id));
  return { notices, seen, unseen: unseenCount(notices, seen), markSeen: () => markSeen(farm.id, notices) };
}

// ---------------------------------------------------------------- bell and panel

const ICONS = {
  critical: <WarningCircle size={20} weight="fill" />,
  warning: <Warning size={20} weight="fill" />,
  info: <Info size={20} weight="fill" />,
};

export function NotificationBell({ placement }: { placement: 'side' | 'top' }) {
  const { notices, seen, unseen, markSeen } = useNotices();
  const [open, setOpen] = useState(false);
  // What was new when the panel opened stays marked while it's open.
  const [freshOnOpen, setFreshOnOpen] = useState<ReadonlySet<string>>(new Set());
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [top, setTop] = useState(0);
  const panelId = useId();

  const toggle = () => {
    if (open) return setOpen(false);
    // Opens just under (or beside) the bell, wherever banners have pushed it.
    const rect = button.current?.getBoundingClientRect();
    setTop(rect ? (placement === 'top' ? rect.bottom + 8 : rect.top) : 16);
    setFreshOnOpen(new Set(notices.map(noticeKey).filter((k) => !seen.has(k))));
    setOpen(true);
    markSeen();
  };

  // New alerts that arrive while it's open are seen too.
  useEffect(() => { if (open && unseen) markSeen(); }, [open, unseen]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  const label = unseen ? `Notifications, ${unseen} new` : 'Notifications';
  return (
    <div className="bell-wrap" ref={wrap}>
      <button ref={button} type="button" className="btn btn-ghost btn-icon bell" aria-label={label} aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={toggle}>
        <Bell size={22} weight={open ? 'fill' : 'regular'} />
        {unseen > 0 && <span className="bell-count" aria-hidden="true">{unseen > 9 ? '9+' : unseen}</span>}
      </button>
      {open && (
        <div id={panelId} className={`notice-panel notice-panel-${placement}`} role="dialog" aria-label="Notifications" style={{ top }}>
          <div className="notice-panel-head">
            <h2>Notifications</h2>
            {notices.length > 0 && <span className="muted small">{notices.length} to look at</span>}
          </div>
          {notices.length === 0 ? (
            <p className="notice-empty"><CheckCircle size={22} weight="fill" className="pos" />All clear. Nothing needs your attention.</p>
          ) : (
            <ul className="notice-list">
              {notices.map((n) => (
                <li key={n.id}>
                  <Link to={n.link} className={`notice-item level-${n.level}`} onClick={() => setOpen(false)}>
                    <span className="notice-icon" aria-hidden="true">{ICONS[n.level]}</span>
                    <span className="grow">
                      <span className="notice-title">
                        {n.title}
                        {freshOnOpen.has(noticeKey(n)) && <span className="badge good notice-new">New</span>}
                      </span>
                      <span className="notice-detail">{n.detail}</span>
                    </span>
                    <CaretRight size={16} className="muted" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
