/**
 * The working copy the Configure page edits. It mirrors DomainConfig, but every stage, mode and place type
 * carries a stable key, so an entry can be renamed, re-ordered or given a new id without the editor losing
 * track of it, and the three defaults point at keys instead of ids.
 */
import type { Appearance, Asset, DomainConfig, ModeDef, PlaceTypeDef, StageDef, Terms } from '@conflux/shared';

export type TabId = 'vocabulary' | 'stages' | 'modes' | 'places' | 'assets';
export const TAB_IDS: TabId[] = ['vocabulary', 'stages', 'modes', 'places', 'assets'];

export interface Keyed<T> {
  key: string;
  value: T;
  /** The id this entry has in the configuration stored on the server; undefined for entries not saved yet. */
  savedId: string | undefined;
  /** The id still follows the label (new entries, until the id is typed by hand). */
  autoId: boolean;
}

export interface Draft {
  terms: Terms;
  stages: Keyed<StageDef>[];
  modes: Keyed<ModeDef>[];
  placeTypes: Keyed<PlaceTypeDef>[];
  defaults: { stageKey: string; modeKey: string; placeTypeKey: string };
  linkRadiusKm: number;
  placeAppearance: Record<string, Appearance>;
}

let keySeq = 0;
export const newKey = (): string => `k${++keySeq}`;

function keyed<T extends { id: string }>(list: T[], savedIds: Set<string>, reuse: Keyed<T>[] | undefined): Keyed<T>[] {
  const taken = new Set<string>();
  return list.map((value) => {
    // the same entry keeps its key across a save or a discard, so the editor stays on what was selected
    const previous = reuse?.find((r) => r.value.id.trim() === value.id && !taken.has(r.key));
    if (previous) taken.add(previous.key);
    return { key: previous?.key ?? newKey(), value, savedId: savedIds.has(value.id) ? value.id : undefined, autoId: false };
  });
}

/**
 * `saved` is what the server holds: entries whose id exists there are treated as "in use by pipelines".
 * `reuse` is the working copy being replaced; entries with the same id keep their key.
 */
export function toDraft(config: DomainConfig, saved: DomainConfig | undefined, reuse?: Draft): Draft {
  // Stages are ordered by progress everywhere; the sort is stable, so equal values keep their given order.
  const stages = keyed([...config.stages].sort((a, b) => a.progress - b.progress), new Set(saved?.stages.map((s) => s.id)), reuse?.stages);
  const modes = keyed(config.modes, new Set(saved?.modes.map((m) => m.id)), reuse?.modes);
  const placeTypes = keyed(config.placeTypes, new Set(saved?.placeTypes.map((p) => p.id)), reuse?.placeTypes);
  const keyOf = <T extends { id: string }>(list: Keyed<T>[], id: string): string => (list.find((x) => x.value.id === id) ?? list[0])?.key ?? '';
  return {
    terms: { ...config.terms },
    stages,
    modes,
    placeTypes,
    defaults: {
      stageKey: keyOf(stages, config.defaults.stageId),
      modeKey: keyOf(modes, config.defaults.modeId),
      placeTypeKey: keyOf(placeTypes, config.defaults.placeTypeId),
    },
    linkRadiusKm: config.linkRadiusKm,
    placeAppearance: { ...config.placeAppearance },
  };
}

/**
 * For a save that finished while the working copy was being edited further: `latest` keeps its edits, and only
 * what the server now holds is recorded on it — each entry that was part of the saved copy (`sent`) is marked
 * as stored under the id it was sent with.
 */
export function rebaseDraft(latest: Draft, sent: Draft, stored: DomainConfig): Draft {
  const mark = <T extends { id: string }>(list: Keyed<T>[], sentList: Keyed<T>[], storedList: { id: string }[]): Keyed<T>[] => {
    const ids = new Set(storedList.map((x) => x.id));
    return list.map((x) => {
      const was = sentList.find((s) => s.key === x.key);
      if (!was) return x.savedId !== undefined && !ids.has(x.savedId) ? { ...x, savedId: undefined } : x;
      const id = was.value.id.trim();
      return ids.has(id) ? { ...x, savedId: id, autoId: false } : { ...x, savedId: undefined };
    });
  };
  return {
    ...latest,
    stages: mark(latest.stages, sent.stages, stored.stages),
    modes: mark(latest.modes, sent.modes, stored.modes),
    placeTypes: mark(latest.placeTypes, sent.placeTypes, stored.placeTypes),
  };
}

const cleanList = (list: string[] | undefined): string[] | undefined => {
  const out = (list ?? []).map((a) => a.trim()).filter(Boolean);
  return out.length ? out : undefined;
};

