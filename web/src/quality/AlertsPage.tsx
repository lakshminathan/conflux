import { useRef, type KeyboardEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertsTab } from './AlertsTab.tsx';
import { ChannelsTab } from './ChannelsTab.tsx';
import { ChecksTab } from './ChecksTab.tsx';
import './quality.css';

const TABS = [
  { id: 'alerts', label: 'Alerts' },
  { id: 'checks', label: 'Checks' },
  { id: 'channels', label: 'Channels' },
] as const;
type TabId = (typeof TABS)[number]['id'];

export default function AlertsPage() {
  const [params, setParams] = useSearchParams();
  const raw = params.get('tab');
  const tab: TabId = raw === 'checks' || raw === 'channels' ? raw : 'alerts';
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});

  function select(id: TabId) {
    setParams(id === 'alerts' ? {} : { tab: id });
  }
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const i = TABS.findIndex((t) => t.id === tab);
    let next = -1;
    if (e.key === 'ArrowRight') next = (i + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') next = (i - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = TABS.length - 1;
    if (next < 0) return;
    e.preventDefault();
    select(TABS[next].id);
    refs.current[TABS[next].id]?.focus();
  }

  return (
    <div className="page ql-page">
      <header className="page-head">
        <div>
          <h1>Alerts</h1>
          <p>Say what right looks like, get told when an integration or its data stops matching it, and decide where that message goes.</p>
        </div>
      </header>
      <div className="tabs" role="tablist" aria-label="Alerting sections" onKeyDown={onKeyDown}>
        {TABS.map((t) => (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[t.id] = el;
            }}
            type="button"
            role="tab"
            id={`ql-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls="ql-panel"
            tabIndex={tab === t.id ? 0 : -1}
            className={tab === t.id ? 'tab active' : 'tab'}
            onClick={() => select(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div id="ql-panel" role="tabpanel" aria-labelledby={`ql-tab-${tab}`} className="ql-panel">
        {tab === 'alerts' && <AlertsTab onOpenChecks={() => select('checks')} />}
        {tab === 'checks' && <ChecksTab />}
        {tab === 'channels' && <ChannelsTab />}
      </div>
    </div>
  );
}
