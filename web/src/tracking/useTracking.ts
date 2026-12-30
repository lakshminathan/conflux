import { useCallback, useEffect, useRef, useState } from 'react';
import type { DataModel, Shipment, ShipmentDetail, Site, SiteDetail } from '@conflux/shared';
import { ApiError, api, useServerEvents } from '../api.ts';
import { shipmentKey, siteKey } from './format.ts';

function sameShipment(a: Shipment, b: Shipment): boolean {
  return (
    a.updatedAt === b.updatedAt &&
    a.stage === b.stage &&
    a.mode === b.mode &&
    a.originSiteId === b.originSiteId &&
    a.destSiteId === b.destSiteId &&
    a.currentSiteId === b.currentSiteId &&
    a.progress === b.progress &&
    a.position?.lat === b.position?.lat &&
    a.position?.lng === b.position?.lng
  );
}

function sameSite(a: Site, b: Site): boolean {
  return (
    a.updatedAt === b.updatedAt &&
    a.typeId === b.typeId &&
    a.name === b.name &&
    a.lat === b.lat &&
    a.lng === b.lng &&
    a.counts.inbound === b.counts.inbound &&
    a.counts.outbound === b.counts.outbound &&
    a.counts.present === b.counts.present &&
    a.counts.completed === b.counts.completed &&
    a.appearance.shape === b.appearance.shape &&
    a.appearance.assetId === b.appearance.assetId &&
    a.appearance.scale === b.appearance.scale &&
    a.appearance.rotationYDeg === b.appearance.rotationYDeg &&
    a.appearance.yOffset === b.appearance.yOffset
  );
}

function usableSite(s: Site | undefined): s is Site {
  return !!s && typeof s.modelId === 'string' && typeof s.recordKey === 'string' && !!s.counts && !!s.appearance;
}

function newer(a: Shipment, b: Shipment): boolean {
  const ta = Date.parse(a.updatedAt);
  const tb = Date.parse(b.updatedAt);
  return Number.isFinite(ta) && Number.isFinite(tb) && ta > tb;
}

/** How long after a 'records' event the matching item or place may take to arrive before the list is reloaded. */
const CONFIRM_MS = 1500;

export interface TrackingData {
  shipments: Map<string, Shipment>;
  /** Places, keyed `${modelId}|${recordKey}` — the same key Shipment.originSiteId and friends carry. */
  sites: Map<string, Site>;
  models: DataModel[];
  loading: boolean;
  error: string | null;
  /** The event stream has delivered something since the page opened. */
  streaming: boolean;
  lastUpdate: number | null;
}