/** Drops neutral tuning values so an untouched appearance stays as small as the server's defaults. */
export function cleanAppearance(a: Appearance): Appearance {
  const out: Appearance = { shape: a.shape };
  if (a.assetId) out.assetId = a.assetId;
  if (a.scale !== undefined && a.scale !== 1) out.scale = a.scale;
  if (a.rotationYDeg !== undefined && a.rotationYDeg !== 0) out.rotationYDeg = a.rotationYDeg;
  if (a.yOffset !== undefined && a.yOffset !== 0) out.yOffset = a.yOffset;
  return out;
}

function withoutUndefined<T extends object>(o: T): T {
  const out = { ...o } as Record<string, unknown>;
  for (const k of Object.keys(out)) if (out[k] === undefined || out[k] === false) delete out[k];
  return out as T;
}

export function fromDraft(d: Draft, updatedAt: string): DomainConfig {
  const idOf = <T extends { id: string }>(list: Keyed<T>[], key: string): string => (list.find((x) => x.key === key) ?? list[0])?.value.id.trim() ?? '';
  return {
    terms: { item: d.terms.item.trim(), items: d.terms.items.trim(), place: d.terms.place.trim(), places: d.terms.places.trim() },
    // ordered by progress (stable: equal values keep the order of the list)
    stages: [...d.stages].sort((a, b) => a.value.progress - b.value.progress).map(({ value: s }) =>
      withoutUndefined<StageDef>({
        id: s.id.trim(),
        label: s.label.trim(),
        aliases: cleanList(s.aliases),
        color: s.color.toLowerCase(),
        progress: s.progress,
        behavior: s.behavior,
        appearance: s.appearance ? cleanAppearance(s.appearance) : undefined,
        scene: s.scene,
        terminal: s.terminal || undefined,
        exception: s.exception || undefined,
      }),
    ),
    modes: d.modes.map(({ value: m }) =>
      withoutUndefined<ModeDef>({
        id: m.id.trim(),
        label: m.label.trim(),
        aliases: cleanList(m.aliases),
        color: m.color.toLowerCase(),
        path: m.path,
        appearance: cleanAppearance(m.appearance),
      }),
    ),
    placeTypes: d.placeTypes.map(({ value: p }) =>
      withoutUndefined<PlaceTypeDef>({
        id: p.id.trim(),
        label: p.label.trim(),
        plural: p.plural.trim(),
        aliases: cleanList(p.aliases),
        color: p.color.toLowerCase(),
        icon: p.icon,
        role: p.role,
        appearance: cleanAppearance(p.appearance),
      }),
    ),
    defaults: { stageId: idOf(d.stages, d.defaults.stageKey), modeId: idOf(d.modes, d.defaults.modeKey), placeTypeId: idOf(d.placeTypes, d.defaults.placeTypeKey) },
    linkRadiusKm: d.linkRadiusKm,
    placeAppearance: Object.fromEntries(Object.entries(d.placeAppearance).map(([k, a]) => [k, cleanAppearance(a)])),
    updatedAt,
  };
}

/** Comparable form of a configuration: what matters for "is there anything unsaved?". */
export function fingerprint(c: DomainConfig): string {
  return JSON.stringify(fromDraft(toDraft(c, undefined), ''));
}

/** Ids are what pipelines write: lower-case, no spaces. */
export function slugify(label: string): string {
  return label
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}

export function uniqueId(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const root = base || 'item';
  if (!used.has(root)) return root;
  for (let i = 2; ; i++) if (!used.has(`${root}_${i}`)) return `${root}_${i}`;
}

// ───────────── editing entries ─────────────

export function patchEntry<T>(list: Keyed<T>[], key: string, patch: Partial<T>): Keyed<T>[] {
  return list.map((x) => (x.key === key ? { ...x, value: { ...x.value, ...patch } } : x));
}

/** Sets the label; while the entry is new and its id was not typed by hand, the id follows. */
export function relabel<T extends { id: string; label: string }>(list: Keyed<T>[], key: string, label: string): Keyed<T>[] {
  return list.map((x) => {
    if (x.key !== key) return x;
    if (!x.autoId) return { ...x, value: { ...x.value, label } };
    const id = uniqueId(slugify(label), list.filter((o) => o.key !== key).map((o) => o.value.id));
    return { ...x, value: { ...x.value, label, id } };
  });
}

/** Sets the id by hand, which stops it following the label. */
export function reId<T extends { id: string }>(list: Keyed<T>[], key: string, id: string): Keyed<T>[] {
  return list.map((x) => (x.key === key ? { ...x, autoId: false, value: { ...x.value, id } } : x));
}

