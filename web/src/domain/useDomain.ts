/**
 * The domain configuration as every page sees it: one module-level cache shared by all callers.
 * Callers get DEFAULT_DOMAIN until the first load finishes, and the cache follows the server's
 * 'domain' event (forwarded by the Shell, see domainServerEvent), so a save on the Configure page
 * re-labels the whole app without a reload.
 */
import { createElement, useEffect, useSyncExternalStore, type JSX } from 'react';
import {
  Anchor,
  Building,
  Factory,
  FlaskConical,
  Fuel,
  Home,
  Hospital,
  MapPin,
  Package,
  Plane,
  ShieldCheck,
  Store,
  Tractor,
  TrainFront,
  Truck,
  Warehouse,
  type LucideIcon,
} from 'lucide-react';
import { DEFAULT_DOMAIN, type DomainConfig, type ModeDef, type PlaceIcon, type PlaceTypeDef, type ServerEvent, type StageDef } from '@conflux/shared';
import { api } from '../api.ts';

interface Snapshot {
  domain: DomainConfig;
  loaded: boolean;
}

let snapshot: Snapshot = { domain: DEFAULT_DOMAIN, loaded: false };
const listeners = new Set<() => void>();
let inFlight: Promise<void> | undefined;
let requestSeq = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

function isDomain(value: unknown): value is DomainConfig {
  const d = value as Partial<DomainConfig> | undefined;
  return !!d && typeof d === 'object' && !!d.terms && Array.isArray(d.stages) && Array.isArray(d.modes) && Array.isArray(d.placeTypes) && !!d.defaults;
}

function publish(domain: DomainConfig): void {
  snapshot = { domain, loaded: true };
  for (const l of listeners) l();
}

function load(): void {
  const seq = ++requestSeq;
  clearTimeout(retryTimer);
  const p = api
    .domain()
    .then((d) => {
      // a newer request or a pushed event has already replaced what this request would bring
      if (seq === requestSeq && isDomain(d)) publish(d);
    })
    .catch(() => {
      // Keep what we have (the defaults, at worst) and try again while somebody is still listening.
      if (seq === requestSeq && listeners.size > 0) retryTimer = setTimeout(load, 5000);
    })
    .finally(() => {
      if (inFlight === p) inFlight = undefined;
    });
  inFlight = p;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) clearTimeout(retryTimer);
  };
}

/**
 * Feed for the server event stream. The Shell is mounted on every page and already holds the app's
 * event connection, so it forwards each event here instead of this module opening a second one
 * (browsers allow only a handful of connections per host, and event streams never free theirs).
 */
export function domainServerEvent(e: ServerEvent): void {
  if (e.type === 'domain' && isDomain(e.domain)) {
    requestSeq++; // anything still in flight is older than this
    publish(e.domain);
  } else if (e.type === 'hello' && snapshot.loaded) {
    load(); // a reconnect: a 'domain' event may have been missed meanwhile
  }
}

const getSnapshot = (): Snapshot => snapshot;

/** Force a refresh of the shared cache (every mounted caller re-renders when it arrives). */
export function reloadDomain(): void {
  load();
}

/** Put a configuration the caller just received from the server (save, reset) into the shared cache at once. */
export function primeDomain(domain: DomainConfig): void {
  if (!isDomain(domain)) return;
  requestSeq++;
  publish(domain);
}

export function useDomain(): { domain: DomainConfig; loaded: boolean; reload: () => void } {
  const snap = useSyncExternalStore(subscribe, getSnapshot);
  useEffect(() => {
    if (!snapshot.loaded && !inFlight) load();
  }, []);
  return { domain: snap.domain, loaded: snap.loaded, reload: reloadDomain };
}

const norm = (s: string): string => s.trim().toLowerCase();

function resolve<T extends { id: string; aliases?: string[] }>(list: T[], id: string | undefined, fallbackId: string, builtin: T): T {
  if (id !== undefined && id !== '') {
    const exact = list.find((x) => x.id === id);
    if (exact) return exact;
    const wanted = norm(String(id));
    const loose = list.find((x) => norm(x.id) === wanted || (x.aliases ?? []).some((a) => norm(a) === wanted));
    if (loose) return loose;
  }
  return list.find((x) => x.id === fallbackId) ?? list[0] ?? builtin;
}

/** The stage with this id (or alias); falls back to defaults.stageId, then the first stage. */
export function stageOf(domain: DomainConfig, id: string | undefined): StageDef {
  return resolve(domain.stages, id, domain.defaults.stageId, DEFAULT_DOMAIN.stages[0]!);
}

/** The transport mode with this id (or alias); falls back to defaults.modeId, then the first mode. */
export function modeOf(domain: DomainConfig, id: string | undefined): ModeDef {
  return resolve(domain.modes, id, domain.defaults.modeId, DEFAULT_DOMAIN.modes[0]!);
}

/** The place type with this id (or alias); falls back to defaults.placeTypeId, then the first place type. */
export function placeTypeOf(domain: DomainConfig, id: string | undefined): PlaceTypeDef {
  return resolve(domain.placeTypes, id, domain.defaults.placeTypeId, DEFAULT_DOMAIN.placeTypes[0]!);
}

const ICONS: Record<PlaceIcon, LucideIcon> = {
  factory: Factory,
  anchor: Anchor,
  warehouse: Warehouse,
  store: Store,
  building: Building,
  'shield-check': ShieldCheck,
  truck: Truck,
  plane: Plane,
  'train-front': TrainFront,
  package: Package,
  'map-pin': MapPin,
  home: Home,
  hospital: Hospital,
  'flask-conical': FlaskConical,
  tractor: Tractor,
  fuel: Fuel,
};

/** The lucide icon for a PLACE_ICONS name (decorative: label it where it is used). */
export function PlaceTypeIcon(props: { icon: PlaceIcon; size?: number; color?: string }): JSX.Element {
  const Icon = ICONS[props.icon] ?? MapPin;
  return createElement(Icon, { size: props.size ?? 16, color: props.color, 'aria-hidden': true });
}
