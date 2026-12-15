// A guided walkthrough for first-time users. Each step points at a real part of
// the app, moving between screens as it goes. Targets are found by selector, and
// a step whose target isn't on screen (an empty farm, a narrow layout) is shown
// as a centred card instead, so the tour never gets stuck.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useFarm } from './farm';

const DONE_KEY = 'farmledger-tour-done';

interface StepContext { mobile: boolean; canManage: boolean; hasFlocks: boolean }
interface Step {
  id: string;
  route?: string;
  /** Comma-separated selectors; the first visible match is highlighted. */
  target?: string;
  title: string;
  body: (c: StepContext) => string;
  managers?: boolean;
  cloud?: boolean;
  /** Only shown when this holds, so a step never points at something the farm doesn't have yet. */
  when?: (c: StepContext) => boolean;
}

const STEPS: Step[] = [
  {
    id: 'welcome', route: '/app',
    title: 'Welcome to Pullet',
    body: () => 'Here’s a quick look at each screen and where to log your daily records. It takes about a minute, and you can leave at any time.',
  },
  {
    id: 'first-flock', route: '/app', target: '[data-tour="first-flock"]', when: ({ hasFlocks }) => !hasFlocks,
    title: 'Add your first flock',
    body: ({ canManage }) => canManage
      ? 'Everything starts with a flock. Once you add one, this screen shows quick buttons for daily records, your key figures and anything that needs attention.'
      : 'Your manager hasn’t added a flock yet. Once they do, this screen shows quick buttons for daily records and anything that needs attention.',
  },
  {
    id: 'quick', route: '/app', target: '[data-tour="quick"]', when: ({ hasFlocks }) => hasFlocks,
    title: 'Log the daily work',
    body: ({ canManage }) => `Eggs collected, feed used and deaths are the records worth logging every day. Tap one, enter the numbers and save.${canManage ? ' Sales can be recorded here too.' : ''}`,
  },
  {
    id: 'tiles', route: '/app', target: 'section[aria-label="Key figures"]', when: ({ hasFlocks }) => hasFlocks,
    title: 'Your farm at a glance',
    body: ({ canManage }) => `Eggs today, birds alive, laying rate and feed in stock update as soon as a record is saved.${canManage ? ' Profit is only shown to owners and managers.' : ''}`,
  },
  {
    id: 'attention', route: '/app', target: '[aria-labelledby="attention"]', when: ({ hasFlocks }) => hasFlocks,
    title: 'Needs attention',
    body: () => 'Missing egg logs, low feed, vaccinations that are due and drops in laying appear here. Tap an item to deal with it.',
  },
  {
    id: 'quick-log', route: '/app', target: '[data-tour="quick-log"]',
    title: 'Log from any screen',
    body: () => 'This button opens the same quick log wherever you are in the app.',
  },
  {
    id: 'nav', route: '/app', target: '[data-tour="nav"]',
    title: 'Getting around',
    body: ({ mobile, canManage }) => mobile
      ? `Use these tabs to move between screens. ${canManage ? 'Eggs, Feed, Health, Analytics, Reports' : 'Feed, Health'} and Settings are under More.`
      : 'Every screen is one click away in this sidebar.',
  },
  {
    id: 'flocks', route: '/app/flocks', target: '[data-tour="flocks"]',
    title: 'Flocks',
    body: () => 'Each batch of birds is a flock. Open one to see its age, laying rate, losses and full history.',
  },
  {
    id: 'eggs', route: '/app/eggs', target: '[data-tour="records"]',
    title: 'Egg records',
    body: () => 'Every collection you’ve logged, with a 30-day trend above. Filter by flock or period, and export to CSV when you need a copy.',
  },
  {
    id: 'feed', route: '/app/feed', target: '[data-tour="feed"]',
    title: 'Feed stock',
    body: () => 'Record feed purchases and daily use. Pullet works out how many days each feed type will last and warns you before it runs out.',
  },
  {
    id: 'health', route: '/app/health', target: '[data-tour="health-due"]',
    title: 'Vaccinations and treatments',
    body: () => 'Upcoming vaccinations are worked out from each flock’s age and your schedule. Mark them as given, or record any other treatment.',
  },
  {
    id: 'finance', route: '/app/finance', target: '[aria-label="Finance records"]', managers: true,
    title: 'Money in and out',
    body: () => 'Sales, expenses, money customers still owe you, and your customer list. An unpaid sale stays under Owed until it’s settled.',
  },
  {
    id: 'analytics', route: '/app/analytics', target: '[aria-labelledby="insights"], [data-tour="analytics"]', managers: true,
    title: 'Analytics',
    body: () => 'See what moved your profit, how flocks compare, who pays late and what the next 30 days could bring. Managers and owners only.',
  },
  {
    id: 'reports', route: '/app/reports', target: '[aria-label="Report period"]', managers: true,
    title: 'Reports',
    body: () => 'Profit and loss, monthly trends and flock performance for any period. Print or save a PDF to share with partners or your bank.',
  },
  {
    id: 'settings', route: '/app/settings', target: '#data',
    title: 'Settings and backups',
    body: () => 'Farm details, your team, dark mode and backups are all in Settings. Download a backup from time to time to keep a copy of your records.',
  },
  {
    id: 'sync', target: '[data-tour="sync"]', cloud: true,
    title: 'Works without internet',
    body: () => 'Records are saved on this device first and uploaded once you’re online. This shows whether everything has synced.',
  },
  {
    id: 'done', route: '/app',
    title: 'You’re ready',
    body: ({ hasFlocks, canManage }) => `${hasFlocks ? 'Start by logging today’s eggs.' : canManage ? 'Start by adding your first flock.' : 'You can start logging once your first flock is added.'} You can take this tour again at any time from Settings.`,
  },
];

