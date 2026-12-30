import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useBlocker, useSearchParams } from 'react-router-dom';
import type { BlockerFunction } from 'react-router-dom';
import { Box, Languages, ListOrdered, MapPin, RotateCcw, Save, Truck, Undo2 } from 'lucide-react';
import type { DomainConfig } from '@conflux/shared';
import { ApiError, api } from '../api.ts';
import { ConfirmButton } from '../components/ConfirmButton.tsx';
import { ErrorBanner, Loading } from '../components/Feedback.tsx';
import { errorMessage, useAsync } from '../components/useAsync.ts';
import { AssetLibraryContext, type AssetLibrary } from './assetsContext.ts';
import { AssetsTab } from './AssetsTab.tsx';
import { TAB_IDS, assetNameFromFile, checkGlbFile, fingerprint, fromDraft, rebaseDraft, tabOfServerMessage, toDraft, validate, type Draft, type TabId } from './draft.ts';
import { ModesTab } from './ModesTab.tsx';
import { PlaceTypesTab, siteKey } from './PlaceTypesTab.tsx';
import type { Preset } from './presets.ts';
import { StagesTab } from './StagesTab.tsx';
import { primeDomain, useDomain } from './useDomain.ts';
import { VocabularyTab } from './VocabularyTab.tsx';
import './domain.css';

const TABS: { id: TabId; label: string; icon: typeof Box }[] = [
  { id: 'vocabulary', label: 'Vocabulary', icon: Languages },
  { id: 'stages', label: 'Stages', icon: ListOrdered },
  { id: 'modes', label: 'Transport modes', icon: Truck },
  { id: 'places', label: 'Place types', icon: MapPin },
  { id: 'assets', label: '3D models', icon: Box },
];

