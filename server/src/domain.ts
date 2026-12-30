/**
 * Domain configuration on the server: validation of what the UI sends, and resolution of raw record
 * values (stage, mode, place type) to the configured definitions.
 */
import { BUILTIN_SHAPES, DEFAULT_DOMAIN, PLACE_ICONS, SCENE_KINDS } from '@conflux/shared';
import type { Appearance, DomainConfig, ModeDef, PlaceTypeDef, StageDef, Terms } from '@conflux/shared';
import { HttpError } from './contracts.ts';

export const DOMAIN_LIMITS = {
  idLength: 40,
  labelLength: 60,
  termLength: 40,
  aliases: 50,
  entries: 100,
  scaleMin: 0.05,
  scaleMax: 20,
  yOffset: 10,
  linkRadiusKm: 1000,
  placeAppearances: 5000,
  placeKeyLength: 400,
} as const;

const ID_PATTERN = /^[a-z0-9_-]+$/;
const COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
const BEHAVIORS: StageDef['behavior'][] = ['moving', 'at_origin', 'at_destination', 'at_place'];
const PATHS: ModeDef['path'][] = ['surface', 'arc'];
const PLACE_TYPE_ROLES: PlaceTypeDef['role'][] = ['source', 'destination', 'both', 'waypoint'];

type Obj = Record<string, unknown>;

function fail(message: string): never {
  throw new HttpError(400, message);
}

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function label(value: unknown, what: string, max: number): string {
  if (typeof value !== 'string' || value.trim() === '') fail(`${what} is required and must be a non-empty text`);
  const text = (value as string).trim();
  if (text.length > max) fail(`${what} is too long (${text.length} characters; at most ${max})`);
  return text;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], what: string): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    fail(`${what} must be one of ${allowed.join(', ')} (got ${JSON.stringify(value) ?? 'nothing'})`);
  }
  return value as T;
}

function color(value: unknown, what: string): string {
  if (typeof value !== 'string' || !COLOR_PATTERN.test(value.trim())) fail(`${what} must be a colour written as #rrggbb (got ${JSON.stringify(value) ?? 'nothing'})`);
  return (value as string).trim().toLowerCase();
}

function numberIn(value: unknown, min: number, max: number, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    fail(`${what} must be a number between ${min} and ${max} (got ${JSON.stringify(value) ?? 'nothing'})`);
  }
  return value as number;
}

function optionalFlag(value: unknown, what: string): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value !== 'boolean') fail(`${what} must be true or false`);
  return value as boolean;
}

function appearance(value: unknown, what: string, assetExists: (id: string) => boolean): Appearance {
  if (!isObj(value)) fail(`${what} is required and must be an object with a "shape"`);
  const raw = value as Obj;
  const out: Appearance = { shape: oneOf(raw.shape, BUILTIN_SHAPES, `${what}: shape`) };
  if (raw.assetId !== undefined && raw.assetId !== null && raw.assetId !== '') {
    if (typeof raw.assetId !== 'string') fail(`${what}: assetId must be the id of an uploaded model`);
    if (!assetExists(raw.assetId as string)) fail(`${what}: the uploaded model "${String(raw.assetId)}" does not exist (it may have been deleted)`);
    out.assetId = raw.assetId as string;
  }
  if (raw.scale !== undefined && raw.scale !== null) out.scale = numberIn(raw.scale, DOMAIN_LIMITS.scaleMin, DOMAIN_LIMITS.scaleMax, `${what}: scale`);
  if (raw.rotationYDeg !== undefined && raw.rotationYDeg !== null) out.rotationYDeg = numberIn(raw.rotationYDeg, -360, 360, `${what}: rotation`);
  if (raw.yOffset !== undefined && raw.yOffset !== null) out.yOffset = numberIn(raw.yOffset, -DOMAIN_LIMITS.yOffset, DOMAIN_LIMITS.yOffset, `${what}: vertical offset`);
  return out;
}

interface Named {
  id: string;
  label: string;
  aliases?: string[];
}