export function newEntry<T extends { id: string; label: string }>(list: Keyed<T>[], value: T): Keyed<T> {
  const id = uniqueId(slugify(value.label), list.map((o) => o.value.id));
  return { key: newKey(), value: { ...value, id }, savedId: undefined, autoId: true };
}

export const issuesFor = (issues: Issue[], key: string, field?: Issue['field']): Issue[] => issues.filter((i) => i.key === key && (field === undefined || i.field === field));
export const fieldError = (issues: Issue[], key: string, field: Issue['field']): string | undefined => issues.find((i) => i.key === key && i.field === field && i.level === 'error')?.message;

// ───────────── colours ─────────────

/** Swatches that all reach 4.5:1 against the white surface, so labels and badges drawn in them stay readable. */
export const SWATCHES: { hex: string; name: string }[] = [
  { hex: '#475569', name: 'Slate' },
  { hex: '#1d4ed8', name: 'Blue' },
  { hex: '#0369a1', name: 'Sky' },
  { hex: '#0f766e', name: 'Teal' },
  { hex: '#047857', name: 'Green' },
  { hex: '#4d7c0f', name: 'Olive' },
  { hex: '#a16207', name: 'Ochre' },
  { hex: '#b45309', name: 'Amber' },
  { hex: '#c2410c', name: 'Orange' },
  { hex: '#b91c1c', name: 'Red' },
  { hex: '#be185d', name: 'Pink' },
  { hex: '#a21caf', name: 'Magenta' },
  { hex: '#7c3aed', name: 'Violet' },
  { hex: '#4338ca', name: 'Indigo' },
];

export const isHex = (s: string): boolean => /^#[0-9a-f]{6}$/i.test(s);

/** WCAG contrast ratio of a #rrggbb colour against white. */
export function contrastOnWhite(hex: string): number {
  if (!isHex(hex)) return 0;
  const lin = (i: number): number => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const l = 0.2126 * lin(1) + 0.7152 * lin(3) + 0.0722 * lin(5);
  return 1.05 / (l + 0.05);
}

// ───────────── validation ─────────────

export interface Issue {
  tab: TabId;
  level: 'error' | 'warning';
  message: string;
  /** Entry the issue is about. */
  key?: string;
  field?: 'id' | 'label' | 'plural' | 'aliases' | 'color' | 'progress';
}

const norm = (s: string): string => s.trim().toLowerCase();

function checkEntries<T extends { id: string; label: string; aliases?: string[]; color: string }>(tab: TabId, noun: string, list: Keyed<T>[], out: Issue[]): void {
  if (list.length === 0) {
    out.push({ tab, level: 'error', message: `Add at least one ${noun}.` });
    return;
  }
  const ids = list.map((x) => norm(x.value.id));
  // every raw value an entry answers to, to find two entries claiming the same one
  const claims = new Map<string, string[]>();
  for (const x of list) {
    const mine = new Set([norm(x.value.id), norm(x.value.label), ...(x.value.aliases ?? []).map(norm)].filter(Boolean));
    for (const v of mine) claims.set(v, [...(claims.get(v) ?? []), x.key]);
  }
  list.forEach((x, i) => {
    const name = x.value.label.trim() || x.value.id.trim() || `${noun} ${i + 1}`;
    const id = x.value.id.trim();
    if (!id) out.push({ tab, level: 'error', key: x.key, field: 'id', message: `"${name}" needs an id.` });
    else if (!/^[a-z0-9_-]+$/.test(id)) out.push({ tab, level: 'error', key: x.key, field: 'id', message: `The id "${id}" may only contain lower-case letters, digits, "_" and "-". Other spellings belong in the aliases.` });
    else if (id.length > 40) out.push({ tab, level: 'error', key: x.key, field: 'id', message: `The id "${id}" is longer than 40 characters.` });
    else if (ids.indexOf(norm(id)) !== i || ids.lastIndexOf(norm(id)) !== i) out.push({ tab, level: 'error', key: x.key, field: 'id', message: `The id "${id}" is used by more than one ${noun}.` });
    if (!x.value.label.trim()) out.push({ tab, level: 'error', key: x.key, field: 'label', message: `The ${noun} "${id || i + 1}" needs a label.` });
    else if (x.value.label.trim().length > 60) out.push({ tab, level: 'error', key: x.key, field: 'label', message: `The label of "${id || i + 1}" is longer than 60 characters.` });
    // Values are read as an id first, then a label, then an alias: a label another entry also answers to could never reach this one.
    else if ((claims.get(norm(x.value.label))?.length ?? 0) > 1) out.push({ tab, level: 'error', key: x.key, field: 'label', message: `The label "${x.value.label.trim()}" is also the id, label or an alias of another ${noun}, so a value written that way would be ambiguous.` });
    if (!isHex(x.value.color)) out.push({ tab, level: 'error', key: x.key, field: 'color', message: `"${name}" needs a colour written as #rrggbb.` });
    const aliases = (x.value.aliases ?? []).map(norm).filter(Boolean);
    const clash = aliases.find((a, ai) => aliases.indexOf(a) !== ai || (claims.get(a)?.length ?? 0) > 1);
    if (clash) out.push({ tab, level: 'error', key: x.key, field: 'aliases', message: `"${name}": the alias "${clash}" is also claimed by another ${noun} (or listed twice), so it would be ambiguous.` });
  });
}

