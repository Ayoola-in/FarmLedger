import { useRegisterSW } from 'virtual:pwa-register/react';
import { Component, lazy, Suspense, useEffect, useState, type ErrorInfo, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { SessionProvider, useSession } from './data/session';
import { FarmProvider, useFarm } from './ui/farm';
import { FormsProvider } from './ui/forms';
import { ToastProvider } from './ui/kit';
import { Shell } from './ui/Shell';
import { TourProvider } from './ui/Tour';

const Landing = lazy(() => import('./pages/Landing'));
const Auth = lazy(() => import('./pages/Auth'));
const Onboarding = lazy(() => import('./pages/Onboarding'));
const Invite = lazy(() => import('./pages/Invite'));
const screens = {
  today: () => import('./pages/Today'),
  flocks: () => import('./pages/Flocks'),
  eggs: () => import('./pages/Eggs'),
  feed: () => import('./pages/Feed'),
  health: () => import('./pages/Health'),
  finance: () => import('./pages/Finance'),
  reports: () => import('./pages/Reports'),
  analytics: () => import('./pages/Analytics'),
  calculator: () => import('./pages/Calculator'),
  settings: () => import('./pages/Settings'),
};
const Today = lazy(screens.today);
const Flocks = lazy(screens.flocks);
const FlockDetail = lazy(() => import('./pages/FlockDetail'));
const Assistant = lazy(() => import('./pages/Assistant'));
const Eggs = lazy(screens.eggs);
const Feed = lazy(screens.feed);
const Health = lazy(screens.health);
const Finance = lazy(screens.finance);
const Reports = lazy(screens.reports);
const Analytics = lazy(screens.analytics);
const Calculator = lazy(screens.calculator);
const Settings = lazy(screens.settings);

/** Fetches every screen the tour visits, so none is still downloading when it gets there. */
const preloadScreens = () => { for (const load of Object.values(screens)) void load().catch(() => undefined); };

function Splash() {
  return (
    <div className="splash" role="status" aria-label="Loading">
      <img src="/logo-mark.webp" alt="" width="64" height="64" />
    </div>
  );
}

class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Unhandled UI error', error, info.componentStack);
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="center-page">
        <div className="card auth-card">
          <h1>Something went wrong</h1>
          <p className="muted">Your records are safe on this device. Reloading usually fixes this.</p>
          <button type="button" className="btn btn-primary" onClick={() => location.reload()}>Reload Pullet</button>
        </div>
      </div>
    );
  }
}

function RequireWorkspace() {
  const { status, workspace } = useSession();
  const location = useLocation();
  if (status === 'loading') return <Splash />;
  if (status === 'signed-out') return <Navigate to="/auth" replace state={{ from: location.pathname }} />;
  if (status === 'no-farm' || !workspace) return <Navigate to="/onboarding" replace />;
  return (
    <FarmProvider fallback={<Splash />}>
      <FormsProvider>
        <TourProvider onStart={preloadScreens}>
          <Shell>
            <Suspense fallback={null}><Outlet /></Suspense>
          </Shell>
        </TourProvider>
      </FormsProvider>
    </FarmProvider>
  );
}

function ManagersOnly({ children }: { children: ReactNode }) {
  const { canManage } = useFarm();
  return canManage ? <>{children}</> : <Navigate to="/app" replace />;
}

function HomeRoute() {
  const { status } = useSession();
  if (status === 'loading') return <Splash />;
  if (status === 'ready') return <Navigate to="/app" replace />;
  if (status === 'no-farm') return <Navigate to="/onboarding" replace />;
  return <Landing />;
}

/** How often an open app asks the server whether a new version is out. */
const UPDATE_CHECK_MS = 60 * 60 * 1000;
/** An update found this soon after opening is applied at once: nobody is mid-entry yet. */
const STARTUP_WINDOW_MS = 8000;
const openedAt = Date.now();

/**
 * Keeps installed copies up to date without interrupting someone mid-entry.
 * A version that is ready when the app opens is applied straight away. One that
 * arrives later is offered in a bar that stays until tapped or put off. An
 * installed app can stay open for days, so it also checks every hour and
 * whenever it comes back to the foreground, not only when it starts.
 */
function UpdatePrompt() {
  const [later, setLater] = useState(false);
  const { needRefresh: [needRefresh], updateServiceWorker } = useRegisterSW({
    onRegisteredSW(_url, registration) {
      if (!registration) return;
      const check = () => {
        if (navigator.onLine && registration.installing === null) void registration.update().catch(() => undefined);
      };
      setInterval(check, UPDATE_CHECK_MS);
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
    },
  });
  const applyNow = needRefresh && Date.now() - openedAt < STARTUP_WINDOW_MS;
  useEffect(() => {
    if (applyNow) void updateServiceWorker(true);
  }, [applyNow, updateServiceWorker]);
  if (!needRefresh || later || applyNow) return null;
  return (
    <div className="update-bar" role="status">
      <span>A new version of Pullet is ready</span>
      <button type="button" className="btn btn-sm btn-ghost" onClick={() => setLater(true)}>Later</button>
      <button type="button" className="btn btn-sm btn-primary" onClick={() => void updateServiceWorker(true)}>Update</button>
    </div>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <ToastProvider>
        <UpdatePrompt />
        <SessionProvider>
          <BrowserRouter>
            <Suspense fallback={<Splash />}>
              <Routes>
                <Route path="/" element={<HomeRoute />} />
                <Route path="/auth" element={<Auth />} />
                <Route path="/auth/reset" element={<Auth />} />
                <Route path="/onboarding" element={<Onboarding />} />
                <Route path="/invite/:token" element={<Invite />} />
                <Route path="/app" element={<RequireWorkspace />}>
                  <Route index element={<Today />} />
                  <Route path="flocks" element={<Flocks />} />
                  <Route path="flocks/:id" element={<FlockDetail />} />
                  <Route path="eggs" element={<Eggs />} />
                  <Route path="feed" element={<Feed />} />
                  <Route path="health" element={<Health />} />
                  <Route path="finance" element={<ManagersOnly><Finance /></ManagersOnly>} />
                  <Route path="reports" element={<ManagersOnly><Reports /></ManagersOnly>} />
                  <Route path="analytics" element={<ManagersOnly><Analytics /></ManagersOnly>} />
                  <Route path="assistant" element={<Assistant />} />
                  <Route path="calculator" element={<Calculator />} />
                  <Route path="settings" element={<Settings />} />
                </Route>
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </BrowserRouter>
        </SessionProvider>
      </ToastProvider>
    </ErrorBoundary>
  );
}
