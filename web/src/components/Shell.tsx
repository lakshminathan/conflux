import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { BellRing, Boxes, Cable, LayoutDashboard, MapPinned, Route, SlidersHorizontal, Workflow } from 'lucide-react';
import type { AlertSummary } from '@conflux/shared';
import { api, useServerEvents } from '../api.ts';
import { domainServerEvent, useDomain } from '../domain/useDomain.ts';
import './components.css';
import './shell-extra.css';

const NAV = [
  { to: '/', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/connections', label: 'Connections', icon: Cable, end: false },
  { to: '/models', label: 'Models', icon: Boxes, end: false },
  { to: '/pipelines', label: 'Pipelines', icon: Workflow, end: false },
  { to: '/traceability', label: 'Traceability', icon: Route, end: false },
  { to: '/alerts', label: 'Alerts', icon: BellRing, end: false },
  { to: '/configure', label: 'Configure', icon: SlidersHorizontal, end: false },
  { to: '/tracking', label: 'Tracking', icon: MapPinned, end: false },
];

/** Canvas pages own the whole viewport: the tracker and the pipeline builder. */
function isFullBleed(pathname: string): boolean {
  return /^\/tracking(\/|$)/.test(pathname) || /^\/pipelines\/[^/]+/.test(pathname);
}

function Mark() {
  return (
    <svg className="shell-mark" width="26" height="26" viewBox="0 0 26 26" aria-hidden="true">
      <rect width="26" height="26" rx="7" fill="var(--surface-3)" />
      <path d="M5 7.5h4.5c3 0 3.5 5.5 6.5 5.5H21" fill="none" stroke="var(--blue)" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M5 18.5h4.5c3 0 3.5-5.5 6.5-5.5" fill="none" stroke="var(--violet)" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="21" cy="13" r="2.2" fill="var(--accent)" />
    </svg>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  // Mounted on every page: keeps the shared domain configuration loaded and fed with server events (below).
  useDomain();
  const [live, setLive] = useState(false);
  const [alerts, setAlerts] = useState<AlertSummary | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const loadAlerts = useCallback(() => {
    api
      .alertSummary()
      .then(setAlerts)
      .catch(() => {
        /* the badge is simply not shown while the summary is unavailable */
      });
  }, []);
  useEffect(() => {
    loadAlerts();
    return () => clearTimeout(timer.current);
  }, [loadAlerts]);
  useServerEvents((e) => {
    domainServerEvent(e); // the one event connection of the app also feeds the domain cache
    if (e.type === 'hello') {
      setLive(true);
      loadAlerts(); // also covers reconnects, when alert events may have been missed
    } else if (e.type === 'alert') {
      clearTimeout(timer.current);
      timer.current = setTimeout(loadAlerts, 400);
    }
  });
  const activeAlerts = alerts ? alerts.open + alerts.acknowledged : 0;
  const critical = (alerts?.bySeverity?.critical ?? 0) > 0;
  const bleed = isFullBleed(pathname);

  return (
    <div className="shell">
      <nav className="shell-nav" aria-label="Primary">
        <NavLink to="/" className="shell-brand" aria-label="Conflux home">
          <Mark />
          <span>Conflux</span>
        </NavLink>
        <ul className="shell-links">
          {NAV.map(({ to, label, icon: Icon, end }) => (
            <li key={to}>
              <NavLink to={to} end={end} className={({ isActive }) => (isActive ? 'shell-link active' : 'shell-link')}>
                <Icon size={16} />
                <span className="shell-link-label">{label}</span>
                {to === '/alerts' && activeAlerts > 0 && (
                  <span
                    className={critical ? 'shell-count critical' : 'shell-count'}
                    aria-label={`${activeAlerts} active ${activeAlerts === 1 ? 'alert' : 'alerts'}${critical ? ', critical' : ''}`}
                  >
                    {activeAlerts > 99 ? '99+' : activeAlerts}
                  </span>
                )}
              </NavLink>
            </li>
          ))}
        </ul>
        <div className="shell-foot" role="status" aria-live="polite">
          {live ? (
            <span className="shell-status live">
              <span className="dot live" /> Live
            </span>
          ) : (
            <span className="shell-status">
              <span className="dot" /> Connecting…
            </span>
          )}
          <span className="faint shell-foot-note">Server events</span>
        </div>
      </nav>
      <main className={bleed ? 'shell-main bleed' : 'shell-main'}>{children}</main>
    </div>
  );
}