export function validate(d: Draft): Issue[] {
  const out: Issue[] = [];
  (['item', 'items', 'place', 'places'] as const).forEach((k) => {
    if (!d.terms[k].trim()) out.push({ tab: 'vocabulary', level: 'error', message: 'Every one of the four words needs a value.' });
  });
  const vocab = out.filter((i) => i.tab === 'vocabulary');
  if (vocab.length > 1) out.splice(1, vocab.length - 1);

  checkEntries('stages', 'stage', d.stages, out);
  for (const s of d.stages) {
    if (!Number.isFinite(s.value.progress) || s.value.progress < 0 || s.value.progress > 1)
      out.push({ tab: 'stages', level: 'error', key: s.key, field: 'progress', message: `"${s.value.label || s.value.id}": progress must be between 0 and 100 %.` });
  }
  if (d.stages.length > 0 && !d.stages.some((s) => s.value.terminal))
    out.push({ tab: 'stages', level: 'warning', message: 'No stage is marked as terminal, so nothing will ever count as completed. Mark the stage that ends a journey.' });
  if (d.stages.length > 0 && !d.stages.some((s) => s.value.behavior === 'moving'))
    out.push({ tab: 'stages', level: 'warning', message: 'No stage has the behaviour "Travelling", so nothing will be drawn moving along its route.' });

  checkEntries('modes', 'transport mode', d.modes, out);
  checkEntries('places', 'place type', d.placeTypes, out);
  for (const p of d.placeTypes) {
    if (!p.value.plural.trim()) out.push({ tab: 'places', level: 'error', key: p.key, field: 'plural', message: `"${p.value.label || p.value.id}" needs a plural.` });
  }
  if (!Number.isFinite(d.linkRadiusKm) || d.linkRadiusKm < 0 || d.linkRadiusKm > 1000) out.push({ tab: 'places', level: 'error', message: 'The link radius must be a distance between 0 and 1000 km.' });
  return out;
}

/** Best guess at which tab a server validation message is about, so it can be shown where it can be fixed. */
export function tabOfServerMessage(message: string): TabId | undefined {
  const m = message.toLowerCase();
  if (/place ?appearance|per-place|place ?type|placetypes|link ?radius|plural|icon|\brole\b/.test(m)) return 'places';
  if (/\bterms?\b|vocabulary/.test(m)) return 'vocabulary';
  if (/\bmodes?\b|modeid|\bpath\b/.test(m)) return 'modes';
  if (/\bstages?\b|stageid|progress|behaviou?r|scene|terminal/.test(m)) return 'stages';
  if (/\bterms?\b|vocabulary/.test(m)) return 'vocabulary';
  if (/asset/.test(m)) return 'assets';
  return undefined;
}

// ───────────── where an asset is used in the working copy ─────────────

export function assetUsage(d: Draft, assetId: string, siteName: (key: string) => string): string[] {
  const out: string[] = [];
  for (const s of d.stages) if (s.value.appearance?.assetId === assetId) out.push(`Stage: ${s.value.label || s.value.id}`);
  for (const m of d.modes) if (m.value.appearance.assetId === assetId) out.push(`Transport mode: ${m.value.label || m.value.id}`);
  for (const p of d.placeTypes) if (p.value.appearance.assetId === assetId) out.push(`Place type: ${p.value.label || p.value.id}`);
  for (const [k, a] of Object.entries(d.placeAppearance)) if (a.assetId === assetId) out.push(`${d.terms.place}: ${siteName(k)}`);
  return out;
}