interface TourApi { start(): void; active: boolean }
const TourContext = createContext<TourApi>({ start: () => undefined, active: false });
export const useTour = (): TourApi => useContext(TourContext);

const visible = (el: Element) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';

function findTarget(selector: string | undefined): HTMLElement | null {
  if (!selector) return null;
  // Selectors are tried in the order written, so the most specific can come first.
  for (const one of selector.split(',')) {
    for (const el of document.querySelectorAll<HTMLElement>(one)) if (visible(el)) return el;
  }
  return null;
}

export function TourProvider({ children, onStart }: { children: ReactNode; onStart?: () => void }) {
  const { canManage, workspace, records } = useFarm();
  const hasFlocks = records.flocks.length > 0;
  const location = useLocation();
  const [index, setIndex] = useState<number | null>(null);

  const steps = useMemo(
    () => STEPS.filter((s) => (!s.managers || canManage) && (!s.cloud || workspace.mode === 'cloud') && (!s.when || s.when({ mobile: false, canManage, hasFlocks }))),
    [canManage, workspace.mode, hasFlocks],
  );

  const start = useCallback(() => { onStart?.(); setIndex(0); }, [onStart]);
  const finish = useCallback(() => {
    localStorage.setItem(DONE_KEY, '1');
    setIndex(null);
  }, []);

  // First visit: open the tour once the home screen has drawn.
  const autoStarted = useRef(false);
  useEffect(() => {
    if (autoStarted.current || location.pathname !== '/app' || localStorage.getItem(DONE_KEY)) return;
    const timer = setTimeout(() => { autoStarted.current = true; start(); }, 700);
    return () => clearTimeout(timer);
  }, [location.pathname, start]);

  // Leaving the app mid-tour counts as seeing it, so it doesn't restart on return.
  const open = useRef(false);
  open.current = index !== null;
  useEffect(() => () => { if (open.current) localStorage.setItem(DONE_KEY, '1'); }, []);

  const api = useMemo(() => ({ start, active: index !== null }), [start, index]);

  return (
    <TourContext.Provider value={api}>
      {children}
      {index !== null && (
        <TourOverlay
          steps={steps}
          index={index}
          onIndex={setIndex}
          onFinish={finish}
          context={{ mobile: false, canManage, hasFlocks }}
        />
      )}
    </TourContext.Provider>
  );
}