export function useTracking(): TrackingData {
  const [shipments, setShipments] = useState<Map<string, Shipment>>(() => new Map());
  const [sites, setSites] = useState<Map<string, Site>>(() => new Map());
  const [models, setModels] = useState<DataModel[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [lastUpdate, setLastUpdate] = useState<number | null>(null);
  const alive = useRef(true);

  const load = useCallback(async () => {
    const [list, modelList, siteList] = await Promise.allSettled([api.shipments(), api.models(), api.sites()]);
    if (!alive.current) return;
    // A failed places request keeps what is on screen; only a successful list can say what was removed.
    if (siteList.status === 'fulfilled' && Array.isArray(siteList.value)) {
      const fresh = siteList.value.filter(usableSite);
      setSites((prev) => {
        const next = new Map<string, Site>();
        let changed = prev.size !== fresh.length;
        for (const site of fresh) {
          const key = siteKey(site);
          const old = prev.get(key);
          if (old && sameSite(old, site)) next.set(key, old);
          else {
            next.set(key, site);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
    if (modelList.status === 'fulfilled') setModels(modelList.value);
    if (list.status === 'fulfilled') {
      setShipments((prev) => {
        const next = new Map<string, Shipment>();
        let changed = prev.size !== list.value.length;
        for (const s of list.value) {
          const key = shipmentKey(s);
          const old = prev.get(key);
          // A slow poll must not roll back something the event stream already delivered,
          // and unchanged rows keep their identity so the scene does not rebuild them.
          if (old && (sameShipment(old, s) || newer(old, s))) next.set(key, old);
          else {
            next.set(key, s);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      setError(null);
      setLastUpdate(Date.now());
    } else {
      const reason: unknown = list.reason;
      setError(reason instanceof Error ? reason.message : 'Could not load shipments');
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    alive.current = true;
    void load();
    const id = window.setInterval(() => void load(), 20000);
    return () => {
      alive.current = false;
      window.clearInterval(id);
    };
  }, [load]);

  const modelsRef = useRef(models);
  modelsRef.current = models;
  const helloSeen = useRef(false);
  const reloadTimer = useRef<number | undefined>(undefined);
  /** Coalesced out-of-band reload: the server list is the only thing that can tell us what was removed. */
  const reloadSoon = useCallback(() => {
    if (reloadTimer.current !== undefined) return;
    reloadTimer.current = window.setTimeout(() => {
      reloadTimer.current = undefined;
      void load();
    }, 250);
  }, [load]);
  useEffect(() => () => window.clearTimeout(reloadTimer.current), []);

  // A 'records' event names records that were written. For one we show, the server follows up (or has just
  // preceded it) with the item or place as it now is; when it does not, the record has stopped being one —
  // it lost its coordinates or its id, or it is gone — and only the full list can take it off the screen.
  const shipmentsRef = useRef(shipments);
  shipmentsRef.current = shipments;
  const sitesRef = useRef(sites);
  sitesRef.current = sites;
  /** When each shown item or place was last delivered by the stream. */
  const delivered = useRef(new Map<string, number>());
  /** Shown records named by a 'records' event and not delivered since → the timer that gives up waiting. */
  const awaited = useRef(new Map<string, number>());
  const settle = useCallback((key: string) => {
    delivered.current.set(key, Date.now());
    const timer = awaited.current.get(key);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      awaited.current.delete(key);
    }
  }, []);
  const expect = useCallback(
    (key: string) => {
      if (awaited.current.has(key)) return;
      if (Date.now() - (delivered.current.get(key) ?? 0) < CONFIRM_MS) return;
      awaited.current.set(
        key,
        window.setTimeout(() => {
          awaited.current.delete(key);
          reloadSoon();
        }, CONFIRM_MS),
      );
    },
    [reloadSoon],
  );
  useEffect(() => {
    const timers = awaited.current;
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);

  useServerEvents((e) => {
    if (e.type === 'hello') {
      setStreaming(true);
      // a second hello means the stream reconnected: anything sent in the gap was missed
      if (helloSeen.current) reloadSoon();
      helloSeen.current = true;
      return;
    }
    if (e.type === 'domain') {
      // Stage, mode and place-type ids are resolved by the server: a new configuration re-resolves every item and place.
      reloadSoon();
      return;
    }
    if (e.type === 'sites') {
      if (!Array.isArray(e.sites) || e.sites.length === 0) return;
      setStreaming(true);
      setLastUpdate(Date.now());
      setSites((prev) => {
        const next = new Map(prev);
        for (const site of e.sites) if (usableSite(site)) next.set(siteKey(site), site);
        return next;
      });
      for (const site of e.sites) if (usableSite(site)) settle(siteKey(site));
      return;
    }
    if (e.type === 'records') {
      const cleared = !Array.isArray(e.keys) || e.keys.length === 0;
      if (cleared) {
        // the model's records were cleared: drop its shipments now rather than at the next poll
        setShipments((prev) => {
          let changed = false;
          const next = new Map<string, Shipment>();
          for (const [k, s] of prev) {
            if (s.modelId === e.modelId) changed = true;
            else next.set(k, s);
          }
          return changed ? next : prev;
        });
        setSites((prev) => {
          let changed = false;
          const next = new Map<string, Site>();
          for (const [k, site] of prev) {
            if (site.modelId === e.modelId) changed = true;
            else next.set(k, site);
          }
          return changed ? next : prev;
        });
      }
      // A clear, or writes into a model we have never heard of (a demo reset recreates models under
      // new ids), means the set of shipments changed in ways upserts cannot express.
      if (cleared || !modelsRef.current.some((m) => m.id === e.modelId)) reloadSoon();
      else {
        for (const recordKey of e.keys) {
          const id = { modelId: e.modelId, recordKey };
          if (shipmentsRef.current.has(shipmentKey(id))) expect(shipmentKey(id));
          if (sitesRef.current.has(siteKey(id))) expect(siteKey(id));
        }
      }
      return;
    }
    if (e.type !== 'shipments' || !Array.isArray(e.shipments) || e.shipments.length === 0) return;
    setStreaming(true);
    setLastUpdate(Date.now());
    setShipments((prev) => {
      const next = new Map(prev);
      for (const s of e.shipments) next.set(shipmentKey(s), s);
      return next;
    });
    for (const s of e.shipments) settle(shipmentKey(s));
  });

  return { shipments, sites, models, loading, error, streaming, lastUpdate };
}

export interface DetailState {
  detail: ShipmentDetail | null;
  loading: boolean;
  error: string | null;
  notFound: boolean;
}

const IDLE: DetailState = { detail: null, loading: false, error: null, notFound: false };
const PENDING: DetailState = { detail: null, loading: true, error: null, notFound: false };

/** Detail for the selected shipment; refetches whenever `version` (the shipment's updatedAt) changes. */
export function useShipmentDetail(modelId: string | undefined, recordKey: string | undefined, version: string | undefined): DetailState {
  // The state remembers which shipment it belongs to, so a render for a different one never shows it.
  const [state, setState] = useState<DetailState & { key: string | null }>({ key: null, ...IDLE });
  const key = modelId && recordKey ? shipmentKey({ modelId, recordKey }) : null;

  useEffect(() => {
    if (!key || !modelId || !recordKey) {
      setState({ key: null, ...IDLE });
      return;
    }
    let cancelled = false;
    // Keep showing the previous detail while the same shipment refreshes.
    setState((prev) => ({ key, detail: prev.key === key ? prev.detail : null, loading: true, error: null, notFound: false }));
    api
      .shipment(modelId, recordKey)
      .then((detail) => {
        if (!cancelled) setState({ key, detail, loading: false, error: null, notFound: false });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const notFound = err instanceof ApiError && err.status === 404;
        setState((prev) => ({
          key,
          detail: notFound || prev.key !== key ? null : prev.detail,
          loading: false,
          error: err instanceof Error ? err.message : 'Could not load shipment',
          notFound,
        }));
      });
    return () => {
      cancelled = true;
    };
  }, [key, modelId, recordKey, version]);

  if (!key) return IDLE;
  // Derived during render: until the effect has caught up with a newly requested shipment the request
  // is pending — never "not found", and never the previous shipment's detail.
  if (state.key !== key) return PENDING;
  return state;
}

export interface SiteDetailState {
  detail: SiteDetail | null;
  loading: boolean;
  error: string | null;
  notFound: boolean;
}

const SITE_IDLE: SiteDetailState = { detail: null, loading: false, error: null, notFound: false };
const SITE_PENDING: SiteDetailState = { detail: null, loading: true, error: null, notFound: false };

/** Detail for the selected place; refetches whenever `version` (its updatedAt and live counts) changes. */
export function useSiteDetail(modelId: string | undefined, recordKey: string | undefined, version: string | undefined): SiteDetailState {
  const [state, setState] = useState<SiteDetailState & { key: string | null }>({ key: null, ...SITE_IDLE });
  const key = modelId && recordKey ? siteKey({ modelId, recordKey }) : null;

  useEffect(() => {
    if (!key || !modelId || !recordKey) {
      setState({ key: null, ...SITE_IDLE });
      return;
    }
    let cancelled = false;
    setState((prev) => ({ key, detail: prev.key === key ? prev.detail : null, loading: true, error: null, notFound: false }));
    api
      .site(modelId, recordKey)
      .then((detail) => {
        if (!cancelled) setState({ key, detail, loading: false, error: null, notFound: false });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const notFound = err instanceof ApiError && err.status === 404;
        setState((prev) => ({
          key,
          detail: notFound || prev.key !== key ? null : prev.detail,
          loading: false,
          error: err instanceof Error ? err.message : 'Could not load this record',
          notFound,
        }));
      });
    return () => {
      cancelled = true;
    };
  }, [key, modelId, recordKey, version]);

  if (!key) return SITE_IDLE;
  if (state.key !== key) return SITE_PENDING;
  return state;
}