export default function DomainPage() {
  const [params, setParams] = useSearchParams();
  const tabParam = params.get('tab') as TabId | null;
  const tab: TabId = tabParam && TAB_IDS.includes(tabParam) ? tabParam : 'vocabulary';
  const setTab = useCallback(
    (next: TabId) => {
      setParams(
        (p) => {
          const q = new URLSearchParams(p);
          q.set('tab', next);
          return q;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  const shared = useDomain();
  const [saved, setSaved] = useState<DomainConfig>();
  const [draft, setDraft] = useState<Draft>();
  const [loadError, setLoadError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<{ message: string; tab?: TabId }>();
  const [resetError, setResetError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  /** A configuration saved from somewhere else while this page holds unsaved edits. */
  const [remote, setRemote] = useState<DomainConfig>();
  const savedRef = useRef(saved);
  savedRef.current = saved;
  const savingRef = useRef(false);
  savingRef.current = saving;
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const adopt = useCallback((config: DomainConfig, previous?: Draft) => {
    setSaved(config);
    setDraft(toDraft(config, config, previous));
    setRemote(undefined);
  }, []);

  const load = useCallback(async () => {
    setLoadError(undefined);
    try {
      adopt(await api.domain());
    } catch (e) {
      setLoadError(errorMessage(e));
    }
  }, [adopt]);
  useEffect(() => {
    void load();
  }, [load]);

  const assets = useAsync(() => api.assets(), []);
  const sites = useAsync(() => api.sites(), []);
  const overview = useAsync(() => api.overview().catch(() => undefined), []);

  const savedPrint = useMemo(() => (saved ? fingerprint(saved) : ''), [saved]);
  const current = useMemo(() => (draft ? fromDraft(draft, saved?.updatedAt ?? '') : undefined), [draft, saved?.updatedAt]);
  const dirty = !!current && !!saved && JSON.stringify({ ...current, updatedAt: '' }) !== savedPrint;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const issues = useMemo(() => (draft ? validate(draft) : []), [draft]);
  const errors = issues.filter((i) => i.level === 'error');

  // Somebody else (another tab, the API) saved the configuration: follow it, unless there are edits here to protect.
  useEffect(() => {
    const known = savedRef.current;
    if (!shared.loaded || !known || savingRef.current) return; // our own save announces itself too
    if (shared.domain.updatedAt === known.updatedAt || fingerprint(shared.domain) === fingerprint(known)) return;
    if (dirtyRef.current) setRemote(shared.domain);
    else adopt(shared.domain, undefined);
  }, [shared.domain, shared.loaded, adopt]);

  const update = useCallback((fn: (d: Draft) => Draft) => {
    setDraft((d) => (d ? fn(d) : d));
    setNotice(undefined);
    // A rejected save's message describes the copy that was rejected, not the one being edited now.
    setSaveError(undefined);
  }, []);

  async function save() {
    if (!draft || !saved || !current) return;
    setNotice(undefined);
    if (errors.length > 0) {
      const first = errors[0]!;
      setSaveError({ message: errors.length === 1 ? first.message : `${errors.length} problems need fixing before this can be saved. The first: ${first.message}`, tab: first.tab });
      setTab(first.tab);
      return;
    }
    setSaving(true);
    setSaveError(undefined);
    try {
      const result = await api.saveDomain(current);
      const latest = draftRef.current;
      if (latest && latest !== draft) {
        // Edited while the request was under way: what was sent is saved, the newer edits stay and stay unsaved.
        setSaved(result);
        setDraft((d) => (d ? rebaseDraft(d, draft, result) : d));
        setRemote(undefined);
      } else {
        adopt(result, draft);
        setNotice('Saved. The whole app now uses this configuration.');
      }
      primeDomain(result);
      void sites.reload(); // places are re-typed and re-styled by the new configuration
      void assets.reload(); // and "used by" follows what was saved
    } catch (e) {
      const message = errorMessage(e);
      const where = e instanceof ApiError && e.status === 400 ? tabOfServerMessage(message) : undefined;
      setSaveError({ message: e instanceof ApiError && e.status === 400 ? message : `Could not save: ${message}`, tab: where });
    } finally {
      setSaving(false);
    }
  }

  function discard() {
    if (!saved) return;
    adopt(remote ?? saved, draft);
    setSaveError(undefined);
    setNotice(undefined);
  }

  async function reset() {
    setResetError(undefined);
    setSaveError(undefined);
    const result = await api.resetDomain();
    adopt(result, undefined);
    primeDomain(result);
    void sites.reload();
    void assets.reload();
    setNotice('Back to the built-in logistics set-up. Uploaded 3D models were kept.');
  }

  function applyPreset(p: Preset) {
    if (!draft || !saved) return;
    // per-place looks belong to your places, not to a vocabulary: they survive a preset
    setDraft(toDraft({ ...p.config, placeAppearance: draft.placeAppearance }, saved, draft));
    setSaveError(undefined);
    setNotice(undefined);
  }

  // Leaving the page (sidebar, links inside the tabs, browser Back) is held while there are unsaved edits.
  const shouldBlock = useCallback<BlockerFunction>(({ currentLocation, nextLocation }) => dirtyRef.current && currentLocation.pathname !== nextLocation.pathname, []);
  const blocker = useBlocker(shouldBlock);
  const blocked = blocker.state === 'blocked';
  useEffect(() => {
    if (blocker.state === 'blocked' && !dirty) blocker.proceed();
  }, [blocker, dirty]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const library = useMemo<AssetLibrary>(
    () => ({
      assets: assets.data ?? [],
      loading: assets.loading,
      error: assets.error,
      reload: assets.reload,
      upload: async (file, name) => {
        const problem = await checkGlbFile(file);
        if (problem) throw new Error(problem);
        const created = await api.uploadAsset(file, name?.trim() || assetNameFromFile(file.name));
        await assets.reload();
        return created;
      },
    }),
    [assets.data, assets.loading, assets.error, assets.reload],
  );

  const siteNames = useMemo(() => new Map((sites.data ?? []).map((s) => [siteKey(s), s.name])), [sites.data]);
  const siteName = useCallback((key: string) => siteNames.get(key) ?? key.split('|').slice(1).join('|'), [siteNames]);

  // A tab opened while scrolled deep into the previous one starts at its top, just under the sticky bar.
  const panelRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const panel = panelRef.current;
    const bar = barRef.current;
    if (!panel || !bar) return;
    if (panel.getBoundingClientRect().top < bar.getBoundingClientRect().bottom) panel.scrollIntoView({ block: 'start' });
  }, [tab]);

  function onTabKey(e: KeyboardEvent<HTMLDivElement>) {
    const i = TAB_IDS.indexOf(tab);
    let next: TabId | undefined;
    if (e.key === 'ArrowRight') next = TAB_IDS[(i + 1) % TAB_IDS.length];
    else if (e.key === 'ArrowLeft') next = TAB_IDS[(i - 1 + TAB_IDS.length) % TAB_IDS.length];
    else if (e.key === 'Home') next = TAB_IDS[0];
    else if (e.key === 'End') next = TAB_IDS[TAB_IDS.length - 1];
    if (!next) return;
    e.preventDefault();
    setTab(next);
    e.currentTarget.querySelector<HTMLButtonElement>(`[data-tab="${next}"]`)?.focus();
  }

  const terms = (draft ?? shared.domain).terms;

  return (
    <div className="page dm-page">
      <div className="page-head">
        <div>
          <h1>Make it yours</h1>
          <p>
            Nothing here is specific to shipping: what you trace, the stages it goes through, how it travels, the kinds of place it moves between and what all of it looks like in 3D are yours to define, and the tracker follows.
          </p>
        </div>
        <ConfirmButton
          onConfirm={reset}
          onError={(m) => setResetError(m)}
          confirmLabel="Reset"
          prompt={dirty ? 'Drop your edits and restore the built-in set-up?' : 'Restore the built-in set-up?'}
          title="Replace vocabulary, stages, modes and place types with the built-in logistics set-up. Uploaded 3D models are kept."
          disabled={!saved}
        >
          <RotateCcw size={16} /> Reset to defaults
        </ConfirmButton>
      </div>

      {resetError && <ErrorBanner message={`Could not reset: ${resetError}`} />}
      {loadError && <ErrorBanner message={`The configuration could not be loaded: ${loadError}`} onRetry={() => void load()} />}
      {!draft && !loadError && <Loading label="Loading your configuration…" />}

      {draft && saved && current && (
        <AssetLibraryContext.Provider value={library}>
          <div className="dm-bar" ref={barRef}>
            <div className="tabs dm-tabs" role="tablist" aria-label="Configuration sections" onKeyDown={onTabKey}>
              {TABS.map(({ id, label, icon: Icon }) => {
                const n = errors.filter((i) => i.tab === id).length;
                const serverHere = saveError?.tab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    id={`dm-tab-${id}`}
                    data-tab={id}
                    aria-selected={tab === id}
                    aria-controls="dm-panel"
                    tabIndex={tab === id ? 0 : -1}
                    className={tab === id ? 'tab active' : 'tab'}
                    onClick={() => setTab(id)}
                  >
                    <Icon size={15} aria-hidden="true" /> {label}
                    {(n > 0 || serverHere) && (
                      <span className="dm-tab-flag" aria-label={n > 0 ? `${n} ${n === 1 ? 'problem' : 'problems'}` : 'the server rejected something here'}>
                        {n > 0 ? n : '!'}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <div className="dm-bar-actions">
              {blocked ? (
                <div className="dm-leave" role="alertdialog" aria-label="Unsaved changes">
                  <span>Leave without saving?</span>
                  <button type="button" className="btn sm danger" onClick={() => blocker.proceed()}>
                    Leave
                  </button>
                  <button type="button" className="btn sm" autoFocus onClick={() => blocker.reset()}>
                    Stay
                  </button>
                </div>
              ) : (
                <span className={dirty ? 'dm-state dirty' : 'dm-state'} role="status" aria-live="polite">
                  <span className="dot" /> {dirty ? 'Unsaved changes' : 'All changes saved'}
                </span>
              )}
              <button type="button" className="btn" disabled={!dirty || saving} onClick={discard}>
                <Undo2 size={15} /> Discard
              </button>
              <button type="button" className="btn primary" disabled={!dirty || saving} onClick={() => void save()}>
                <Save size={15} /> {saving ? 'Saving…' : 'Save'}
              </button>
            </div>
          </div>

          {saveError && (
            <div className="banner error cx-banner dm-save-error" role="alert">
              <span>
                {saveError.tab && <strong>{TABS.find((t) => t.id === saveError.tab)?.label}: </strong>}
                {saveError.message}
              </span>
              <span className="row">
                {saveError.tab && saveError.tab !== tab && (
                  <button type="button" className="btn sm" onClick={() => setTab(saveError.tab!)}>
                    Go to {TABS.find((t) => t.id === saveError.tab)?.label}
                  </button>
                )}
                <button type="button" className="btn sm ghost" onClick={() => setSaveError(undefined)}>
                  Dismiss
                </button>
              </span>
            </div>
          )}
          {remote && (
            <div className="banner warn cx-banner dm-save-error" role="status">
              <span>This configuration was changed somewhere else while you were editing. Saving replaces that version with yours.</span>
              <button type="button" className="btn sm" onClick={discard}>
                Drop my edits and load it
              </button>
            </div>
          )}
          {notice && !dirty && (
            <div className="banner ok dm-save-error" role="status">
              {notice}
            </div>
          )}

          <div id="dm-panel" ref={panelRef} role="tabpanel" aria-labelledby={`dm-tab-${tab}`}>
            {tab === 'vocabulary' && (
              <VocabularyTab
                draft={draft}
                update={update}
                issues={issues.filter((i) => i.tab === 'vocabulary')}
                current={current}
                dirty={dirty}
                onApplyPreset={applyPreset}
                counts={{ items: overview.data?.shipments, places: sites.data?.length }}
              />
            )}
            {tab === 'stages' && <StagesTab draft={draft} update={update} issues={issues.filter((i) => i.tab === 'stages')} />}
            {tab === 'modes' && <ModesTab draft={draft} update={update} issues={issues.filter((i) => i.tab === 'modes')} />}
            {tab === 'places' && <PlaceTypesTab draft={draft} update={update} issues={issues.filter((i) => i.tab === 'places')} sites={sites} />}
            {tab === 'assets' && <AssetsTab draft={draft} update={update} siteName={siteName} dirty={dirty} />}
          </div>
          <p className="faint dm-foot">
            {terms.items} and {terms.places.toLowerCase()} are read from your models; this page only decides how they are named, ordered and drawn.
          </p>
        </AssetLibraryContext.Provider>
      )}
    </div>
  );
}