/** Removes every reference to an asset that no longer exists (the shape underneath takes over). */
export function stripAsset(d: Draft, assetId: string): Draft {
  const strip = (a: Appearance): Appearance => {
    if (a.assetId !== assetId) return a;
    const { assetId: _gone, ...rest } = a;
    return rest;
  };
  return {
    ...d,
    stages: d.stages.map((s) => (s.value.appearance?.assetId === assetId ? { ...s, value: { ...s.value, appearance: strip(s.value.appearance) } } : s)),
    modes: d.modes.map((m) => (m.value.appearance.assetId === assetId ? { ...m, value: { ...m.value, appearance: strip(m.value.appearance) } } : m)),
    placeTypes: d.placeTypes.map((p) => (p.value.appearance.assetId === assetId ? { ...p, value: { ...p.value, appearance: strip(p.value.appearance) } } : p)),
    placeAppearance: Object.fromEntries(Object.entries(d.placeAppearance).map(([k, a]) => [k, strip(a)])),
  };
}

// ───────────── .glb pre-checks ─────────────

export const MAX_GLB_BYTES = 25 * 1024 * 1024;

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Cheap checks before any byte is sent; the server repeats them and adds its own. Resolves to a problem, or undefined when the file looks right. */
export async function checkGlbFile(file: File): Promise<string | undefined> {
  if (!/\.glb$/i.test(file.name)) return `"${file.name}" is not a .glb file. Export the model as binary glTF 2.0 (.glb).`;
  if (file.size === 0) return `"${file.name}" is empty.`;
  if (file.size > MAX_GLB_BYTES) return `"${file.name}" is ${formatBytes(file.size)}; the limit is 25 MB. Reduce textures or decimate the mesh.`;
  let head: Uint8Array;
  try {
    head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  } catch {
    return `"${file.name}" could not be read.`;
  }
  // "glTF" in ASCII, then the container version as a little-endian uint32
  if (head.length < 12 || head[0] !== 0x67 || head[1] !== 0x6c || head[2] !== 0x54 || head[3] !== 0x46)
    return `"${file.name}" is not a binary glTF file (it does not start with the glTF signature). A renamed .gltf, .obj or .fbx will not work.`;
  const version = new DataView(head.buffer).getUint32(4, true);
  if (version !== 2) return `"${file.name}" is glTF version ${version}; only glTF 2.0 is supported.`;
  return unsupportedCompression(file);
}

/** Compression schemes whose decoders this app does not ship: a model that needs one cannot be drawn. */
const UNSUPPORTED: { extension: string; needed: (doc: GltfDoc) => boolean; message: string }[] = [
  {
    extension: 'KHR_draco_mesh_compression',
    // The viewer fails on any Draco-compressed mesh, whether or not the file calls the extension required.
    needed: (doc) => listed(doc.extensionsRequired, 'KHR_draco_mesh_compression') || listed(doc.extensionsUsed, 'KHR_draco_mesh_compression'),
    message: 'its meshes are Draco-compressed, which this viewer cannot decode. Export it again without Draco compression (Meshopt compression is fine)',
  },
  {
    extension: 'KHR_texture_basisu',
    needed: (doc) => listed(doc.extensionsRequired, 'KHR_texture_basisu'),
    message: 'its textures are KTX2/Basis-compressed, which this viewer cannot decode. Export it again with PNG, JPEG or WebP textures',
  },
];

interface GltfDoc {
  extensionsUsed?: unknown;
  extensionsRequired?: unknown;
}

const listed = (list: unknown, name: string): boolean => Array.isArray(list) && list.includes(name);

/** Reads the model's JSON chunk and names a compression it depends on that cannot be shown; undefined when there is none. */
async function unsupportedCompression(file: File): Promise<string | undefined> {
  let doc: GltfDoc;
  try {
    const head = new DataView(await file.slice(12, 20).arrayBuffer());
    if (head.byteLength < 8 || head.getUint32(4, true) !== 0x4e4f534a) return undefined; // not JSON first: the server explains
    const length = head.getUint32(0, true);
    if (length === 0 || 20 + length > file.size) return undefined;
    const parsed: unknown = JSON.parse(await file.slice(20, 20 + length).text());
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    doc = parsed as GltfDoc;
  } catch {
    // Damaged files are the server's to describe.
    return undefined;
  }
  const hit = UNSUPPORTED.find((u) => u.needed(doc));
  return hit ? `"${file.name}" cannot be displayed: ${hit.message}.` : undefined;
}

export function assetNameFromFile(fileName: string): string {
  const base = fileName.replace(/\.glb$/i, '').replace(/[_-]+/g, ' ').trim();
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : 'Model';
}

export function assetById(assets: Asset[], id: string | undefined): Asset | undefined {
  return id ? assets.find((a) => a.id === id) : undefined;
}