/** Checks the id/label/aliases part shared by stages, modes and place types, and returns the cleaned entries in order. */
function namedList(value: unknown, kind: string, plural: string): { raw: Obj; named: Named; what: string }[] {
  if (!Array.isArray(value) || value.length === 0) fail(`At least one ${kind} is required`);
  const list = value as unknown[];
  if (list.length > DOMAIN_LIMITS.entries) fail(`Too many ${plural} (${list.length}; at most ${DOMAIN_LIMITS.entries})`);
  const ids = new Set<string>();
  const out = list.map((entry, i) => {
    if (!isObj(entry)) fail(`${cap(kind)} #${i + 1} must be an object`);
    const raw = entry as Obj;
    if (typeof raw.id !== 'string' || raw.id.trim() === '') fail(`${cap(kind)} #${i + 1} has no id`);
    const id = (raw.id as string).trim();
    if (!ID_PATTERN.test(id)) fail(`${cap(kind)} id "${id}" may only contain lower-case letters, digits, "_" and "-"`);
    if (id.length > DOMAIN_LIMITS.idLength) fail(`${cap(kind)} id "${id}" is too long (at most ${DOMAIN_LIMITS.idLength} characters)`);
    if (ids.has(id)) fail(`${cap(kind)} id "${id}" is used more than once`);
    ids.add(id);
    const what = `${cap(kind)} "${id}"`;
    const named: Named = { id, label: label(raw.label, `${what}: label`, DOMAIN_LIMITS.labelLength) };
    if (raw.aliases !== undefined && raw.aliases !== null) {
      if (!Array.isArray(raw.aliases)) fail(`${what}: aliases must be a list of texts`);
      const aliases = raw.aliases as unknown[];
      if (aliases.length > DOMAIN_LIMITS.aliases) fail(`${what}: too many aliases (at most ${DOMAIN_LIMITS.aliases})`);
      const cleaned = aliases.map((a) => label(a, `${what}: alias`, DOMAIN_LIMITS.labelLength));
      if (cleaned.length) named.aliases = cleaned;
    }
    return { raw, named, what };
  });

  // A value written by a pipeline has to lead to exactly one entry, however it is capitalised.
  const owner = new Map<string, string>();
  for (const { named } of out) owner.set(named.id, named.id);
  // So has a label: values are matched against ids first, then labels, so a label that is also another entry's id
  // or label could never reach its own entry.
  for (const { named, what } of out) {
    const key = named.label.toLowerCase();
    const other = owner.get(key);
    if (other !== undefined && other !== named.id) fail(`${what}: label "${named.label}" already means ${kind} "${other}"`);
    owner.set(key, named.id);
  }
  for (const { named, what } of out) {
    const own = new Set<string>();
    const kept: string[] = [];
    for (const alias of named.aliases ?? []) {
      const key = alias.toLowerCase();
      if (own.has(key)) fail(`${what}: alias "${alias}" is listed more than once`);
      own.add(key);
      const other = owner.get(key);
      if (other !== undefined && other !== named.id) fail(`${what}: alias "${alias}" already means ${kind} "${other}"`);
      // Repeating the entry's own id or label as an alias adds nothing.
      if (other === named.id && (key === named.id || key === named.label.toLowerCase())) continue;
      owner.set(key, named.id);
      kept.push(alias);
    }
    if (kept.length) named.aliases = kept;
    else delete named.aliases;
  }
  return out;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Validates a domain configuration sent by a client and returns a clean copy (unknown properties dropped,
 * colours lower-cased, texts trimmed). `updatedAt` is not taken from the input: the store stamps it.
 * Throws HttpError(400) naming the first problem.
 */
export function validateDomain(input: unknown, assetExists: (id: string) => boolean): DomainConfig {
  if (!isObj(input)) fail('The domain configuration must be a JSON object');
  const body = input as Obj;

  if (!isObj(body.terms)) fail('"terms" is required: the words for an item and a place, singular and plural');
  const rawTerms = body.terms as Obj;
  const terms: Terms = {
    item: label(rawTerms.item, 'Term for one item', DOMAIN_LIMITS.termLength),
    items: label(rawTerms.items, 'Term for several items', DOMAIN_LIMITS.termLength),
    place: label(rawTerms.place, 'Term for one place', DOMAIN_LIMITS.termLength),
    places: label(rawTerms.places, 'Term for several places', DOMAIN_LIMITS.termLength),
  };

  const stages: StageDef[] = namedList(body.stages, 'stage', 'stages').map(({ raw, named, what }) => {
    const stage: StageDef = {
      ...named,
      color: color(raw.color, `${what}: colour`),
      progress: numberIn(raw.progress, 0, 1, `${what}: progress`),
      behavior: oneOf(raw.behavior, BEHAVIORS, `${what}: behaviour`),
      scene: oneOf(raw.scene, SCENE_KINDS, `${what}: scene`),
    };
    if (raw.appearance !== undefined && raw.appearance !== null) stage.appearance = appearance(raw.appearance, `${what}: appearance`, assetExists);
    if (optionalFlag(raw.terminal, `${what}: terminal`)) stage.terminal = true;
    if (optionalFlag(raw.exception, `${what}: exception`)) stage.exception = true;
    return stage;
  });

  const modes: ModeDef[] = namedList(body.modes, 'mode', 'modes').map(({ raw, named, what }) => ({
    ...named,
    color: color(raw.color, `${what}: colour`),
    path: oneOf(raw.path, PATHS, `${what}: path`),
    appearance: appearance(raw.appearance, `${what}: appearance`, assetExists),
  }));

  const placeTypes: PlaceTypeDef[] = namedList(body.placeTypes, 'place type', 'place types').map(({ raw, named, what }) => {
    const { id, label: typeLabel, aliases } = named;
    const type: PlaceTypeDef = {
      id,
      label: typeLabel,
      plural: label(raw.plural, `${what}: plural`, DOMAIN_LIMITS.labelLength),
      color: color(raw.color, `${what}: colour`),
      icon: oneOf(raw.icon, PLACE_ICONS, `${what}: icon`),
      role: oneOf(raw.role, PLACE_TYPE_ROLES, `${what}: role`),
      appearance: appearance(raw.appearance, `${what}: appearance`, assetExists),
    };
    if (aliases) type.aliases = aliases;
    return type;
  });

  if (!isObj(body.defaults)) fail('"defaults" is required: the default stage, mode and place type');
  const rawDefaults = body.defaults as Obj;
  const existing = (value: unknown, list: { id: string }[], what: string): string => {
    if (typeof value !== 'string' || !list.some((e) => e.id === value)) {
      fail(`The default ${what} "${String(value ?? '')}" is not one of the configured ${what}s (${list.map((e) => e.id).join(', ')})`);
    }
    return value as string;
  };
  const defaults = {
    stageId: existing(rawDefaults.stageId, stages, 'stage'),
    modeId: existing(rawDefaults.modeId, modes, 'mode'),
    placeTypeId: existing(rawDefaults.placeTypeId, placeTypes, 'place type'),
  };

  const linkRadiusKm = numberIn(body.linkRadiusKm, 0, DOMAIN_LIMITS.linkRadiusKm, 'Link radius (km)');

  const placeAppearance: Record<string, Appearance> = {};
  if (body.placeAppearance !== undefined && body.placeAppearance !== null) {
    if (!isObj(body.placeAppearance)) fail('"placeAppearance" must be an object keyed by "<modelId>|<recordKey>"');
    const entries = Object.entries(body.placeAppearance as Obj);
    if (entries.length > DOMAIN_LIMITS.placeAppearances) fail(`Too many per-place looks (${entries.length}; at most ${DOMAIN_LIMITS.placeAppearances})`);
    for (const [key, value] of entries) {
      const bar = key.indexOf('|');
      if (bar <= 0 || bar === key.length - 1 || key.length > DOMAIN_LIMITS.placeKeyLength || key !== key.trim()) {
        fail(`Per-place look "${key}": the key must be "<modelId>|<recordKey>"`);
      }
      placeAppearance[key] = appearance(value, `Per-place look "${key}"`, assetExists);
    }
  }

  return { terms, stages, modes, placeTypes, defaults, linkRadiusKm, placeAppearance, updatedAt: DEFAULT_DOMAIN.updatedAt };
}

/** Human-readable places where an uploaded model is referenced, e.g. "Place type: Store". */
export function assetUsage(domain: DomainConfig, assetId: string): string[] {
  const used: string[] = [];
  for (const s of domain.stages) if (s.appearance?.assetId === assetId) used.push(`Stage: ${s.label}`);
  for (const m of domain.modes) if (m.appearance.assetId === assetId) used.push(`Mode: ${m.label}`);
  for (const t of domain.placeTypes) if (t.appearance.assetId === assetId) used.push(`Place type: ${t.label}`);
  for (const [key, a] of Object.entries(domain.placeAppearance)) {
    if (a.assetId === assetId) used.push(`Place: ${key.slice(key.indexOf('|') + 1)}`);
  }
  return used;
}

// ───────────── resolution of raw values ─────────────

function token(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim().toLowerCase();
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  return '';
}

/** id first, then label, then alias; all compared trimmed and case-insensitively. */
function lookup<T extends Named>(list: T[]): (value: unknown) => T | undefined {
  const byId = new Map<string, T>();
  const byLabel = new Map<string, T>();
  const byAlias = new Map<string, T>();
  for (const entry of list) {
    if (!byId.has(entry.id.toLowerCase())) byId.set(entry.id.toLowerCase(), entry);
    const l = entry.label.trim().toLowerCase();
    if (!byLabel.has(l)) byLabel.set(l, entry);
    for (const alias of entry.aliases ?? []) {
      const a = alias.trim().toLowerCase();
      if (!byAlias.has(a)) byAlias.set(a, entry);
    }
  }
  return (value) => {
    const t = token(value);
    if (t === '') return undefined;
    return byId.get(t) ?? byLabel.get(t) ?? byAlias.get(t);
  };
}

export interface DomainResolver {
  config: DomainConfig;
  /** The definition a raw value names, or undefined when it is empty or matches nothing. */
  matchStage(value: unknown): StageDef | undefined;
  matchMode(value: unknown): ModeDef | undefined;
  matchPlaceType(value: unknown): PlaceTypeDef | undefined;
  /** As above, falling back to the configured default. */
  stage(value: unknown): StageDef;
  mode(value: unknown): ModeDef;
  placeType(value: unknown): PlaceTypeDef;
  stageById(id: string): StageDef | undefined;
  /** Journey progress while in `stage`: [its own nominal progress, the progress of the next stage in order]. */
  band(stage: StageDef): [number, number];
}

const resolvers = new WeakMap<DomainConfig, DomainResolver>();

/** Lookup tables for one configuration; cached per configuration object. */
export function resolverFor(config: DomainConfig): DomainResolver {
  const cached = resolvers.get(config);
  if (cached) return cached;

  const matchStage = lookup(config.stages);
  const matchMode = lookup(config.modes);
  const matchPlaceType = lookup(config.placeTypes);
  // A stored configuration is always valid; these fallbacks only guard a hand-edited database.
  const defaultStage = config.stages.find((s) => s.id === config.defaults.stageId) ?? config.stages[0];
  const defaultMode = config.modes.find((m) => m.id === config.defaults.modeId) ?? config.modes[0];
  const defaultPlaceType = config.placeTypes.find((t) => t.id === config.defaults.placeTypeId) ?? config.placeTypes[0];

  // Stages are ordered by progress; equal progress keeps the configured order.
  const ordered = config.stages.map((stage, i) => ({ stage, i })).sort((a, b) => a.stage.progress - b.stage.progress || a.i - b.i);
  const bands = new Map<string, [number, number]>();
  ordered.forEach(({ stage }, i) => {
    const next = ordered[i + 1]?.stage.progress ?? 1;
    bands.set(stage.id, [stage.progress, Math.max(stage.progress, next)]);
  });
  const byId = new Map(config.stages.map((s) => [s.id, s]));

  const resolver: DomainResolver = {
    config,
    matchStage,
    matchMode,
    matchPlaceType,
    stage: (value) => matchStage(value) ?? defaultStage,
    mode: (value) => matchMode(value) ?? defaultMode,
    placeType: (value) => matchPlaceType(value) ?? defaultPlaceType,
    stageById: (id) => byId.get(id),
    band: (stage) => bands.get(stage.id) ?? [stage.progress, stage.progress],
  };
  resolvers.set(config, resolver);
  return resolver;
}
