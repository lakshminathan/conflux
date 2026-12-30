import { COUNTRIES } from '@conflux/shared';
import type { DomainConfig, Place, Shipment, Site, StageDef } from '@conflux/shared';
import type { CSSProperties } from 'react';

/** Stages in journey order: by nominal progress, ties keep the configured order. */
export function orderedStages(domain: DomainConfig): StageDef[] {
  return domain.stages.map((st, i) => ({ st, i })).sort((a, b) => a.st.progress - b.st.progress || a.i - b.i).map((x) => x.st);
}

const HEX = /^#[0-9a-f]{6}$/i;
export function safeColor(color: string | undefined, fallback = '#64748b'): string {
  return color && HEX.test(color) ? color : fallback;
}

/** A soft badge in any configured colour, readable on the light theme whatever the hue. */
export function tintStyle(color: string | undefined): CSSProperties {
  const c = safeColor(color);
  return { background: `color-mix(in srgb, ${c} 14%, #ffffff)`, color: `color-mix(in srgb, ${c} 72%, #101a2b)` };
}

/** Badge props for a stage: exception stages are always red, the rest take the stage's own colour. */
export function stageBadge(stage: StageDef): { className: string; style?: CSSProperties } {
  return stage.exception ? { className: 'badge red' } : { className: 'badge', style: tintStyle(stage.color) };
}

export function siteKey(s: { modelId: string; recordKey: string }): string {
  return `${s.modelId}|${s.recordKey}`;
}

export function placePath(s: { modelId: string; recordKey: string }): string {
  return `/tracking/place/${encodeURIComponent(s.modelId)}/${encodeURIComponent(s.recordKey)}`;
}

export function siteCountry(s: Site): string {
  return countryLabel(s.country) ?? s.address ?? coords(s);
}

/** Lower-cased plural / singular nouns for running text ("no shipments match"). */
export function lower(word: string): string {
  return word.toLowerCase();
}

export function shipmentKey(s: { modelId: string; recordKey: string }): string {
  return `${s.modelId}\u0000${s.recordKey}`;
}

export function trackingPath(s: { modelId: string; recordKey: string }): string {
  return `/tracking/${encodeURIComponent(s.modelId)}/${encodeURIComponent(s.recordKey)}`;
}

export function countryLabel(code: string | undefined): string | undefined {
  if (!code) return undefined;
  const hit = (COUNTRIES as Record<string, { name: string } | undefined>)[code.toUpperCase()];
  return hit?.name ?? code;
}

/** Country name when known, otherwise the place name, otherwise coordinates. */
export function placeCountry(p: Place): string {
  return countryLabel(p.country) ?? p.name ?? coords(p);
}

export function placeFull(p: Place): string {
  const country = countryLabel(p.country);
  if (p.name && country && p.name !== country) return `${p.name}, ${country}`;
  return p.name ?? country ?? coords(p);
}

function coords(p: { lat: number; lng: number }): string {
  if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng)) return 'Unknown';
  return `${Math.abs(p.lat).toFixed(1)}°${p.lat >= 0 ? 'N' : 'S'} ${Math.abs(p.lng).toFixed(1)}°${p.lng >= 0 ? 'E' : 'W'}`;
}

function parse(iso: string | undefined): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function fmtDateTime(iso: string | undefined): string {
  const d = parse(iso);
  if (!d) return iso ?? '—';
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function fmtDate(iso: string | undefined): string {
  const d = parse(iso);
  if (!d) return iso ?? '—';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function span(ms: number): string {
  const m = Math.round(Math.abs(ms) / 60000);
  if (m < 1) return 'moments';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h${m % 60 && h < 6 ? ` ${m % 60}m` : ''}`;
  return `${Math.round(h / 24)}d`;
}

export function fmtAgo(iso: string | undefined, now = Date.now()): string {
  const d = parse(iso);
  if (!d) return '—';
  const diff = now - d.getTime();
  if (Math.abs(diff) < 45000) return 'just now';
  return diff >= 0 ? `${span(diff)} ago` : `in ${span(diff)}`;
}

export function fmtEta(s: Shipment, stage: StageDef, now = Date.now()): string {
  if (stage.terminal) return stage.label;
  const d = parse(s.eta);
  if (!d) return s.eta ? String(s.eta) : 'No ETA';
  const diff = d.getTime() - now;
  return diff >= 0 ? `ETA ${span(diff)}` : `${span(diff)} late`;
}

export function fmtNumber(n: number | undefined, unit = ''): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return `${n.toLocaleString(undefined, { maximumFractionDigits: 1 })}${unit}`;
}

export function fmtValue(v: unknown): string {
  if (v === null || v === undefined || v === '') return '∅';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 1e4) / 1e4);
  let s: string;
  if (typeof v === 'string') s = v;
  else if (typeof v === 'boolean') s = String(v);
  else {
    try {
      s = JSON.stringify(v) ?? String(v);
    } catch {
      s = String(v);
    }
  }
  return s.length > 30 ? `${s.slice(0, 29)}…` : s;
}

export interface Ends {
  origin: Place;
  destination: Place;
  originSite?: Site;
  destSite?: Site;
  currentSite?: Site;
}

const finitePoint = (p: { lat: number; lng: number } | undefined): boolean => !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng);

/**
 * Where an item's route starts and ends: at its linked places when it has them (so the line on the
 * globe meets the place's marker exactly), otherwise at the coordinates on the record.
 */
export function endsOf(s: Shipment, sites: ReadonlyMap<string, Site>): Ends {
  const originSite = s.originSiteId ? sites.get(s.originSiteId) : undefined;
  const destSite = s.destSiteId ? sites.get(s.destSiteId) : undefined;
  const currentSite = s.currentSiteId ? sites.get(s.currentSiteId) : undefined;
  return {
    origin: originSite && finitePoint(originSite) ? { ...s.origin, lat: originSite.lat, lng: originSite.lng } : s.origin,
    destination: destSite && finitePoint(destSite) ? { ...s.destination, lat: destSite.lat, lng: destSite.lng } : s.destination,
    originSite,
    destSite,
    currentSite: currentSite && finitePoint(currentSite) ? currentSite : undefined,
  };
}

/** A place's own name when the item is linked to one, otherwise what the record says. */
export function endName(place: Place, site: Site | undefined): string {
  return site?.name || placeFull(place);
}

/** Label of the stage a raw value stands for (id or alias); the raw value itself when it matches none. */
export function stageLabel(domain: DomainConfig, id: string): string {
  const wanted = id.trim().toLowerCase();
  const hit = domain.stages.find(
    (st) => st.id === id || st.id.toLowerCase() === wanted || (st.aliases ?? []).some((a) => a.trim().toLowerCase() === wanted),
  );
  return hit?.label ?? id;
}

/** A record written by hand (POST /api/models/:id/records) has no pipeline behind it. */
export function isManualLineage(l: { pipelineId?: string; pipelineName?: string; sources?: unknown[]; steps?: unknown[] }): boolean {
  if (!l.pipelineId || l.pipelineId === 'manual') return true;
  if (/^manual( entry)?$/i.test(l.pipelineName ?? '')) return true;
  return (l.sources?.length ?? 0) === 0 && (l.steps?.length ?? 0) === 0;
}
