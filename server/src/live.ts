/**
 * Turns record changes into the live events the tracker listens to:
 *   'shipments'  the changed items of a trackable model, and items whose links to places changed
 *   'sites'      the changed records of a place model, and places whose item counts changed
 * Count and link changes are found by comparing with what was last announced, at most once per `coalesceMs`.
 */
import type { Shipment, Site } from '@conflux/shared';
import type { EventBus, Store } from './contracts.ts';
import { isPlaceModel, siteKey, siteWorld } from './sites.ts';
import type { SiteWorld } from './sites.ts';
import { isTrackableModel, toShipment, trackingContext } from './tracking.ts';

export interface LiveUpdates {
  start(): void;
  stop(): void;
  /** Forget what was announced and take the current state as the new baseline, without publishing. */
  rebase(): void;
}

const countsOf = (site: Site): string => `${site.counts.inbound}/${site.counts.outbound}/${site.counts.present}/${site.counts.completed}`;
const linksOf = (s: Shipment): string => `${s.originSiteId ?? ''}>${s.destSiteId ?? ''}@${s.currentSiteId ?? ''}`;
const shipmentKey = (s: Shipment): string => siteKey(s.modelId, s.recordKey);

export function createLiveUpdates(deps: { store: Store; bus: EventBus }, options: { coalesceMs?: number } = {}): LiveUpdates {
  const { store, bus } = deps;
  const coalesceMs = options.coalesceMs ?? 1000;
  let counts = new Map<string, string>();
  let links = new Map<string, string>();
  let timer: NodeJS.Timeout | undefined;
  let lastSweep = 0;
  let unsubscribe: (() => void) | undefined;

  function remember(world: SiteWorld): void {
    counts = new Map(world.sites.map((s) => [siteKey(s.modelId, s.recordKey), countsOf(s)]));
    links = new Map(world.shipments.map((s) => [shipmentKey(s), linksOf(s)]));
  }

  function sweep(): void {
    timer = undefined;
    lastSweep = Date.now();
    const world = siteWorld(store);
    const changedSites = world.sites.filter((s) => counts.get(siteKey(s.modelId, s.recordKey)) !== countsOf(s));
    const relinked = world.shipments.filter((s) => {
      const before = links.get(shipmentKey(s));
      return before !== undefined && before !== linksOf(s);
    });
    remember(world);
    if (relinked.length) bus.publish({ type: 'shipments', shipments: relinked });
    if (changedSites.length) bus.publish({ type: 'sites', sites: changedSites });
  }

  function schedule(): void {
    if (timer || !unsubscribe) return;
    // A short minimum lets the events of one pipeline run (one per destination model) land in the same sweep.
    timer = setTimeout(sweep, Math.max(50, lastSweep + coalesceMs - Date.now()));
    timer.unref?.();
  }

  function rebase(): void {
    clearTimeout(timer);
    timer = undefined;
    remember(siteWorld(store));
  }

  function onRecords(modelId: string, keys: string[]): void {
    const model = store.getModel(modelId);
    const trackable = model !== undefined && isTrackableModel(model);
    const places = model !== undefined && isPlaceModel(model);
    if (model && keys.length && trackable) {
      // Only the changed records are read and linked, against the place index that is kept between events.
      const ctx = trackingContext(store);
      const shipments: Shipment[] = [];
      for (const key of new Set(keys)) {
        const stored = store.getRecord(model.id, key);
        const shipment = stored && toShipment(model, stored, ctx);
        if (!shipment) continue;
        shipments.push(shipment);
        links.set(shipmentKey(shipment), linksOf(shipment));
      }
      if (shipments.length) bus.publish({ type: 'shipments', shipments });
    }
    if (model && keys.length && places) {
      // A place is announced with its counts, which takes the whole picture; the sweep that follows reuses it.
      const world = siteWorld(store);
      const sites: Site[] = [];
      for (const key of keys) {
        const site = world.byKey.get(siteKey(model.id, key));
        if (!site) continue;
        sites.push(site);
        counts.set(siteKey(model.id, key), countsOf(site));
      }
      if (sites.length) bus.publish({ type: 'sites', sites });
    }
    // Counts and links elsewhere may have moved with it. A cleared, edited or deleted model may have stopped being
    // an item or place model, so those always count.
    if (trackable || places || !model || keys.length === 0) schedule();
  }

  return {
    start() {
      if (unsubscribe) return;
      remember(siteWorld(store));
      unsubscribe = bus.subscribe((event) => {
        if (event.type === 'records') onRecords(event.modelId, event.keys);
        else if (event.type === 'domain') rebase();
      });
    },
    stop() {
      unsubscribe?.();
      unsubscribe = undefined;
      clearTimeout(timer);
      timer = undefined;
    },
    rebase,
  };
}