interface Box { top: number; left: number; width: number; height: number }
const PAD = 6;

function TourOverlay({ steps, index, onIndex, onFinish, context }: {
  steps: Step[]; index: number; onIndex: (i: number) => void; onFinish: () => void; context: StepContext;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const step = steps[index] as Step;
  const [box, setBox] = useState<Box | null>(null);
  const [ready, setReady] = useState(false);
  const [viewport, setViewport] = useState({ w: innerWidth, h: innerHeight });
  const target = useRef<HTMLElement | null>(null);
  /** The screen the tour last brought the person to. */
  const arrived = useRef<string | null>(null);
  /** Whether the tour has added its one history entry yet. */
  const pushed = useRef(false);
  const card = useRef<HTMLDivElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const mobile = viewport.w < 640;
  const last = index === steps.length - 1;

  // Go to the step's screen, wait for its target, then bring it into view.
  useEffect(() => {
    setReady(false);
    target.current = null;
    if (step.route && location.pathname !== step.route) {
      // Already brought here, so the person has moved on themselves (the phone's
      // Back button, say): end the tour rather than drag them back.
      if (arrived.current === step.route) {
        onFinish();
        return;
      }
      // One history entry for the whole tour: Back returns to where it was
      // started rather than walking through every screen it showed. The flag
      // covers a step change that lands before the first screen has drawn.
      navigate(step.route, { replace: pushed.current || arrived.current !== null });
      pushed.current = true;
      return;
    }
    arrived.current = step.route ?? location.pathname;
    if (!step.target) {
      setBox(null);
      setReady(true);
      return;
    }
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;
    let frame = 0;
    const look = () => {
      const el = findTarget(step.target);
      if (!el && tries++ < 12) {
        timer = setTimeout(look, 100);
        return;
      }
      target.current = el;
      if (!el || el.closest('.tabbar, .sidebar, .topbar')) {
        if (!el) setBox(null);
        setReady(true);
        return;
      }
      // Wait a frame for the screen to lay out, jump the target into view and
      // show the card straight away; the spotlight's own transition supplies
      // the movement, so there is no dimmed, empty pause between steps.
      const destination = () => {
        const r = el.getBoundingClientRect();
        const phone = innerWidth < 640;
        // On phones the card sits at the bottom, so keep the target just under the top bar.
        const offset = phone || r.height > innerHeight * 0.5 ? (phone ? 76 : 24) : (innerHeight - r.height) / 2;
        return Math.max(0, scrollY + r.top - offset);
      };
      frame = requestAnimationFrame(() => {
        if (Math.abs(destination() - scrollY) > 4) scrollTo({ top: destination(), behavior: 'instant' });
        setReady(true);
        // Charts and lists can still grow after the first frame; settle once more.
        timer = setTimeout(() => {
          if (Math.abs(destination() - scrollY) > 40) scrollTo({ top: destination(), behavior: 'instant' });
        }, 300);
      });
    };
    look();
    return () => { clearTimeout(timer); cancelAnimationFrame(frame); };
  }, [step, location.pathname, navigate, onFinish]);

  // Follow the target while it scrolls or the layout shifts.
  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const el = target.current;
      if (el) {
        const r = el.getBoundingClientRect();
        setBox((prev) => {
          const next = { top: r.top - PAD, left: r.left - PAD, width: r.width + PAD * 2, height: r.height + PAD * 2 };
          return prev && Math.abs(prev.top - next.top) < 0.5 && Math.abs(prev.left - next.left) < 0.5 && Math.abs(prev.width - next.width) < 0.5 && Math.abs(prev.height - next.height) < 0.5 ? prev : next;
        });
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    const onResize = () => setViewport({ w: innerWidth, h: innerHeight });
    addEventListener('resize', onResize);
    return () => { cancelAnimationFrame(frame); removeEventListener('resize', onResize); };
  }, []);

  useEffect(() => { if (ready) primary.current?.focus({ preventScroll: true }); }, [ready, index]);

  const next = () => (last ? onFinish() : onIndex(index + 1));
  const back = () => { if (index > 0) onIndex(index - 1); };

  // Escape and the arrow keys work wherever focus is, including the moment
  // between screens before the card has taken focus.
  const keys = useRef({ next, back, onFinish });
  keys.current = { next, back, onFinish };
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); keys.current.onFinish(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); keys.current.next(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); keys.current.back(); }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Tab') {
      // Keep focus inside the tour card.
      const focusable = card.current?.querySelectorAll<HTMLElement>('button');
      if (!focusable || focusable.length === 0) return;
      const first = focusable[0] as HTMLElement;
      const end = focusable[focusable.length - 1] as HTMLElement;
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); end.focus(); }
      else if (!e.shiftKey && document.activeElement === end) { e.preventDefault(); first.focus(); }
    }
  };

  const placement = useCardPlacement(box, viewport, mobile, card);
  const ctx = { ...context, mobile };

  return (
    <div className="tour" onKeyDown={onKeyDown}>
      <div className="tour-scrim" aria-hidden="true" />
      <div
        className={`tour-spot ${box && ready ? '' : 'none'}`}
        aria-hidden="true"
        style={box && ready ? { top: box.top, left: box.left, width: box.width, height: box.height } : undefined}
      />
      <div
        ref={card}
        className={`tour-card ${ready ? 'in' : ''} ${box ? '' : 'centred'}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        aria-describedby="tour-body"
        style={box ? placement : undefined}
      >
        <div className="tour-progress" aria-hidden="true"><i style={{ width: `${((index + 1) / steps.length) * 100}%` }} /></div>
        <p className="tour-count">Step {index + 1} of {steps.length}</p>
        <h2 id="tour-title">{step.title}</h2>
        <p id="tour-body">{step.body(ctx)}</p>
        <div className="tour-actions">
          {!last && <button type="button" className="btn btn-ghost btn-sm tour-skip" onClick={onFinish}>Skip tour</button>}
          <span className="grow" />
          {index > 0 && <button type="button" className="btn btn-sm" onClick={back}>Back</button>}
          <button ref={primary} type="button" className="btn btn-primary btn-sm" onClick={next}>
            {last ? 'Finish' : index === 0 ? 'Show me around' : 'Next'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Puts the card next to the highlighted area without covering it where possible. */
function useCardPlacement(box: Box | null, viewport: { w: number; h: number }, mobile: boolean, card: RefObject<HTMLDivElement | null>) {
  const [height, setHeight] = useState(200);
  useLayoutEffect(() => {
    if (card.current) setHeight(card.current.offsetHeight);
  });
  if (!box) return {};
  const gap = 12;
  if (mobile) {
    // Full-width card at whichever end of the screen leaves the target clear.
    // If neither does, keep the top of the target (its heading) in view.
    const bottom = { left: 12, right: 12, bottom: 'calc(12px + env(safe-area-inset-bottom))' };
    const top = { left: 12, right: 12, top: 'calc(12px + env(safe-area-inset-top))' };
    if (viewport.h - (box.top + box.height) >= height + gap * 2) return bottom;
    if (box.top >= height + gap * 2) return top;
    return box.top < viewport.h * 0.45 ? bottom : top;
  }
  const width = 360;
  const left = Math.min(Math.max(16, box.left), viewport.w - width - 16);
  const spaceBelow = viewport.h - (box.top + box.height);
  if (spaceBelow >= height + gap + 16) return { left, width, top: box.top + box.height + gap };
  if (box.top >= height + gap + 16) return { left, width, top: box.top - height - gap };
  // Tall target: sit beside it, or failing that, in the lower right corner.
  const right = box.left + box.width + gap;
  if (right + width + 16 <= viewport.w) return { left: right, width, top: Math.min(Math.max(16, box.top), viewport.h - height - 16) };
  return { right: 24, width, bottom: 24 };
}
