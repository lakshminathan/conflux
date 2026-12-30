import { mkdtempSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import Fastify from 'fastify';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_DOMAIN } from '@conflux/shared';
import type { Asset, DataModel, DomainConfig, ModelField, RecordTrace, ServerEvent, Shipment, Site, SiteDetail } from '@conflux/shared';
import { createBus } from './bus.ts';
import { connectors } from './connectors/index.ts';
import { snapshot } from './connectors/simulator.ts';
import { HttpError } from './contracts.ts';
import type { Store } from './contracts.ts';
import { assetUsage, resolverFor, validateDomain } from './domain.ts';
import { createEngine } from './engine/index.ts';
import { attachmentHeader, cleanFileName, cleanName, validateGlb } from './glb.ts';
import { distanceKm } from './fields.ts';
import { createLiveUpdates } from './live.ts';
import { createQuality } from './quality/service.ts';
import { MAX_PARAM_LENGTH } from './routes/deps.ts';
import type { RouteDeps } from './routes/deps.ts';
import { assetRoutes, domainRoutes } from './routes/domain.ts';
import { modelRoutes } from './routes/models.ts';
import { systemRoutes } from './routes/system.ts';
import { traceRoutes } from './routes/trace.ts';
import { trackingRoutes } from './routes/tracking.ts';
import { DEMO_PLACE_PIPELINE, DEMO_TRACKING_PIPELINE, primeDemoPlaces, seedDemo, seedDemoPlacesIfMissing } from './seed.ts';
import { listSites, siteDetail, siteRelations, siteWorld } from './sites.ts';
import { assetsDirFor, createStore } from './store.ts';
import { estimateProgress, listShipments, shipmentDetail, trackingContext } from './tracking.ts';

const tmp = mkdtempSync(join(tmpdir(), 'conflux-domain-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const clone = <T>(value: T): T => structuredClone(value);
const noAssets = () => false;

function rejection(fn: () => unknown): { status: number; message: string } {
  try {
    fn();
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, message: e.message };
    throw e;
  }
  throw new Error('expected a rejection');
}

/** A field-sampling domain that has nothing to do with logistics. */
const LAB_DOMAIN: DomainConfig = {
  terms: { item: 'Sample', items: 'Samples', place: 'Facility', places: 'Facilities' },
  stages: [
    { id: 'reported', label: 'Reported', color: '#059669', progress: 1, behavior: 'at_destination', scene: 'arrived', terminal: true },
    { id: 'collected', label: 'Collected', aliases: ['Picked up', 'NEW'], color: '#64748b', progress: 0, behavior: 'at_origin', scene: 'loading' },
    { id: 'courier', label: 'With courier', aliases: ['in flight'], color: '#d97706', progress: 0.1, behavior: 'moving', scene: 'travel' },
    { id: 'lab', label: 'In the lab', aliases: ['analysis', 'QC hold'], color: '#7c3aed', progress: 0.7, behavior: 'at_place', scene: 'inspection' },
  ],
  modes: [
    { id: 'drone', label: 'Drone', aliases: ['UAV'], color: '#7c3aed', path: 'arc', appearance: { shape: 'plane' } },
    { id: 'bike', label: 'Bike courier', color: '#059669', path: 'surface', appearance: { shape: 'van', scale: 0.5 } },
  ],
  placeTypes: [
    { id: 'clinic', label: 'Clinic', plural: 'Clinics', aliases: ['GP', 'surgery'], color: '#be185d', icon: 'hospital', role: 'source', appearance: { shape: 'office' } },
    { id: 'laboratory', label: 'Laboratory', plural: 'Laboratories', aliases: ['LAB'], color: '#0f766e', icon: 'flask-conical', role: 'destination', appearance: { shape: 'depot' } },
    { id: 'hub', label: 'Courier hub', plural: 'Courier hubs', color: '#2563eb', icon: 'package', role: 'waypoint', appearance: { shape: 'warehouse' } },
  ],
  defaults: { stageId: 'courier', modeId: 'bike', placeTypeId: 'hub' },
  linkRadiusKm: 5,
  placeAppearance: {},
  updatedAt: '1970-01-01T00:00:00.000Z',
};

const SAMPLE_FIELDS: ModelField[] = [
  { name: 'sample_id', type: 'string', required: true, role: 'trackingId' },
  { name: 'state', type: 'string', role: 'stage' },
  { name: 'by', type: 'string', role: 'mode' },
  { name: 'from_lat', type: 'number', required: true, role: 'originLat' },
  { name: 'from_lng', type: 'number', required: true, role: 'originLng' },
  { name: 'to_lat', type: 'number', required: true, role: 'destLat' },
  { name: 'to_lng', type: 'number', required: true, role: 'destLng' },
  { name: 'lat', type: 'number', role: 'currentLat' },
  { name: 'lng', type: 'number', role: 'currentLng' },
  { name: 'from_facility', type: 'string', role: 'originPlaceId' },
  { name: 'to_facility', type: 'string', role: 'destPlaceId' },
  { name: 'at_facility', type: 'string', role: 'currentPlaceId' },
];

const FACILITY_FIELDS: ModelField[] = [
  { name: 'code', type: 'string', required: true, role: 'placeId' },
  { name: 'title', type: 'string', role: 'placeName' },
  { name: 'kind', type: 'string', role: 'placeType' },
  { name: 'lat', type: 'number', required: true, role: 'placeLat' },
  { name: 'lng', type: 'number', required: true, role: 'placeLng' },
  { name: 'country', type: 'string', role: 'placeCountry' },
  { name: 'beds', type: 'number', role: 'placeCapacity' },
];

const lineage = { pipelineId: 'p', pipelineName: 'P', runId: 'r', sources: [], steps: [] };

/** A lab world: clinics on the equator at lng 0 and 0.02, a hub at lng 5, a lab at lng 10. */
function labWorld(domain: DomainConfig = LAB_DOMAIN) {
  const store = createStore(':memory:');
  store.setDomain(validateDomain(domain, noAssets));
  const samples = store.createModel({ name: 'Sample', primaryKey: ['sample_id'], fields: SAMPLE_FIELDS });
  const facilities = store.createModel({ name: 'Facility', primaryKey: ['code'], fields: FACILITY_FIELDS });
  const put = (model: DataModel, rows: Record<string, unknown>[]) => store.writeRecords(model.id, rows.map((data) => ({ data, lineage })), 'upsert');
  put(facilities, [
    { code: 'CL-1', title: 'North clinic', kind: 'GP', lat: 0, lng: 0, country: 'ke', beds: 12 },
    { code: 'CL-2', title: 'South clinic', kind: 'Clinic', lat: 0, lng: 0.02 },
    { code: 'HUB', title: 'Midway hub', kind: 'something unknown', lat: 0, lng: 5 },
    { code: 'LAB-A', title: 'Central lab', kind: 'lab', lat: 0, lng: 10 },
  ]);
  const key = (code: string) => `${facilities.id}|${code}`;
  const sample = (id: string, over: Record<string, unknown> = {}) => ({ sample_id: id, from_lat: 0, from_lng: 0, to_lat: 0, to_lng: 10, ...over });
  return { store, samples, facilities, put, key, sample };
}

describe('domain validation', () => {
  const invalid = (mutate: (d: DomainConfig) => void, assetExists = noAssets) => {
    const draft = clone(DEFAULT_DOMAIN);
    mutate(draft);
    const { status, message } = rejection(() => validateDomain(draft, assetExists));
    expect(status).toBe(400);
    return message;
  };

  it('accepts the default and a non-logistics configuration, cleaning what it stores', () => {
    expect(validateDomain(clone(DEFAULT_DOMAIN), noAssets)).toEqual(DEFAULT_DOMAIN);
    expect(validateDomain(clone(LAB_DOMAIN), noAssets)).toEqual(LAB_DOMAIN);
    const messy = clone(DEFAULT_DOMAIN) as DomainConfig & { extra?: unknown };
    messy.extra = 'dropped';
    messy.terms.item = '  Parcel ';
    messy.stages[0].color = '#AABBCC';
    messy.stages[0].aliases = ['At origin', 'Booked', 'origin'];
    messy.updatedAt = '2099-01-01T00:00:00.000Z';
    const clean = validateDomain(messy, noAssets);
    expect(clean.terms.item).toBe('Parcel');
    expect(clean.stages[0].color).toBe('#aabbcc');
    // Its own id and label are not kept as aliases.
    expect(clean.stages[0].aliases).toEqual(['Booked']);
    expect('extra' in clean).toBe(false);
    expect(clean.updatedAt).toBe(DEFAULT_DOMAIN.updatedAt);
  });

  it('names the problem', () => {
    expect(rejection(() => validateDomain(null, noAssets)).message).toMatch(/must be a JSON object/);
    expect(invalid((d) => (d.terms.item = '  '))).toMatch(/Term for one item is required/);
    expect(invalid((d) => (d.terms.places = 'x'.repeat(41)))).toMatch(/too long/);
    expect(invalid((d) => (d.stages = []))).toMatch(/At least one stage is required/);
    expect(invalid((d) => (d.modes = []))).toMatch(/At least one mode is required/);
    expect(invalid((d) => (d.placeTypes = []))).toMatch(/At least one place type is required/);
    expect(invalid((d) => (d.stages[1].id = 'origin'))).toMatch(/Stage id "origin" is used more than once/);
    expect(invalid((d) => (d.modes[0].id = 'Sea Freight'))).toMatch(/may only contain lower-case letters/);
    expect(invalid((d) => (d.placeTypes[0].id = ''))).toMatch(/Place type #1 has no id/);
    expect(invalid((d) => (d.stages[2].label = ''))).toMatch(/Stage "in_transit": label is required/);
    expect(invalid((d) => (d.placeTypes[1].plural = ''))).toMatch(/Place type "port": plural is required/);
    expect(invalid((d) => (d.stages[0].color = 'red'))).toMatch(/Stage "origin": colour must be a colour written as #rrggbb/);
    expect(invalid((d) => (d.modes[1].color = '#12345'))).toMatch(/#rrggbb/);
    expect(invalid((d) => (d.stages[3].progress = 1.5))).toMatch(/Stage "dest_port": progress must be a number between 0 and 1/);
    expect(invalid((d) => (d.stages[3].progress = Number.NaN))).toMatch(/progress/);
    expect(invalid((d) => ((d.stages[0] as { behavior: string }).behavior = 'flying'))).toMatch(/behaviour must be one of moving, at_origin/);
    expect(invalid((d) => ((d.stages[0] as { scene: string }).scene = 'disco'))).toMatch(/scene must be one of auto, loading/);
    expect(invalid((d) => ((d.modes[0] as { path: string }).path = 'tunnel'))).toMatch(/path must be one of surface, arc/);
    expect(invalid((d) => ((d.modes[0].appearance as { shape: string }).shape = 'rocket'))).toMatch(/Mode "sea": appearance: shape must be one of ship, plane/);
    expect(invalid((d) => ((d.placeTypes[0] as { icon: string }).icon = 'castle'))).toMatch(/icon must be one of factory, anchor/);
    expect(invalid((d) => ((d.placeTypes[0] as { role: string }).role = 'sink'))).toMatch(/role must be one of source, destination, both, waypoint/);
    expect(invalid((d) => (d.defaults.stageId = 'gone'))).toMatch(/default stage "gone" is not one of the configured stages/);
    expect(invalid((d) => (d.defaults.modeId = 'teleport'))).toMatch(/default mode "teleport"/);
    expect(invalid((d) => (d.defaults.placeTypeId = 'moon'))).toMatch(/default place type "moon"/);
    expect(invalid((d) => (d.linkRadiusKm = 1001))).toMatch(/Link radius \(km\) must be a number between 0 and 1000/);
    expect(invalid((d) => (d.linkRadiusKm = -1))).toMatch(/Link radius/);
    expect(invalid((d) => (d.modes[0].appearance.scale = 100))).toMatch(/scale must be a number between 0.05 and 20/);
    expect(invalid((d) => (d.modes[0].appearance.scale = 0))).toMatch(/scale/);
    expect(invalid((d) => (d.modes[0].appearance.rotationYDeg = 9000))).toMatch(/rotation/);
    expect(invalid((d) => (d.modes[0].appearance.assetId = 'ast_missing'))).toMatch(/uploaded model "ast_missing" does not exist/);
    expect(invalid((d) => (d.stages[5].appearance = { shape: 'lorry', assetId: 'nope' }))).toMatch(/Stage "last_mile": appearance: the uploaded model "nope" does not exist/);
    expect(invalid((d) => ((d.stages[0] as { terminal: unknown }).terminal = 'yes'))).toMatch(/terminal must be true or false/);
  });

  it('keeps aliases unambiguous across a list, whatever their case', () => {
    expect(invalid((d) => (d.stages[0].aliases = ['Booked', 'booked ']))).toMatch(/alias "booked" is listed more than once/);
    expect(invalid((d) => ((d.stages[0].aliases = ['Held']), (d.stages[4].aliases = ['HELD'])))).toMatch(/Stage "customs": alias "HELD" already means stage "origin"/);
    expect(invalid((d) => (d.placeTypes[0].aliases = ['SeaPort']))).toMatch(/alias "seaport" already means place type "factory"/);
    expect(invalid((d) => (d.modes[0].aliases = ['AIR']))).toMatch(/alias "AIR" already means mode "air"/);
    expect(invalid((d) => (d.modes[0].aliases = ['Rail']))).toMatch(/already means mode "rail"/);
    expect(invalid((d) => (d.modes[0].aliases = ['']))).toMatch(/alias is required/);
    expect(invalid((d) => ((d.modes[0] as { aliases: unknown }).aliases = 'ocean'))).toMatch(/aliases must be a list/);
  });

  it('checks per-place looks and accepts assets that exist', () => {
    expect(invalid((d) => (d.placeAppearance = { 'no-separator': { shape: 'store' } }))).toMatch(/the key must be "<modelId>\|<recordKey>"/);
    expect(invalid((d) => (d.placeAppearance = { 'mdl_1|': { shape: 'store' } }))).toMatch(/the key must be/);
    expect(invalid((d) => (d.placeAppearance = { 'mdl_1|S1': { shape: 'palace' } as never }))).toMatch(/Per-place look "mdl_1\|S1": shape must be one of/);
    const draft = clone(DEFAULT_DOMAIN);
    draft.placeAppearance = { 'mdl_1|Flagship|London': { shape: 'store', assetId: 'ast_1', scale: 2, rotationYDeg: 90, yOffset: -0.5 } };
    draft.placeTypes[3].appearance.assetId = 'ast_1';
    const valid = validateDomain(draft, (id) => id === 'ast_1');
    expect(valid.placeAppearance['mdl_1|Flagship|London']).toEqual({ shape: 'store', assetId: 'ast_1', scale: 2, rotationYDeg: 90, yOffset: -0.5 });
    expect(assetUsage(valid, 'ast_1')).toEqual(['Place type: Store', 'Place: Flagship|London']);
    expect(assetUsage(valid, 'ast_2')).toEqual([]);
  });
});

describe('stored domain configuration', () => {
  it('is the stamped default until one is saved, survives a reopen, and resets', () => {
    const file = join(tmp, 'domain.db');
    let store = createStore(file);
    const initial = store.getDomain();
    expect({ ...initial, updatedAt: '' }).toEqual({ ...DEFAULT_DOMAIN, updatedAt: '' });
    expect(initial.updatedAt > '2020').toBe(true);
    expect(store.getDomain()).toBe(initial);
    // The shared default is never handed out for mutation.
    expect(initial.stages).not.toBe(DEFAULT_DOMAIN.stages);

    const saved = store.setDomain(validateDomain(LAB_DOMAIN, noAssets));
    expect(saved.updatedAt > '2020').toBe(true);
    store = createStore(file);
    expect(store.getDomain()).toEqual(saved);
    expect(store.getDomain().terms.item).toBe('Sample');

    expect(store.resetDomain().terms.item).toBe('Shipment');
    store = createStore(file);
    expect(store.getDomain().stages.map((s) => s.id)).toEqual(DEFAULT_DOMAIN.stages.map((s) => s.id));

    store.setDomain(validateDomain(LAB_DOMAIN, noAssets));
    store.wipe();
    expect(store.getDomain().terms.item).toBe('Shipment');
  });
});

// ───────────── GLB ─────────────

function glb(json: unknown, bin?: Buffer, over: { magic?: string; version?: number; length?: number; firstType?: number } = {}): Buffer {
  const pad = (b: Buffer, fill: number) => (b.length % 4 === 0 ? b : Buffer.concat([b, Buffer.alloc(4 - (b.length % 4), fill)]));
  const jsonBytes = pad(Buffer.from(typeof json === 'string' ? json : JSON.stringify(json), 'utf8'), 0x20);
  const chunks = [Buffer.alloc(8), jsonBytes];
  chunks[0].writeUInt32LE(jsonBytes.length, 0);
  chunks[0].writeUInt32LE(over.firstType ?? 0x4e4f534a, 4);
  if (bin) {
    const binBytes = pad(bin, 0);
    const head = Buffer.alloc(8);
    head.writeUInt32LE(binBytes.length, 0);
    head.writeUInt32LE(0x004e4942, 4);
    chunks.push(head, binBytes);
  }
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write(over.magic ?? 'glTF', 0, 'latin1');
  header.writeUInt32LE(over.version ?? 2, 4);
  header.writeUInt32LE(over.length ?? 12 + body.length, 8);
  return Buffer.concat([header, body]);
}

/** One triangle: positions in the binary chunk. */
function triangle(extra: Record<string, unknown> = {}, buffers: unknown[] = [{ byteLength: 36 }]): Buffer {
  const bin = Buffer.alloc(36);
  [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((v, i) => bin.writeFloatLE(v, i * 4));
  return glb(
    {
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      buffers,
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
      ...extra,
    },
    bin,
  );
}

const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

describe('GLB validation', () => {
  const refused = (bytes: Buffer) => {
    const { status, message } = rejection(() => validateGlb(bytes));
    expect(status).toBe(400);
    return message;
  };

  it('accepts a minimal self-contained model, with or without data: URIs', () => {
    expect(() => validateGlb(triangle())).not.toThrow();
    expect(() => validateGlb(glb({ asset: { version: '2.0' } }))).not.toThrow();
    expect(() => validateGlb(triangle({ images: [{ uri: PIXEL }], textures: [{ source: 0 }] }))).not.toThrow();
    const inline = `data:application/octet-stream;base64,${Buffer.alloc(36).toString('base64')}`;
    expect(() => validateGlb(glb({ asset: { version: '2.0' }, buffers: [{ byteLength: 36, uri: inline }] }))).not.toThrow();
  });

  it('refuses anything that is not a well-formed GLB 2', () => {
    expect(refused(Buffer.alloc(0))).toMatch(/upload is empty/);
    expect(refused(glb({ asset: { version: '2.0' } }, undefined, { magic: 'glTX' }))).toMatch(/not a binary glTF file/);
    expect(refused(Buffer.from('PK\u0003\u0004 a zip archive pretending to be a model'))).toMatch(/not a binary glTF file/);
    expect(refused(Buffer.from(JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri: 'model.bin' }] })))).toMatch(/text glTF \(\.gltf\).*Only binary glTF \(\.glb\)/);
    expect(refused(glb({ asset: { version: '2.0' } }, undefined, { version: 1 }))).toMatch(/glTF 1 binary; only glTF 2\.0/);
    const good = triangle();
    expect(refused(glb({ asset: { version: '2.0' } }, undefined, { length: 4096 }))).toMatch(/declares 4096 bytes but \d+ were received/);
    expect(refused(good.subarray(0, good.length - 4))).toMatch(/declares \d+ bytes but \d+ were received/);
    expect(refused(Buffer.concat([good, Buffer.alloc(4)]))).toMatch(/declares/);
    expect(refused(glb({ asset: { version: '2.0' } }, undefined, { firstType: 0x004e4942 }))).toMatch(/first chunk of a \.glb must be its JSON chunk/);
    expect(refused(glb('{ not json'))).toMatch(/JSON chunk is not valid JSON/);
    expect(refused(glb([1, 2, 3]))).toMatch(/not a glTF document/);
    expect(refused(glb({ asset: { version: '1.0' } }))).toMatch(/not a glTF 2\.0 document/);
    expect(refused(glb({ scenes: [] }))).toMatch(/not a glTF 2\.0 document/);
    // The JSON says the data is in a binary chunk that is not there.
    expect(refused(glb({ asset: { version: '2.0' }, buffers: [{ byteLength: 36 }] }))).toMatch(/binary chunk that is missing/);
    // A chunk that claims more bytes than the file has.
    const cut = triangle();
    cut.writeUInt32LE(9999, 20 + cut.readUInt32LE(12));
    expect(refused(cut)).toMatch(/chunk runs past the end/);
  });

  it('refuses models that point outside themselves', () => {
    expect(refused(triangle({}, [{ byteLength: 36, uri: 'https://evil.example/model.bin' }]))).toMatch(/external file \(buffers\[0\]\.uri = https:\/\/evil\.example\/model\.bin\).*self-contained/);
    expect(refused(triangle({ images: [{ uri: 'http://169.254.169.254/latest/meta-data' }] }))).toMatch(/images\[0\]\.uri/);
    expect(refused(triangle({ images: [{ uri: PIXEL }, { uri: 'textures/wood.png' }] }))).toMatch(/images\[1\]\.uri = textures\/wood\.png/);
    expect(refused(triangle({ images: [{ uri: 'file:///etc/passwd' }] }))).toMatch(/external file/);
    expect(refused(triangle({ images: [{ uri: '//cdn.example/x.png' }] }))).toMatch(/external file/);
    expect(refused(triangle({ images: [{ uri: ' data:image/png;base64,AAAA' }] }))).toMatch(/external file/);
    expect(refused(triangle({ images: [{ uri: 42 }] }))).toMatch(/external file/);
    // Extensions can carry URIs too.
    expect(refused(triangle({ extensions: { VENDOR_audio: { clips: [{ uri: 'https://example.com/a.mp3' }] } } }))).toMatch(/extensions\.VENDOR_audio\.clips\[0\]\.uri/);
  });

  it('cleans names for storage and headers', () => {
    expect(cleanName('  My\u0000 store\r\n<model> ', 'x')).toBe('My store model');
    expect(cleanName('../../etc/passwd', 'x')).toBe('etc passwd');
    expect(cleanName('', 'Fallback')).toBe('Fallback');
    expect(cleanName(undefined, 'Fallback')).toBe('Fallback');
    expect(cleanName('a'.repeat(200), 'x')).toHaveLength(80);
    expect(cleanFileName('..\\..\\evil.glb')).toBe('evil.glb');
    expect(cleanFileName('shop front.GLB')).toBe('shop front.GLB');
    expect(cleanFileName('model.gltf')).toBe('model.glb');
    expect(cleanFileName(undefined)).toBe('model.glb');
    expect(attachmentHeader('café "front".glb')).toBe(`attachment; filename="caf_ _front_.glb"; filename*=UTF-8''caf%C3%A9%20%22front%22.glb`);
    expect(attachmentHeader('a\r\nSet-Cookie: x.glb')).not.toMatch(/[\r\n]/);
  });
});

// ───────────── stages, modes, progress ─────────────

describe('stage and mode resolution', () => {
  const lab = resolverFor(LAB_DOMAIN);

  it('resolves by id, then label, then alias, trimmed and case-insensitively, else the default', () => {
    expect(lab.stage('lab').id).toBe('lab');
    expect(lab.stage('  LAB ').id).toBe('lab');
    expect(lab.stage('in the lab').id).toBe('lab');
    expect(lab.stage('QC Hold').id).toBe('lab');
    expect(lab.stage('picked UP').id).toBe('collected');
    expect(lab.stage('new').id).toBe('collected');
    expect(lab.stage('In Flight').id).toBe('courier');
    expect(lab.stage('delivered').id).toBe('courier');
    expect(lab.stage(null).id).toBe('courier');
    expect(lab.stage('').id).toBe('courier');
    expect(lab.stage({ nested: true }).id).toBe('courier');
    expect(lab.matchStage('delivered')).toBeUndefined();
    expect(lab.matchStage(undefined)).toBeUndefined();
    expect(lab.mode('uav').id).toBe('drone');
    expect(lab.mode('Bike Courier').id).toBe('bike');
    expect(lab.mode('sea').id).toBe('bike');
    expect(lab.placeType('SURGERY').id).toBe('clinic');
    expect(lab.placeType('Laboratories').id).toBe('hub');
    expect(lab.placeType('lab').id).toBe('laboratory');
  });

  it('prefers an id over a label over an alias, and reads numeric codes', () => {
    const domain = clone(LAB_DOMAIN);
    domain.stages = [
      { id: '1', label: 'two', color: '#000000', progress: 0, behavior: 'at_origin', scene: 'auto' },
      { id: 'two', label: 'Second', aliases: ['3'], color: '#000000', progress: 0.5, behavior: 'moving', scene: 'auto' },
      { id: '3', label: 'Third', color: '#000000', progress: 1, behavior: 'at_destination', scene: 'auto', terminal: true },
    ];
    domain.defaults.stageId = '1';
    // Not valid as a whole (alias "3" collides) — resolution still has a defined order.
    const r = resolverFor(domain);
    expect(r.stage('two').id).toBe('two');
    expect(r.stage(1).id).toBe('1');
    expect(r.stage('3').id).toBe('3');
    expect(r.stage(3).id).toBe('3');
  });

  it('derives progress from the configured stages', () => {
    const origin = { lat: 0, lng: 0 };
    const dest = { lat: 0, lng: 10 };
    const at = (lng: number) => ({ lat: 0, lng });
    const stage = (id: string) => lab.stageById(id)!;
    // Bands follow the order by progress, not the order in the list.
    expect(lab.band(stage('collected'))).toEqual([0, 0.1]);
    expect(lab.band(stage('courier'))).toEqual([0.1, 0.7]);
    expect(lab.band(stage('lab'))).toEqual([0.7, 1]);
    expect(lab.band(stage('reported'))).toEqual([1, 1]);

    expect(estimateProgress(lab, stage('reported'), origin, dest, at(2))).toBe(1);
    // "At origin" is the stage's own progress wherever the position says it is.
    expect(estimateProgress(lab, stage('collected'), origin, dest, at(9))).toBe(0);
    // Moving: the share of the distance covered, inside the band.
    expect(estimateProgress(lab, stage('courier'), origin, dest, at(4))).toBeCloseTo(0.4, 5);
    expect(estimateProgress(lab, stage('courier'), origin, dest, at(0.2))).toBe(0.1);
    expect(estimateProgress(lab, stage('courier'), origin, dest, at(9.5))).toBe(0.7);
    expect(estimateProgress(lab, stage('lab'), origin, dest, at(5))).toBe(0.7);
    expect(estimateProgress(lab, stage('lab'), origin, dest, at(9))).toBeCloseTo(0.9, 5);
    // No position: the nominal progress of the stage.
    expect(estimateProgress(lab, stage('courier'), origin, dest)).toBe(0.1);
    expect(estimateProgress(lab, stage('lab'), origin, dest)).toBe(0.7);
    // Origin and destination in the same spot.
    expect(estimateProgress(lab, stage('courier'), origin, origin, origin)).toBe(0.1);
  });

  it('turns records into items using the configuration, and the default domain still reads the demo values', () => {
    const { store, samples, put, sample } = labWorld();
    put(samples, [
      sample('S-1', { state: 'Picked up', by: 'UAV' }),
      sample('S-2', { state: 'ANALYSIS', by: 'bike', lat: 0, lng: 8 }),
      sample('S-3', { state: 'who knows', by: 'cart', lat: 0, lng: 3 }),
      sample('S-4', { state: 'Reported' }),
    ]);
    const byId = new Map(listShipments(store).map((s) => [s.id, s]));
    expect([byId.get('S-1')!.stage, byId.get('S-1')!.mode, byId.get('S-1')!.progress]).toEqual(['collected', 'drone', 0]);
    expect([byId.get('S-2')!.stage, byId.get('S-2')!.mode]).toEqual(['lab', 'bike']);
    expect(byId.get('S-2')!.progress).toBeCloseTo(0.8, 5);
    expect([byId.get('S-3')!.stage, byId.get('S-3')!.mode]).toEqual(['courier', 'bike']);
    expect(byId.get('S-3')!.progress).toBeCloseTo(0.3, 5);
    expect(byId.get('S-4')!.progress).toBe(1);

    // The event history reports the resolved stage ids, and nothing for values that match no stage.
    put(samples, [sample('S-3', { state: 'QC hold' })]);
    expect(shipmentDetail(store, samples.id, 'S-3').events.map((e) => e.stage)).toEqual([undefined, 'lab']);

    const std = resolverFor(DEFAULT_DOMAIN);
    expect(DEFAULT_DOMAIN.stages.map((s) => std.stage(s.id).id)).toEqual(['origin', 'origin_port', 'in_transit', 'dest_port', 'customs', 'last_mile', 'delivered']);
    expect(['sea', 'AIR', 'Road', 'rail', 'canal'].map((m) => std.mode(m).id)).toEqual(['sea', 'air', 'road', 'rail', 'sea']);
  });
});

// ───────────── models ─────────────

describe('model roles', () => {
  const attempt = (fields: ModelField[], primaryKey = [fields[0].name]) => {
    const store = createStore(':memory:');
    return store.createModel({ name: 'M', primaryKey, fields });
  };

  it('computes placeModel and trackable, and accepts link roles on item models', () => {
    const place = attempt(FACILITY_FIELDS);
    expect([place.placeModel, place.trackable]).toEqual([true, false]);
    const item = attempt(SAMPLE_FIELDS);
    expect([item.placeModel, item.trackable]).toEqual([false, true]);
    const partial = attempt([{ name: 'code', type: 'string', role: 'placeId' }, { name: 'lat', type: 'number', role: 'placeLat' }]);
    expect([partial.placeModel, partial.trackable]).toEqual([false, false]);
    expect(attempt([{ name: 'id', type: 'string' }]).placeModel).toBe(false);
  });

  it('refuses a model that mixes item roles with place roles, a repeated role and an unknown role', () => {
    const mixed = rejection(() => attempt([...FACILITY_FIELDS, { name: 'shipment', type: 'string', role: 'trackingId' }]));
    expect(mixed.status).toBe(400);
    expect(mixed.message).toMatch(/either tracked items or places, not both/);
    expect(mixed.message).toMatch(/"shipment" \(trackingId\)/);
    expect(mixed.message).toMatch(/Use two models/);
    expect(rejection(() => attempt([...SAMPLE_FIELDS, { name: 'site_name', type: 'string', role: 'placeName' }])).message).toMatch(/not both/);
    // A link role is an item role: it cannot sit on a place model either.
    expect(rejection(() => attempt([...FACILITY_FIELDS, { name: 'next', type: 'string', role: 'destPlaceId' }])).message).toMatch(/not both/);
    expect(rejection(() => attempt([...FACILITY_FIELDS, { name: 'code2', type: 'string', role: 'placeId' }])).message).toMatch(/Role "placeId" is assigned to more than one field/);
    expect(rejection(() => attempt([{ name: 'x', type: 'string', role: 'planet' as never }])).message).toMatch(/unknown role "planet"/);

    // Updating is held to the same rule.
    const store = createStore(':memory:');
    const model = store.createModel({ name: 'F', primaryKey: ['code'], fields: FACILITY_FIELDS });
    expect(rejection(() => store.updateModel(model.id, { name: 'F', primaryKey: ['code'], fields: [...FACILITY_FIELDS, { name: 'eta', type: 'datetime', role: 'eta' }] })).status).toBe(400);
  });
});

// ───────────── sites ─────────────

describe('sites', () => {
  it('reads places from a place model, resolving type and look', () => {
    const world = labWorld();
    const domain = clone(world.store.getDomain());
    domain.placeAppearance[world.key('LAB-A')] = { shape: 'office', scale: 3 };
    world.store.setDomain(validateDomain(domain, noAssets));
    world.put(world.facilities, [{ code: 'BROKEN', title: 'No coordinates', lat: 95, lng: 0 }, { code: 'NAMELESS', lat: 1, lng: 1 }]);

    const sites = listSites(world.store);
    expect(sites.map((s) => s.id)).toEqual(['LAB-A', 'HUB', 'NAMELESS', 'CL-1', 'CL-2']);
    const of = (id: string) => sites.find((s) => s.id === id)!;
    expect(of('CL-1')).toMatchObject({ modelId: world.facilities.id, recordKey: 'CL-1', name: 'North clinic', typeId: 'clinic', lat: 0, lng: 0, country: 'KE', capacity: 12, appearance: { shape: 'office' } });
    expect(of('CL-2').typeId).toBe('clinic');
    // An unknown kind falls back to the default place type.
    expect(of('HUB').typeId).toBe('hub');
    expect(of('LAB-A')).toMatchObject({ typeId: 'laboratory', appearance: { shape: 'office', scale: 3 } });
    expect(of('NAMELESS').name).toBe('NAMELESS');
    expect(of('CL-1').counts).toEqual({ inbound: 0, outbound: 0, present: 0, completed: 0 });
    expect(of('CL-1').record.title).toBe('North clinic');
    expect(listSites(world.store, world.samples.id)).toEqual([]);
    expect(listSites(world.store, world.facilities.id)).toHaveLength(5);
  });

  it('links items by id when the model provides one', () => {
    const { store, samples, put, key, sample } = labWorld();
    put(samples, [
      // Ids win over coordinates: the origin coordinates are CL-1's, the id says CL-2.
      sample('BY-ID', { state: 'courier', from_facility: 'CL-2', to_facility: 'lab-a', at_facility: 'HUB', lat: 0, lng: 9.99 }),
      // A dangling id links to nothing rather than to whatever is nearby.
      sample('DANGLING', { state: 'courier', from_facility: 'CL-9', to_facility: 'LAB-Z', at_facility: 'NOPE', lat: 0, lng: 10 }),
    ]);
    const byId = new Map(listShipments(store).map((s) => [s.id, s]));
    expect(byId.get('BY-ID')).toMatchObject({ originSiteId: key('CL-2'), destSiteId: key('LAB-A'), currentSiteId: key('HUB') });
    const dangling = byId.get('DANGLING')!;
    expect([dangling.originSiteId, dangling.destSiteId, dangling.currentSiteId]).toEqual([undefined, undefined, undefined]);
    // The detail route's shipment carries the same links.
    expect(shipmentDetail(store, samples.id, 'BY-ID').shipment.currentSiteId).toBe(key('HUB'));
  });

  it('links items by proximity otherwise, preferring a fitting place type within the radius', () => {
    const { store, samples, facilities, put, key, sample } = labWorld();
    // A lab right next to the clinics, nearer to the origin than either clinic.
    put(facilities, [{ code: 'LAB-B', title: 'Satellite lab', kind: 'LAB', lat: 0, lng: 0.011 }]);
    put(samples, [
      // 0.012° east of CL-1: LAB-B is nearest, CL-2 next. Origins prefer a source-capable type; destinations a destination-capable one.
      sample('NEAR', { state: 'courier', from_lng: 0.012, to_lng: 0.012, lat: 0, lng: 0.012 }),
      // About 11 km from the hub: outside the 5 km radius.
      sample('FAR', { state: 'courier', from_lat: 0.1, from_lng: 5, to_lat: 0.1, to_lng: 5, lat: 0.1, lng: 5 }),
      // 1 km from the hub: the only place in reach, although its type fits neither role.
      sample('HUBBY', { state: 'courier', from_lat: 0.009, from_lng: 5, to_lat: 0.009, to_lng: 5 }),
      // Without a position the stage decides where an item is.
      sample('WAITING', { state: 'collected' }),
      sample('DONE', { state: 'reported' }),
    ]);
    const byId = new Map(listShipments(store).map((s) => [s.id, s]));
    expect(byId.get('NEAR')).toMatchObject({ originSiteId: key('CL-2'), destSiteId: key('LAB-B'), currentSiteId: key('LAB-B') });
    const far = byId.get('FAR')!;
    expect([far.originSiteId, far.destSiteId, far.currentSiteId]).toEqual([undefined, undefined, undefined]);
    expect(byId.get('HUBBY')).toMatchObject({ originSiteId: key('HUB'), destSiteId: key('HUB') });
    expect(byId.get('HUBBY')!.currentSiteId).toBeUndefined();
    expect(byId.get('WAITING')).toMatchObject({ originSiteId: key('CL-1'), destSiteId: key('LAB-A'), currentSiteId: key('CL-1') });
    expect(byId.get('DONE')).toMatchObject({ destSiteId: key('LAB-A'), currentSiteId: key('LAB-A') });

    // A wider radius reaches further; zero only matches the very spot.
    const wide = clone(store.getDomain());
    wide.linkRadiusKm = 50;
    store.setDomain(validateDomain(wide, noAssets));
    expect(listShipments(store).find((s) => s.id === 'FAR')).toMatchObject({ originSiteId: key('HUB'), currentSiteId: key('HUB') });
    wide.linkRadiusKm = 0;
    store.setDomain(validateDomain(wide, noAssets));
    const exact = new Map(listShipments(store).map((s) => [s.id, s]));
    expect(exact.get('NEAR')!.originSiteId).toBeUndefined();
    expect(exact.get('WAITING')!.originSiteId).toBe(key('CL-1'));
  });

  it('finds the nearest place across the date line and near the poles, among thousands', () => {
    const store = createStore(':memory:');
    const domain = clone(LAB_DOMAIN);
    domain.linkRadiusKm = 40;
    store.setDomain(validateDomain(domain, noAssets));
    const facilities = store.createModel({ name: 'Facility', primaryKey: ['code'], fields: FACILITY_FIELDS });
    const samples = store.createModel({ name: 'Sample', primaryKey: ['sample_id'], fields: SAMPLE_FIELDS });
    const places: Record<string, unknown>[] = [];
    // A grid of 2 500 places, 1° apart, plus a few special ones.
    for (let i = 0; i < 50; i++) for (let j = 0; j < 50; j++) places.push({ code: `G-${i}-${j}`, kind: 'hub', lat: -25 + i, lng: -25 + j });
    places.push({ code: 'FIJI-E', kind: 'clinic', lat: -17, lng: 179.9 }, { code: 'FIJI-W', kind: 'clinic', lat: -17, lng: -179.95 }, { code: 'POLE', kind: 'clinic', lat: 89.9, lng: 100 });
    store.writeRecords(facilities.id, places.map((data) => ({ data, lineage })), 'upsert');
    const items: Record<string, unknown>[] = [];
    for (let n = 0; n < 2000; n++) {
      const i = n % 50;
      const j = (n * 7) % 50;
      items.push({ sample_id: `N-${n}`, state: 'courier', from_lat: -25 + i + 0.1, from_lng: -25 + j - 0.1, to_lat: -25 + j, to_lng: -25 + i + 0.2 });
    }
    items.push(
      { sample_id: 'DATELINE', state: 'courier', from_lat: -17, from_lng: -179.99, to_lat: -17, to_lng: 179.92 },
      { sample_id: 'ARCTIC', state: 'courier', from_lat: 89.95, from_lng: -80, to_lat: 0.5, to_lng: 0.5 },
    );
    store.writeRecords(samples.id, items.map((data) => ({ data, lineage })), 'upsert');

    const started = Date.now();
    const shipments = listShipments(store);
    expect(Date.now() - started).toBeLessThan(2000);
    const key = (code: string) => `${facilities.id}|${code}`;
    const byId = new Map(shipments.map((s) => [s.id, s]));
    for (let n = 0; n < 2000; n += 97) {
      const i = n % 50;
      const j = (n * 7) % 50;
      expect(byId.get(`N-${n}`)).toMatchObject({ originSiteId: key(`G-${i}-${j}`), destSiteId: key(`G-${j}-${i}`) });
    }
    expect(byId.get('DATELINE')).toMatchObject({ originSiteId: key('FIJI-W'), destSiteId: key('FIJI-E') });
    // 17 km from the pole site although 180° of longitude apart; the destination is outside every radius.
    expect(byId.get('ARCTIC')!.originSiteId).toBe(key('POLE'));
    expect(byId.get('ARCTIC')!.destSiteId).toBeUndefined();
    const sites = listSites(store);
    expect(sites).toHaveLength(2503);
    expect(sites.reduce((n, s) => n + s.counts.inbound, 0)).toBe(2001);
  });

  it('sorts items into inbound, outbound, present and completed per place', () => {
    const { store, samples, put, key, sample } = labWorld();
    const ids = { from_facility: 'CL-1', to_facility: 'LAB-A' };
    put(samples, [
      sample('WAITING-1', { ...ids, state: 'collected' }),
      sample('WAITING-2', { ...ids, state: 'new' }),
      sample('ON-THE-WAY', { ...ids, state: 'courier', lat: 0, lng: 3 }),
      sample('AT-HUB', { ...ids, state: 'courier', at_facility: 'HUB' }),
      sample('IN-LAB', { ...ids, state: 'analysis', at_facility: 'LAB-A' }),
      sample('DONE-1', { ...ids, state: 'reported', at_facility: 'LAB-A' }),
      sample('DONE-2', { ...ids, state: 'reported' }),
      sample('OTHER', { from_facility: 'CL-2', to_facility: 'LAB-A', state: 'courier' }),
      sample('ROUND-TRIP', { from_facility: 'CL-2', to_facility: 'CL-2', state: 'courier' }),
    ]);
    const counts = Object.fromEntries(listSites(store).map((s) => [s.id, s.counts]));
    expect(counts['CL-1']).toEqual({ inbound: 0, outbound: 3, present: 2, completed: 0 });
    expect(counts['CL-2']).toEqual({ inbound: 1, outbound: 2, present: 0, completed: 0 });
    expect(counts.HUB).toEqual({ inbound: 0, outbound: 0, present: 1, completed: 0 });
    expect(counts['LAB-A']).toEqual({ inbound: 5, outbound: 0, present: 1, completed: 2 });

    const names = (list: Shipment[]) => list.map((s) => s.id).sort();
    const lab = siteDetail(store, key('LAB-A').split('|')[0], 'LAB-A');
    expect(names(lab.inbound)).toEqual(['AT-HUB', 'ON-THE-WAY', 'OTHER', 'WAITING-1', 'WAITING-2']);
    expect(names(lab.present)).toEqual(['IN-LAB']);
    expect(names(lab.completed)).toEqual(['DONE-1', 'DONE-2']);
    expect(lab.outbound).toEqual([]);
    expect(lab.site.counts).toEqual(counts['LAB-A']);
    expect(lab.lineage).toEqual([lineage]);
    expect(lab.history).toHaveLength(1);
    expect(lab.history[0].changes.title).toEqual({ to: 'Central lab' });
    const clinic = siteDetail(store, lab.site.modelId, 'CL-1');
    expect(names(clinic.present)).toEqual(['WAITING-1', 'WAITING-2']);
    expect(names(clinic.outbound)).toEqual(['AT-HUB', 'IN-LAB', 'ON-THE-WAY']);

    // An item is in one bucket per place — unless it starts and ends at the same place, which it has both left and is heading for.
    const resolver = resolverFor(store.getDomain());
    for (const s of listShipments(store)) {
      const relations = siteRelations(s, resolver);
      if (s.id === 'ROUND-TRIP') expect(relations.map((r) => r.bucket).sort()).toEqual(['inbound', 'outbound']);
      else expect(new Set(relations.map((r) => r.site)).size).toBe(relations.length);
    }

    expect(rejection(() => siteDetail(store, lab.site.modelId, 'NOPE')).status).toBe(404);
    expect(rejection(() => siteDetail(store, samples.id, 'DONE-1')).message).toMatch(/not a place model/);
    expect(rejection(() => siteDetail(store, 'mdl_missing', 'x')).status).toBe(404);
  });

  it('caps the completed list at the 50 most recent', () => {
    const { store, samples, put, facilities, sample } = labWorld();
    for (let i = 0; i < 60; i++) put(samples, [sample(`D-${String(i).padStart(2, '0')}`, { to_facility: 'LAB-A', state: 'reported' })]);
    const detail = siteDetail(store, facilities.id, 'LAB-A');
    expect(detail.site.counts.completed).toBe(60);
    expect(detail.completed).toHaveLength(50);
    expect(detail.completed.every((s) => s.id >= 'D-10')).toBe(true);
  });
});

// ───────────── live events ─────────────

describe('live events', () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it('announces changed places, and places whose counts changed, coalesced', async () => {
    const { store, samples, facilities, put, key, sample } = labWorld();
    const bus = createBus();
    const events: ServerEvent[] = [];
    bus.subscribe((e) => events.push(e));
    const live = createLiveUpdates({ store, bus }, { coalesceMs: 60 });
    live.start();
    try {
      const sitesEvents = () => events.filter((e): e is Extract<ServerEvent, { type: 'sites' }> => e.type === 'sites');
      const shipmentEvents = () => events.filter((e): e is Extract<ServerEvent, { type: 'shipments' }> => e.type === 'shipments');

      // Item records change: the items at once, the places whose counts moved a little later, in one event.
      for (const id of ['A', 'B', 'C']) {
        const { changedKeys } = put(samples, [sample(id, { from_facility: 'CL-1', to_facility: 'LAB-A', state: 'collected' })]);
        bus.publish({ type: 'records', modelId: samples.id, keys: changedKeys });
      }
      expect(shipmentEvents().map((e) => e.shipments.map((s) => [s.id, s.currentSiteId]))).toEqual([[['A', key('CL-1')]], [['B', key('CL-1')]], [['C', key('CL-1')]]]);
      expect(sitesEvents()).toHaveLength(0);
      await wait(150);
      expect(sitesEvents()).toHaveLength(1);
      expect(Object.fromEntries(sitesEvents()[0].sites.map((s) => [s.id, s.counts]))).toEqual({
        'CL-1': { inbound: 0, outbound: 0, present: 3, completed: 0 },
        'LAB-A': { inbound: 3, outbound: 0, present: 0, completed: 0 },
      });

      // Nothing moved: nothing is announced.
      events.length = 0;
      bus.publish({ type: 'records', modelId: samples.id, keys: [] });
      await wait(150);
      expect(sitesEvents()).toHaveLength(0);

      // A place record changes: that place, at once, with its counts.
      events.length = 0;
      const changed = put(facilities, [{ code: 'CL-1', title: 'North clinic (moved)', lat: 0, lng: 0.001 }]);
      bus.publish({ type: 'records', modelId: facilities.id, keys: changed.changedKeys });
      expect(sitesEvents()).toHaveLength(1);
      expect(sitesEvents()[0].sites).toMatchObject([{ id: 'CL-1', name: 'North clinic (moved)', counts: { present: 3 } }]);
      await wait(150);
      expect(sitesEvents()).toHaveLength(1);

      // A new place that items refer to: the items are re-announced with their new link, the places with their counts.
      events.length = 0;
      put(samples, [sample('D', { from_facility: 'CL-NEW', to_facility: 'LAB-A', state: 'collected' })]);
      bus.publish({ type: 'records', modelId: samples.id, keys: ['D'] });
      await wait(150);
      events.length = 0;
      const added = put(facilities, [{ code: 'CL-NEW', title: 'New clinic', kind: 'clinic', lat: 3, lng: 3 }]);
      bus.publish({ type: 'records', modelId: facilities.id, keys: added.changedKeys });
      expect(sitesEvents()[0].sites).toMatchObject([{ id: 'CL-NEW', counts: { present: 1 } }]);
      await wait(150);
      expect(shipmentEvents().flatMap((e) => e.shipments.map((s) => [s.id, s.originSiteId]))).toEqual([['D', key('CL-NEW')]]);

      // A domain change is not followed by site events: clients refetch.
      events.length = 0;
      const domain = clone(store.getDomain());
      domain.linkRadiusKm = 900;
      bus.publish({ type: 'domain', domain: store.setDomain(validateDomain(domain, noAssets)) });
      await wait(150);
      expect(sitesEvents()).toHaveLength(0);
    } finally {
      live.stop();
    }
  });
});

// ───────────── HTTP: domain, assets, manual records ─────────────

async function api(store: Store = createStore(':memory:')) {
  const bus = createBus();
  const events: ServerEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const engine = createEngine({ store, connectors, bus });
  const quality = createQuality({ store, connectors, bus, bootDelayMs: 60_000 });
  const app = Fastify({ bodyLimit: 20 * 1024 * 1024, routerOptions: { maxParamLength: MAX_PARAM_LENGTH } });
  app.setErrorHandler((err: unknown, _req, reply) => {
    const e = err as { statusCode?: number; message?: string };
    reply.status(err instanceof HttpError ? err.status : (e.statusCode ?? 500)).send({ error: e.message });
  });
  const deps: RouteDeps = { store, engine, connectors, bus, quality, seedDemo };
  await app.register(
    async (scope) => {
      await scope.register(systemRoutes, deps);
      await scope.register(modelRoutes, deps);
      await scope.register(trackingRoutes, deps);
      await scope.register(domainRoutes, deps);
      await scope.register(assetRoutes, deps);
      await scope.register(traceRoutes, { ...deps, prefix: '/trace/v1' });
    },
    { prefix: '/api' },
  );
  const call = async <T = unknown>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) => {
    const res = await app.inject({ method, url: `/api${url}`, ...(body === undefined ? {} : { payload: body as object }) });
    return { status: res.statusCode, body: res.json() as T & { error?: string } };
  };
  const upload = async (bytes: Buffer, query = 'name=Shop&fileName=shop.glb', type = 'application/octet-stream') => {
    const res = await app.inject({ method: 'POST', url: `/api/assets?${query}`, headers: { 'content-type': type }, payload: bytes });
    return { status: res.statusCode, body: res.json() as Asset & { error?: string } };
  };
  return { app, store, bus, events, engine, call, upload };
}

describe('domain and asset routes', () => {
  it('serves, validates, saves and resets the configuration, announcing changes', async () => {
    const { call, events, app } = await api();
    const initial = await call<DomainConfig>('GET', '/domain');
    expect(initial.status).toBe(200);
    expect(initial.body.terms).toEqual(DEFAULT_DOMAIN.terms);

    const bad = await call('PUT', '/domain', { ...LAB_DOMAIN, defaults: { ...LAB_DOMAIN.defaults, stageId: 'nope' } });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/default stage "nope"/);
    expect((await call('PUT', '/domain', [])).status).toBe(400);
    expect(events.filter((e) => e.type === 'domain')).toHaveLength(0);

    const saved = await call<DomainConfig>('PUT', '/domain', LAB_DOMAIN);
    expect(saved.status).toBe(200);
    expect(saved.body.terms.item).toBe('Sample');
    expect(saved.body.updatedAt).not.toBe(LAB_DOMAIN.updatedAt);
    expect((await call<DomainConfig>('GET', '/domain')).body).toEqual(saved.body);
    expect(events.filter((e) => e.type === 'domain')).toMatchObject([{ domain: { terms: { item: 'Sample' } } }]);

    const reset = await call<DomainConfig>('POST', '/domain/reset');
    expect(reset.body.terms.item).toBe('Shipment');
    expect(events.filter((e) => e.type === 'domain')).toHaveLength(2);
    await app.close();
  });

  it('stores uploads on disk next to the database and serves them back unchanged', async () => {
    const file = join(tmp, 'assets-test.db');
    const dir = assetsDirFor(file)!;
    expect(dir).toBe(join(tmp, 'assets-test.assets'));
    expect(assetsDirFor(join(tmp, 'data', 'conflux.db'))).toBe(join(tmp, 'data', 'assets'));
    expect(assetsDirFor(':memory:')).toBeUndefined();

    const { app, store, call, upload } = await api(createStore(file));
    const bytes = triangle({ images: [{ uri: PIXEL }] });

    // Refused uploads leave nothing behind.
    expect((await upload(Buffer.from('not a model'))).body.error).toMatch(/not a binary glTF file/);
    expect((await upload(triangle({}, [{ byteLength: 36, uri: 'https://example.com/a.bin' }]))).status).toBe(400);
    expect((await upload(Buffer.from(JSON.stringify({ data: 1 })), 'name=x', 'application/json')).status).toBe(415);
    expect((await upload(bytes, 'name=x', 'model/gltf-binary')).status).toBe(415);
    expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
    expect((await call<Asset[]>('GET', '/assets')).body).toEqual([]);

    const created = await upload(bytes, `name=${encodeURIComponent('  Flagship <store> ')}&fileName=${encodeURIComponent('../../My Shop.glb')}`);
    expect(created.status).toBe(200);
    const asset = created.body;
    expect(asset).toMatchObject({ name: 'Flagship store', fileName: 'My Shop.glb', sizeBytes: bytes.length, url: `/api/assets/${asset.id}/file`, usedBy: [] });
    expect(asset.id).toMatch(/^ast_[a-f0-9]{16}$/);
    expect(readdirSync(dir)).toEqual([`${asset.id}.glb`]);
    // A name is optional; the file name stands in.
    const second = (await upload(triangle(), 'fileName=crane.glb')).body;
    expect(second.name).toBe('crane');

    const download = await app.inject({ method: 'GET', url: asset.url });
    expect(download.statusCode).toBe(200);
    expect(download.rawPayload.equals(bytes)).toBe(true);
    expect(download.headers['content-type']).toBe('model/gltf-binary');
    expect(download.headers['x-content-type-options']).toBe('nosniff');
    expect(download.headers['content-disposition']).toBe(`attachment; filename="My Shop.glb"; filename*=UTF-8''My%20Shop.glb`);
    expect(download.headers['cache-control']).toMatch(/max-age=31536000, immutable/);
    // Ids are looked up, never turned into paths.
    expect((await app.inject({ method: 'GET', url: '/api/assets/..%2F..%2Fassets-test.db/file' })).statusCode).toBe(404);
    expect((await call('GET', '/assets/ast_0000000000000000/file')).status).toBe(404);

    const renamed = await call<Asset>('PUT', `/assets/${asset.id}`, { name: ' Corner shop ' });
    expect(renamed.body.name).toBe('Corner shop');
    expect((await call('PUT', `/assets/${asset.id}`, { name: '   ' })).status).toBe(400);
    expect((await call('PUT', '/assets/ast_missing', { name: 'x' })).status).toBe(404);

    // Referenced by the configuration: listed as used, and not deletable.
    const domain = clone(DEFAULT_DOMAIN);
    domain.placeTypes[3].appearance = { shape: 'store', assetId: asset.id };
    domain.modes[0].appearance.assetId = asset.id;
    domain.stages[5].appearance = { shape: 'lorry', assetId: asset.id };
    domain.placeAppearance = { 'mdl_1|LHR': { shape: 'port', assetId: asset.id } };
    expect((await call('PUT', '/domain', domain)).status).toBe(200);
    const listed = (await call<Asset[]>('GET', '/assets')).body;
    expect(listed.map((a) => a.id).sort()).toEqual([asset.id, second.id].sort());
    expect(listed.find((a) => a.id === asset.id)!.usedBy).toEqual(['Stage: Last mile', 'Mode: Sea', 'Place type: Store', 'Place: LHR']);
    expect(listed.find((a) => a.id === second.id)!.usedBy).toEqual([]);
    const refused = await call('DELETE', `/assets/${asset.id}`);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/"Corner shop" is still used by Stage: Last mile; Mode: Sea; Place type: Store; Place: LHR/);
    // A configuration cannot point at a model that does not exist.
    domain.modes[1].appearance.assetId = 'ast_ffffffffffffffff';
    expect((await call('PUT', '/domain', domain)).body.error).toMatch(/Mode "air": appearance: the uploaded model "ast_ffffffffffffffff" does not exist/);

    // Resetting the configuration keeps the files and frees them for deletion.
    await call('POST', '/domain/reset');
    expect(readdirSync(dir).sort()).toEqual([`${asset.id}.glb`, `${second.id}.glb`].sort());
    expect((await call('DELETE', `/assets/${asset.id}`)).body).toEqual({ ok: true });
    expect(readdirSync(dir)).toEqual([`${second.id}.glb`]);
    expect((await call('DELETE', `/assets/${asset.id}`)).status).toBe(404);
    expect((await app.inject({ method: 'GET', url: asset.url })).statusCode).toBe(404);

    // A wipe removes the remaining files too.
    store.wipe();
    expect(existsSync(dir)).toBe(false);
    expect(store.listAssets()).toEqual([]);
    await app.close();
  });

  it('refuses an upload over 25 MB', async () => {
    const { app, upload, store } = await api();
    const res = await upload(Buffer.alloc(25 * 1024 * 1024 + 1));
    expect(res.status).toBe(413);
    expect(store.listAssets()).toEqual([]);
    await app.close();
  });
});

describe('manual records', () => {
  it('upserts by primary key with a manual lineage, coercing like a pipeline write', async () => {
    const { store, facilities, samples } = labWorld();
    const { app, call, events } = await api(store);
    const url = `/models/${facilities.id}/records`;

    const created = await call<{ key: string }>('POST', url, { data: { code: 'CL-7', title: 'Hill clinic', kind: 'GP', lat: '1.5', lng: 2, beds: '8' } });
    expect(created).toEqual({ status: 200, body: { key: 'CL-7' } });
    expect(store.getRecord(facilities.id, 'CL-7')!.data).toEqual({ code: 'CL-7', title: 'Hill clinic', kind: 'GP', lat: 1.5, lng: 2, country: null, beds: 8 });
    expect(events.filter((e) => e.type === 'records').at(-1)).toEqual({ type: 'records', modelId: facilities.id, keys: ['CL-7'] });

    // A partial update keeps the other fields; null clears one.
    await call('POST', url, { data: { code: 'CL-7', title: 'Hill clinic (new wing)', beds: null } });
    expect(store.getRecord(facilities.id, 'CL-7')!.data).toMatchObject({ title: 'Hill clinic (new wing)', lat: 1.5, beds: null });
    // Sending the same again changes nothing and announces nothing.
    const before = events.length;
    expect((await call('POST', url, { data: { code: 'CL-7', title: 'Hill clinic (new wing)' } })).status).toBe(200);
    expect(events.length).toBe(before);

    const history = store.recordHistory(facilities.id, 'CL-7');
    expect(history).toHaveLength(2);
    expect(history[0].lineage).toMatchObject({ pipelineId: 'manual', pipelineName: 'Manual entry', sources: [], steps: [] });
    expect(history[0].lineage.runId).toMatch(/^manual-/);
    expect(history[1].lineage.runId).not.toBe(history[0].lineage.runId);

    // It is a place at once, and traceable.
    const sites = (await call<Site[]>('GET', `/tracking/sites?modelId=${facilities.id}`)).body;
    expect(sites.find((s) => s.id === 'CL-7')).toMatchObject({ name: 'Hill clinic (new wing)', typeId: 'clinic', lat: 1.5, lng: 2 });
    const detail = (await call<SiteDetail>('GET', `/tracking/sites/${facilities.id}/CL-7`)).body;
    expect(detail.lineage).toMatchObject([{ pipelineId: 'manual', pipelineName: 'Manual entry' }]);
    expect(detail.history).toHaveLength(2);
    const trace = await call<RecordTrace>('GET', `/trace/v1/records/${facilities.id}/CL-7`);
    expect(trace.status).toBe(200);
    expect(trace.body.lineage).toMatchObject([{ pipelineId: 'manual', pipelineName: 'Manual entry', sources: [], steps: [] }]);
    expect(trace.body.history).toHaveLength(2);
    expect(trace.body.record.title).toBe('Hill clinic (new wing)');

    // Items can be entered by hand as well, and are tracked.
    expect((await call('POST', `/models/${samples.id}/records`, { data: { sample_id: 'M-1', state: 'Picked up', from_lat: 0, from_lng: 0, to_lat: 0, to_lng: 10, from_facility: 'CL-1' } })).status).toBe(200);
    const shipments = (await call<Shipment[]>('GET', '/tracking/shipments')).body;
    expect(shipments.find((s) => s.id === 'M-1')).toMatchObject({ stage: 'collected', originSiteId: `${facilities.id}|CL-1`, currentSiteId: `${facilities.id}|CL-1` });
    expect((await call<{ shipments: number; inTransit: number; delivered: number }>('GET', '/overview')).body).toMatchObject({ shipments: 1, inTransit: 0, delivered: 0 });
    await app.close();
  });

  it('answers 400 for a missing key, an empty required field, an unknown field and an unconvertible value', async () => {
    const { store, facilities } = labWorld();
    const { app, call } = await api(store);
    const url = `/models/${facilities.id}/records`;
    const post = async (body: unknown) => {
      const res = await call('POST', url, body);
      return `${res.status} ${res.body.error ?? ''}`;
    };
    expect(await post({ data: { title: 'No code', lat: 1, lng: 1 } })).toMatch(/^400 Primary-key field "code" is required/);
    expect(await post({ data: { code: '  ', lat: 1, lng: 1 } })).toMatch(/^400 /);
    expect(await post({ data: { code: null, lat: 1, lng: 1 } })).toMatch(/^400 Primary-key field "code"/);
    expect(await post({ data: { code: 'X', lat: 1 } })).toMatch(/^400 Required field "lng" is empty/);
    expect(await post({ data: { code: 'X', lat: 1, lng: null } })).toMatch(/^400 Required field "lng" is empty/);
    // An existing record may be updated without repeating its required fields — but not have them cleared.
    expect(await post({ data: { code: 'CL-1', title: 'Renamed' } })).toMatch(/^200/);
    expect(await post({ data: { code: 'CL-1', lat: null } })).toMatch(/^400 Required field "lat" is empty/);
    expect(await post({ data: { code: 'X', lat: 1, lng: 1, colour: 'red' } })).toMatch(/^400 "colour" is not a field of model "Facility"/);
    expect(await post({ data: { code: 'X', lat: 'north', lng: 1 } })).toMatch(/^400 Field "lat": cannot convert "north" to number/);
    expect(await post({ data: [] })).toMatch(/^400 "data" is required/);
    expect(await post({})).toMatch(/^400 "data" is required/);
    expect((await call('POST', '/models/mdl_missing/records', { data: {} })).status).toBe(404);
    expect(store.getRecord(facilities.id, 'X')).toBeUndefined();
    await app.close();
  });

  it('deletes one record with its history', async () => {
    const { store, facilities } = labWorld();
    const { app, call, events } = await api(store);
    expect(store.deleteRecord(facilities.id, 'NOPE')).toBe(false);
    const gone = await call('DELETE', `/models/${facilities.id}/records/${encodeURIComponent('CL-2')}`);
    expect(gone).toEqual({ status: 200, body: { ok: true } });
    expect(store.getRecord(facilities.id, 'CL-2')).toBeUndefined();
    expect(store.recordHistory(facilities.id, 'CL-2')).toEqual([]);
    expect(store.countRecords(facilities.id)).toBe(3);
    expect(store.recordHistory(facilities.id, 'CL-1')).toHaveLength(1);
    // Announced without keys, so that open trackers reload and drop it (regression: it lingered until the next poll).
    expect(events.at(-1)).toEqual({ type: 'records', modelId: facilities.id, keys: [] });
    expect((await call('DELETE', `/models/${facilities.id}/records/CL-2`)).status).toBe(404);
    expect((await call('DELETE', '/models/mdl_missing/records/CL-1')).status).toBe(404);
    expect((await call<Site[]>('GET', '/tracking/sites')).body.map((s) => s.id).sort()).toEqual(['CL-1', 'HUB', 'LAB-A']);
    // Entering it again starts a fresh history.
    await call('POST', `/models/${facilities.id}/records`, { data: { code: 'CL-2', lat: 0, lng: 0.02 } });
    expect(store.recordHistory(facilities.id, 'CL-2')).toHaveLength(1);
    await app.close();
  });
});

// ───────────── preview warnings ─────────────

describe('destination warnings', () => {
  it('check stage, mode and place-type values against the current configuration, aliases included', async () => {
    const { store, samples, facilities } = labWorld();
    const bus = createBus();
    const engine = createEngine({ store, connectors, bus });
    const file = store.createConnection({ name: 'Rows', kind: 'file', config: {} });
    const preview = async (modelId: string, rows: Record<string, unknown>[], mappings: { field: string; expression: string }[]) => {
      const result = await engine.preview({
        pipeline: {
          name: 'p',
          nodes: [
            { id: 's', kind: 'source', label: 's', position: { x: 0, y: 0 }, config: { connectionId: file.id, options: { location: 'inline', format: 'json', content: JSON.stringify(rows) } } },
            { id: 'd', kind: 'destination', label: 'd', position: { x: 0, y: 0 }, config: { modelId, writeMode: 'upsert', mappings } },
          ],
          edges: [{ id: 'e', source: 's', target: 'd' }],
          schedule: { mode: 'manual' },
          enabled: true,
        },
      });
      expect(result.nodes.s.error).toBeUndefined();
      return result.nodes.d.warnings ?? [];
    };
    const base = { from_lat: 0, from_lng: 0, to_lat: 0, to_lng: 1 };
    const itemMappings = ['sample_id', 'state', 'by', 'from_lat', 'from_lng', 'to_lat', 'to_lng'].map((f) => ({ field: f, expression: f }));
    const warnings = await preview(
      samples.id,
      [
        { ...base, sample_id: '1', state: 'collected', by: 'drone' },
        { ...base, sample_id: '2', state: 'QC HOLD', by: 'uav' },
        { ...base, sample_id: '3', state: 'in_transit', by: 'sea' },
        { ...base, sample_id: '4', state: null, by: null },
      ],
      itemMappings,
    );
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatch(/^Row 3: Field "state" \(stage\) has value "in_transit", which is no configured stage; it will count as "courier"\. Expected one of reported, collected, courier, lab/);
    expect(warnings[1]).toMatch(/^Row 3: Field "by" \(mode\) has value "sea".*count as "bike".*drone, bike/);

    const placeWarnings = await preview(
      facilities.id,
      [
        { code: 'A', kind: 'Surgery', lat: 1, lng: 1 },
        { code: 'B', kind: 'castle', lat: 1, lng: 1 },
      ],
      ['code', 'kind', 'lat', 'lng'].map((f) => ({ field: f, expression: f })),
    );
    expect(placeWarnings).toHaveLength(1);
    expect(placeWarnings[0]).toMatch(/^Row 2: Field "kind" \(place type\) has value "castle".*count as "hub"/);

    // The same rows under the default configuration: the lab vocabulary is unknown there.
    store.resetDomain();
    expect(await preview(samples.id, [{ ...base, sample_id: '1', state: 'collected', by: 'drone' }, { ...base, sample_id: '2', state: 'Customs', by: 'AIR' }], itemMappings)).toHaveLength(2);
  });
});

// ───────────── demo content ─────────────

describe('demo places', () => {
  it('lists every site the simulated shipments refer to, in its own naming convention', () => {
    const config = { seed: 42, generations: 2 };
    const now = Date.UTC(2026, 0, 1, 12);
    const sites = snapshot(config, 'sites', now);
    const codes = new Set(sites.map((s) => s.site_code));
    expect(codes.size).toBe(sites.length);
    expect(snapshot(config, 'sites', now + 86_400_000)).toEqual(sites);
    const kinds = (kind: string) => sites.filter((s) => s.site_kind === kind).length;
    expect(new Set(sites.map((s) => s.site_kind))).toEqual(new Set(['FCTY', 'SEAPORT', 'AIRPORT', 'DC', 'RETAIL']));
    expect(kinds('FCTY')).toBe(26);
    expect(kinds('RETAIL') + kinds('DC')).toBe(20);
    expect(kinds('RETAIL')).toBe(7);
    for (const s of sites) {
      const geo = s.geo as { lat: number; lon: number };
      expect(Math.abs(geo.lat) <= 90 && Math.abs(geo.lon) <= 180, String(s.site_code)).toBe(true);
      expect(typeof s.site_name === 'string' && typeof s.street_address === 'string' && String(s.iso_country).length === 2).toBe(true);
      expect(s.site_kind === 'SEAPORT' ? typeof s.capacity_teu === 'number' && s.capacity_pallets === null : typeof s.capacity_pallets === 'number' && s.capacity_teu === null).toBe(true);
    }
    const orders = snapshot(config, 'purchase_orders', now);
    const bookings = snapshot(config, 'bookings', now);
    expect(orders.length).toBe(50);
    for (const o of orders) expect(codes.has(o.factory_site_code) && codes.has(o.delivery_site_code), String(o.po_number)).toBe(true);
    for (const b of bookings) expect(codes.has(b.pol) && codes.has(b.pod) && codes.has(b.originSiteCode) && codes.has(b.deliverySiteCode), String(b.bookingRef)).toBe(true);
  });

  it('seeds a place directory whose pipeline fills the Place model, and shipments link to it by id', async () => {
    const store = createStore(':memory:');
    seedDemo(store);
    const bus = createBus();
    const engine = createEngine({ store, connectors, bus });
    expect(store.listConnections()).toHaveLength(6);
    expect(store.listModels().map((m) => [m.name, m.trackable, m.placeModel])).toEqual([['Shipment', true, false], ['Lane summary', false, false], ['Place', false, true]]);
    const pipeline = store.listPipelines().find((p) => p.name === DEMO_PLACE_PIPELINE)!;
    expect(pipeline.schedule).toEqual({ mode: 'interval', intervalSec: 60 });
    expect(engine.validate(pipeline).filter((i) => i.severity === 'error')).toEqual([]);

    await primeDemoPlaces(store, engine);
    const first = store.getPipeline(pipeline.id)!.lastRun!;
    expect(first).toMatchObject({ status: 'success', rowsWritten: 83 });
    expect(Object.values(first.nodeStats).reduce((n, s) => n + s.errors, 0)).toBe(0);
    // Only when it has never run.
    await primeDemoPlaces(store, engine);
    expect(store.listRuns(pipeline.id)).toHaveLength(1);

    const sites = listSites(store);
    expect(sites).toHaveLength(83);
    const types = (id: string) => sites.filter((s) => s.typeId === id).length;
    expect([types('factory'), types('port'), types('warehouse'), types('store')]).toEqual([26, 37, 13, 7]);
    expect(sites.find((s) => s.id === 'CNSHA')).toMatchObject({ name: 'Port of Shanghai', country: 'CN', status: expect.any(String), capacity: expect.any(Number) });

    const tracking = store.listPipelines().find((p) => p.name === DEMO_TRACKING_PIPELINE)!;
    const run = await engine.run(tracking.id, 'manual');
    expect(run).toMatchObject({ status: 'success' });
    expect(Object.values(run.nodeStats).reduce((n, s) => n + s.errors, 0)).toBe(0);
    const shipments = listShipments(store);
    expect(shipments.length).toBeGreaterThan(30);
    const siteKeys = new Set(sites.map((s) => `${s.modelId}|${s.recordKey}`));
    for (const s of shipments) {
      expect(siteKeys.has(s.originSiteId!) && siteKeys.has(s.destSiteId!), s.id).toBe(true);
      expect(s.originSiteId!.split('|')[1]).toBe(s.record.origin_place_id);
      expect(s.destSiteId!.split('|')[1]).toBe(s.record.dest_place_id);
      if (['origin_port', 'dest_port', 'customs'].includes(s.stage)) expect(s.currentSiteId!.split('|')[1], s.id).toBe(s.stage === 'origin_port' ? s.record.origin_port : s.record.dest_port);
    }
    const total = (bucket: keyof Site['counts']) => listSites(store).reduce((n, s) => n + s.counts[bucket], 0);
    expect(total('inbound')).toBeGreaterThan(0);
    expect(total('outbound')).toBeGreaterThan(0);
    expect(total('present')).toBeGreaterThan(0);
    expect(trackingContext(store).domain.config.terms.item).toBe('Shipment');
  });

  /** A database as an older version seeded it: no place directory, no link fields, no flag. */
  function legacyDemo(name: string) {
    const file = join(tmp, name);
    let store = createStore(file);
    seedDemo(store);
    const pipelines = store.listPipelines();
    const places = pipelines.find((p) => p.name === DEMO_PLACE_PIPELINE)!;
    store.deletePipeline(places.id);
    store.deleteModel(store.listModels().find((m) => m.placeModel)!.id);
    store.deleteConnection(store.listConnections().find((c) => c.name.startsWith('Site directory'))!.id);
    const tracking = pipelines.find((p) => p.name === DEMO_TRACKING_PIPELINE)!;
    const linkNames = ['origin_place_id', 'dest_place_id', 'current_place_id'];
    store.updatePipeline(tracking.id, {
      ...tracking,
      nodes: tracking.nodes.map((n) =>
        n.kind === 'map'
          ? { ...n, config: { ...n.config, fields: n.config.fields.filter((f) => !linkNames.includes(f.name)) } }
          : n.kind === 'destination'
            ? { ...n, config: { ...n.config, mappings: n.config.mappings.filter((m) => !linkNames.includes(m.field)) } }
            : n,
      ),
    });
    const shipment = store.listModels().find((m) => m.name === 'Shipment')!;
    store.updateModel(shipment.id, { ...shipment, fields: shipment.fields.filter((f) => !linkNames.includes(f.name)) });
    const db = new DatabaseSync(file);
    db.exec("DELETE FROM meta WHERE key = 'demo_places_seeded'");
    db.close();
    store = createStore(file);
    return { store, file };
  }

  const shape = (store: Store) => ({
    connections: store.listConnections().map((c) => c.name),
    models: store.listModels().map((m) => `${m.name}:${m.fields.length}`),
    pipelines: store.listPipelines().map((p) => `${p.name}:${p.nodes.length}:${JSON.stringify(p.nodes).length}`),
    checks: store.listChecks().length,
  });

  it('upgrades an older demo database once, and only once', async () => {
    const { store, file } = legacyDemo('legacy.db');
    expect(shape(store).models).toEqual(['Shipment:42', 'Lane summary:7']);
    expect(store.listConnections()).toHaveLength(5);
    const user = store.createModel({ name: 'My own', primaryKey: ['id'], fields: [{ name: 'id', type: 'string' }] });

    const result = seedDemoPlacesIfMissing(store)!;
    expect(result.skipped).toBeUndefined();
    expect(result.added).toHaveLength(4);
    const after = shape(store);
    expect(after.connections).toHaveLength(6);
    expect(after.models).toEqual(['Shipment:45', 'Lane summary:7', 'My own:1', 'Place:9']);
    expect(after.pipelines.map((p) => p.split(':')[0])).toEqual([DEMO_TRACKING_PIPELINE, 'Lane summary', DEMO_PLACE_PIPELINE]);
    expect(store.getModel(user.id)!.fields).toHaveLength(1);
    // The directory describes the same simulated world as the shipment feeds.
    const sim = store.listConnections().filter((c) => c.kind === 'simulator').map((c) => JSON.stringify(c.config));
    expect(new Set(sim).size).toBe(1);

    // Again in the same process, and after a restart: nothing more.
    expect(seedDemoPlacesIfMissing(store)).toBeNull();
    const reopened = createStore(file);
    expect(seedDemoPlacesIfMissing(reopened)).toBeNull();
    expect(shape(reopened)).toEqual(after);

    // The upgraded pipelines run cleanly and link shipments by id.
    const engine = createEngine({ store: reopened, connectors, bus: createBus() });
    await primeDemoPlaces(reopened, engine);
    for (const p of reopened.listPipelines()) {
      expect(engine.validate(p).filter((i) => i.severity === 'error'), p.name).toEqual([]);
      const run = await engine.run(p.id, 'manual');
      expect([p.name, run.status, run.error, Object.values(run.nodeStats).reduce((n, s) => n + s.errors, 0)]).toEqual([p.name, 'success', undefined, 0]);
    }
    const shipments = listShipments(reopened);
    expect(shipments.length).toBeGreaterThan(30);
    expect(shipments.every((s) => s.originSiteId?.endsWith(`|${String(s.record.origin_place_id)}`) && s.destSiteId?.endsWith(`|${String(s.record.dest_place_id)}`))).toBe(true);
    // The same expressions as a fresh seed, with current_place_id placed after the stage it depends on.
    const fresh = createStore(':memory:');
    seedDemo(fresh);
    const mapOf = (s: Store) => {
      const node = s.listPipelines().find((p) => p.name === DEMO_TRACKING_PIPELINE)!.nodes.find((n) => n.id === 'normalise')!;
      return node.kind === 'map' ? node.config.fields : [];
    };
    const upgraded = mapOf(reopened);
    expect(new Map(upgraded.map((f) => [f.name, f.expression]))).toEqual(new Map(mapOf(fresh).map((f) => [f.name, f.expression])));
    expect(upgraded.findIndex((f) => f.name === 'current_place_id')).toBeGreaterThan(upgraded.findIndex((f) => f.name === 'stage'));
  });

  it('leaves a customised tracking pipeline alone, and never duplicates', () => {
    const { store } = legacyDemo('legacy-custom.db');
    const tracking = store.listPipelines().find((p) => p.name === DEMO_TRACKING_PIPELINE)!;
    store.updatePipeline(tracking.id, { ...tracking, nodes: tracking.nodes.map((n) => (n.id === 'normalise' ? { ...n, id: 'my-normalise' } : n)), edges: tracking.edges.map((e) => ({ ...e, source: e.source === 'normalise' ? 'my-normalise' : e.source, target: e.target === 'normalise' ? 'my-normalise' : e.target })) });
    const before = shape(store);
    const result = seedDemoPlacesIfMissing(store)!;
    expect(result.added).toHaveLength(3);
    expect(result.skipped).toMatch(/was left as it is: its "normalise" step was changed or removed\. Shipments are linked to places by proximity instead/);
    const after = shape(store);
    expect(after.models).toEqual(['Shipment:42', 'Lane summary:7', 'Place:9']);
    expect(after.pipelines[0]).toBe(before.pipelines[0]);
    expect(seedDemoPlacesIfMissing(store)).toBeNull();

    // A database that already has a place model of the user's own is not given a second one.
    const own = legacyDemo('legacy-own.db').store;
    own.createModel({ name: 'Depots', primaryKey: ['code'], fields: FACILITY_FIELDS });
    const shapeBefore = shape(own);
    expect(seedDemoPlacesIfMissing(own)).toBeNull();
    expect(shape(own)).toEqual(shapeBefore);

    // Content that is not the demo at all is never touched.
    const blank = createStore(':memory:');
    blank.createModel({ name: 'Anything', primaryKey: ['id'], fields: [{ name: 'id', type: 'string' }] });
    expect(seedDemoPlacesIfMissing(blank)).toBeNull();
    expect(blank.listConnections()).toEqual([]);
  });
});

// ───────────── regressions from the third review ─────────────

describe('review regressions', () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  /** `file` with one more chunk appended and the declared length corrected. */
  function withChunk(file: Buffer, type: number, content: Buffer): Buffer {
    const head = Buffer.alloc(8);
    head.writeUInt32LE(content.length, 0);
    head.writeUInt32LE(type, 4);
    const out = Buffer.concat([file, head, content]);
    out.writeUInt32LE(out.length, 8);
    return out;
  }

  it('refuses a GLB a loader could read differently: a second JSON chunk, a second binary chunk, anything after it', () => {
    const JSON_CHUNK = 0x4e4f534a;
    const BIN_CHUNK = 0x004e4942;
    // three.js takes the last JSON chunk as the document, so this one would have been fetched from the browser.
    const hidden = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri: 'https://example.invalid/beacon.bin', byteLength: 4 }] }).padEnd(120, ' '));
    const plain = glb({ asset: { version: '2.0' } });
    expect(() => validateGlb(plain)).not.toThrow();
    expect(rejection(() => validateGlb(withChunk(plain, JSON_CHUNK, hidden))).message).toMatch(/more than one JSON chunk/);
    expect(rejection(() => validateGlb(withChunk(triangle(), JSON_CHUNK, hidden))).message).toMatch(/more than one JSON chunk/);
    expect(rejection(() => validateGlb(withChunk(triangle(), BIN_CHUNK, Buffer.alloc(8)))).message).toMatch(/more than one binary chunk/);
    expect(rejection(() => validateGlb(withChunk(triangle(), 0x12345678, Buffer.alloc(8)))).message).toMatch(/extra data after its binary chunk/);
    expect(rejection(() => validateGlb(withChunk(plain, 0x12345678, Buffer.alloc(8)))).message).toMatch(/neither JSON nor binary/);
  });

  it('a demo reset announces the configuration it went back to', async () => {
    const { app, call, events } = await api();
    expect((await call('PUT', '/domain', LAB_DOMAIN)).status).toBe(200);
    events.length = 0;
    expect((await call('POST', '/demo/reset')).status).toBe(200);
    const announced = events.filter((e): e is Extract<ServerEvent, { type: 'domain' }> => e.type === 'domain');
    expect(announced).toHaveLength(1);
    expect(announced[0].domain.terms).toEqual(DEFAULT_DOMAIN.terms);
    expect(announced[0].domain.stages.map((s) => s.id)).toEqual(DEFAULT_DOMAIN.stages.map((s) => s.id));
    // It comes last: by then the demo content is back.
    expect(events.at(-1)!.type).toBe('domain');
    await app.close();
  });

  it('opens and deletes records whose key is longer than 100 characters, and bounds the key of a hand-entered one', async () => {
    const { store, facilities } = labWorld();
    const { app, call } = await api(store);
    const long = `site/${'é'.repeat(115)}`;
    expect(long.length).toBe(120);
    expect(await call('POST', `/models/${facilities.id}/records`, { data: { code: long, lat: 1, lng: 1 } })).toEqual({ status: 200, body: { key: long } });
    const detail = await call<SiteDetail>('GET', `/tracking/sites/${facilities.id}/${encodeURIComponent(long)}`);
    expect(detail.status).toBe(200);
    expect(detail.body.site.id).toBe(long);
    expect((await call('GET', `/trace/v1/records/${facilities.id}/${encodeURIComponent(long)}`)).status).toBe(200);
    expect(await call('DELETE', `/models/${facilities.id}/records/${encodeURIComponent(long)}`)).toEqual({ status: 200, body: { ok: true } });

    const tooLong = await call('POST', `/models/${facilities.id}/records`, { data: { code: 'k'.repeat(401), lat: 1, lng: 1 } });
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error).toMatch(/401 characters long.*at most 400/);
    // A record a pipeline wrote under a longer key can still be edited by hand.
    const huge = 'p'.repeat(450);
    store.writeRecords(facilities.id, [{ data: { code: huge, lat: 2, lng: 2 }, lineage }], 'upsert');
    expect((await call('POST', `/models/${facilities.id}/records`, { data: { code: huge, title: 'Edited' } })).status).toBe(200);
    expect(store.getRecord(facilities.id, huge)!.data.title).toBe('Edited');
    await app.close();
  });

  it('drops the look of a place with the place, so it no longer blocks deleting the uploaded model', async () => {
    const { store, facilities, samples, key } = labWorld();
    const { app, call, upload, events } = await api(store);
    const asset = (await upload(triangle())).body;
    const look = { shape: 'box', assetId: asset.id };
    const withLooks = (keys: string[]) => ({ ...store.getDomain(), placeAppearance: Object.fromEntries(keys.map((k) => [k, look])) });
    expect((await call('PUT', '/domain', withLooks([key('CL-1'), key('CL-2'), `${samples.id}|X`]))).status).toBe(200);
    expect((await call('DELETE', `/assets/${asset.id}`)).status).toBe(409);

    // One record: only its look goes, and the change is announced.
    events.length = 0;
    expect((await call('DELETE', `/models/${facilities.id}/records/CL-1`)).status).toBe(200);
    expect(Object.keys((await call<DomainConfig>('GET', '/domain')).body.placeAppearance).sort()).toEqual([key('CL-2'), `${samples.id}|X`].sort());
    expect(events.map((e) => e.type)).toEqual(['records', 'domain']);
    // Created again, the place starts with its type's look.
    await call('POST', `/models/${facilities.id}/records`, { data: { code: 'CL-1', kind: 'clinic', lat: 0, lng: 0 } });
    expect((await call<Site[]>('GET', '/tracking/sites')).body.find((s) => s.id === 'CL-1')!.appearance).toEqual({ shape: 'office' });
    // Deleting a record that had no look announces no configuration change.
    events.length = 0;
    await call('DELETE', `/models/${facilities.id}/records/HUB`);
    expect(events.map((e) => e.type)).toEqual(['records']);

    // Clearing a model: every look under it.
    events.length = 0;
    expect((await call('DELETE', `/models/${facilities.id}/records`)).status).toBe(200);
    expect(Object.keys(store.getDomain().placeAppearance)).toEqual([`${samples.id}|X`]);
    expect(events.map((e) => e.type)).toEqual(['records', 'domain']);
    // Deleting a model likewise; the configuration survives a reload of the store's cache.
    events.length = 0;
    expect((await call('DELETE', `/models/${samples.id}`)).status).toBe(200);
    expect(store.getDomain().placeAppearance).toEqual({});
    expect(events.map((e) => e.type)).toEqual(['domain']);
    expect((await call<Asset[]>('GET', '/assets')).body[0].usedBy).toEqual([]);
    expect((await call('DELETE', `/assets/${asset.id}`)).status).toBe(200);
    await app.close();
  });

  it('a deleted item or place leaves open trackers: the live updates forget it and nothing re-announces it', async () => {
    const { store, samples, facilities, put, sample, key } = labWorld();
    put(samples, [sample('A', { from_facility: 'CL-1', to_facility: 'LAB-A', state: 'collected' })]);
    const { app, call, bus, events } = await api(store);
    const live = createLiveUpdates({ store, bus }, { coalesceMs: 40 });
    live.start();
    try {
      expect((await call('DELETE', `/models/${samples.id}/records/A`)).status).toBe(200);
      expect(events.filter((e) => e.type === 'records')).toEqual([{ type: 'records', modelId: samples.id, keys: [] }]);
      await wait(120);
      // The place it stood at is announced with its new count; the item itself is in no event.
      const sites = events.filter((e): e is Extract<ServerEvent, { type: 'sites' }> => e.type === 'sites').flatMap((e) => e.sites);
      expect(sites.find((s) => s.id === 'CL-1')!.counts.present).toBe(0);
      expect(events.some((e) => e.type === 'shipments')).toBe(false);
      expect((await call<Shipment[]>('GET', '/tracking/shipments')).body).toEqual([]);
      expect((await call('DELETE', `/models/${facilities.id}/records/LAB-A`)).status).toBe(200);
      expect(events.filter((e) => e.type === 'records').at(-1)).toEqual({ type: 'records', modelId: facilities.id, keys: [] });
      expect((await call<Site[]>('GET', '/tracking/sites')).body.map((s) => `${s.modelId}|${s.recordKey}`)).not.toContain(key('LAB-A'));
    } finally {
      live.stop();
      await app.close();
    }
  });

  it('builds the place/item world once per state and reads only the changed records of an item event', async () => {
    const { store, samples, facilities, put, sample, key } = labWorld();
    put(samples, [sample('A', { state: 'collected' }), sample('B', { state: 'courier', lat: 0, lng: 5 })]);
    const bus = createBus();
    const events: ServerEvent[] = [];
    bus.subscribe((e) => events.push(e));
    const all = vi.spyOn(store, 'allRecords');

    // The same object until something changes, for the routes and the live updates alike.
    const world = siteWorld(store);
    const reads = all.mock.calls.length;
    expect(siteWorld(store)).toBe(world);
    expect(listSites(store)).toHaveLength(4);
    expect(listShipments(store)).toHaveLength(2);
    expect(all.mock.calls.filter(([id]) => id === facilities.id)).toHaveLength(1);
    expect(all.mock.calls.length).toBe(reads + 1); // listShipments reads the items, never the places again
    // Counting into one world does not leak into the next.
    expect(world.byKey.get(key('CL-1'))!.counts).toEqual({ inbound: 0, outbound: 1, present: 1, completed: 0 });

    const live = createLiveUpdates({ store, bus }, { coalesceMs: 40 });
    live.start();
    try {
      all.mockClear();
      const { changedKeys } = put(samples, [sample('C', { state: 'collected' })]);
      bus.publish({ type: 'records', modelId: samples.id, keys: changedKeys });
      // Announced at once, from that one record and the kept place index: no table was read.
      expect(events.filter((e): e is Extract<ServerEvent, { type: 'shipments' }> => e.type === 'shipments').map((e) => e.shipments.map((s) => [s.id, s.currentSiteId]))).toEqual([[['C', key('CL-1')]]]);
      expect(all).not.toHaveBeenCalled();
      await wait(120);
      // The sweep built the new world once (the items only), and a request after it builds nothing.
      expect(all.mock.calls.map(([id]) => id)).toEqual([samples.id]);
      const next = siteWorld(store);
      expect(next).not.toBe(world);
      expect(next.byKey.get(key('CL-1'))!.counts).toEqual({ inbound: 0, outbound: 1, present: 2, completed: 0 });
      expect(world.byKey.get(key('CL-1'))!.counts.present).toBe(1);
      expect(all.mock.calls).toHaveLength(1);

      // A changed place or configuration is seen.
      put(facilities, [{ code: 'CL-9', kind: 'clinic', lat: 40, lng: 40 }]);
      expect(siteWorld(store).sites).toHaveLength(5);
      const domain = clone(store.getDomain());
      domain.linkRadiusKm = 900;
      store.setDomain(validateDomain(domain, noAssets));
      expect(siteWorld(store).domain.linkRadiusKm).toBe(900);
      store.deleteRecord(facilities.id, 'CL-9');
      expect(siteWorld(store).sites).toHaveLength(4);
    } finally {
      live.stop();
      all.mockRestore();
    }
  });

  it('finds the nearest place with the largest radius among clustered places, exactly and without scanning them all', () => {
    const store = createStore(':memory:');
    const domain = clone(LAB_DOMAIN);
    domain.linkRadiusKm = 1000;
    store.setDomain(validateDomain(domain, noAssets));
    const facilities = store.createModel({ name: 'Facility', primaryKey: ['code'], fields: FACILITY_FIELDS });
    const samples = store.createModel({ name: 'Sample', primaryKey: ['sample_id'], fields: SAMPLE_FIELDS });
    // Deterministic pseudo-random numbers in [0, 1).
    let seed = 12345;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const kinds = ['clinic', 'laboratory', 'hub'];
    const places: { code: string; kind: string; lat: number; lng: number }[] = [];
    // 3 000 places in one 7° × 10° region; two share a position.
    for (let i = 0; i < 3000; i++) places.push({ code: `P-${i}`, kind: kinds[i % 3], lat: 45 + random() * 7, lng: 5 + random() * 10 });
    places.push({ code: 'TWIN', kind: 'hub', lat: places[2].lat, lng: places[2].lng });
    store.writeRecords(facilities.id, places.map((data) => ({ data, lineage })), 'upsert');
    const items: Record<string, number | string>[] = [];
    for (let n = 0; n < 4000; n++) {
      // Most inside the cluster, some around it, some out of reach of every place.
      const spread = n % 10 === 0 ? 60 : n % 3 === 0 ? 20 : 7;
      items.push({ sample_id: `S-${n}`, state: 'courier', from_lat: Math.min(89, 45 + (random() - 0.2) * spread), from_lng: 5 + (random() - 0.2) * spread * 1.4, to_lat: 45 + random() * 7, to_lng: 5 + random() * 10, lat: 48, lng: 10 });
    }
    items.push({ sample_id: 'ON-TWIN', state: 'courier', from_lat: places[2].lat, from_lng: places[2].lng, to_lat: 0, to_lng: -150 });
    store.writeRecords(samples.id, items.map((data) => ({ data, lineage })), 'upsert');

    const started = Date.now();
    const world = siteWorld(store);
    // 12 000 lookups; scanning the cluster for each took seconds.
    expect(Date.now() - started).toBeLessThan(1500);

    // The same answers as looking at every place.
    const role: Record<string, string> = { clinic: 'origin', laboratory: 'destination' };
    const brute = (p: { lat: number; lng: number }, want: 'origin' | 'destination' | 'any'): string | undefined => {
      let best: string | undefined;
      let bestKm = Infinity;
      let fit: string | undefined;
      let fitKm = Infinity;
      for (const place of places) {
        const km = distanceKm(p, place);
        if (km > 1000) continue;
        if (km < bestKm) [best, bestKm] = [place.code, km];
        if (km < fitKm && role[place.kind] === want) [fit, fitKm] = [place.code, km];
      }
      const code = fit ?? best;
      return code === undefined ? undefined : `${facilities.id}|${code}`;
    };
    expect(world.shipments).toHaveLength(items.length);
    let unlinked = 0;
    for (const s of world.shipments) {
      if (s.id === 'ON-TWIN') continue;
      expect([s.id, s.originSiteId, s.destSiteId, s.currentSiteId]).toEqual([s.id, brute(s.origin, 'origin'), brute(s.destination, 'destination'), brute(s.position!, 'any')]);
      if (!s.originSiteId) unlinked++;
    }
    expect(unlinked).toBeGreaterThan(0);
    // Of two places at one spot, the one that fits the role, else the one listed first — whatever the index's shape.
    const twin = world.shipments.find((s) => s.id === 'ON-TWIN')!;
    expect(twin.destSiteId).toBeUndefined();
    expect(twin.originSiteId).toBe(brute(twin.origin, 'origin'));
  });

  it('refuses a hand-entered coordinate outside the globe and tidies ids, instead of storing a record the tracker ignores', async () => {
    const { store, facilities, samples } = labWorld();
    const { app, call } = await api(store);
    const post = async (model: DataModel, data: Record<string, unknown>) => {
      const res = await call<{ key?: string }>('POST', `/models/${model.id}/records`, { data });
      return `${res.status} ${res.body.error ?? res.body.key}`;
    };
    expect(await post(facilities, { code: 'PAD', lat: 95, lng: 1 })).toMatch(/^400 Field "lat": a latitude must be a number between -90 and 90 \(got 95\)/);
    expect(await post(facilities, { code: 'PAD', lat: 1, lng: '-180.5' })).toMatch(/^400 Field "lng": a longitude must be a number between -180 and 180/);
    expect(await post(samples, { sample_id: 'S', from_lat: 0, from_lng: 0, to_lat: -91, to_lng: 0 })).toMatch(/^400 Field "to_lat": a latitude/);
    expect(await post(samples, { sample_id: 'S', from_lat: 0, from_lng: 0, to_lat: 0, to_lng: 0, lng: 200 })).toMatch(/^400 Field "lng": a longitude/);
    expect(store.getRecord(facilities.id, 'PAD')).toBeUndefined();
    expect(await post(facilities, { code: 'EDGE', lat: -90, lng: 180 })).toBe('200 EDGE');

    // The key and the id items link to are one and the same.
    expect(await post(facilities, { code: '  PAD ', lat: 1, lng: 1 })).toBe('200 PAD');
    expect(store.getRecord(facilities.id, 'PAD')!.data.code).toBe('PAD');
    expect((await call<SiteDetail>('GET', `/tracking/sites/${facilities.id}/PAD`)).body.site.id).toBe('PAD');
    expect(await post(samples, { sample_id: ' S-1 ', from_lat: 0, from_lng: 0, to_lat: 0, to_lng: 10, to_facility: ' PAD ' })).toBe('200 S-1');
    expect(store.getRecord(samples.id, 'S-1')!.data).toMatchObject({ sample_id: 'S-1', to_facility: 'PAD' });
    // A record a pipeline stored with spaces in its key is edited in place, not duplicated.
    store.writeRecords(facilities.id, [{ data: { code: ' RAW ', lat: 3, lng: 3 }, lineage }], 'upsert');
    expect(await post(facilities, { code: ' RAW ', title: 'Edited' })).toBe('200  RAW ');
    expect(store.getRecord(facilities.id, ' RAW ')!.data.title).toBe('Edited');
    expect(store.getRecord(facilities.id, 'RAW')).toBeUndefined();
    await app.close();
  });

  it('refuses a label that already means another stage, mode or place type', () => {
    const invalid = (mutate: (d: DomainConfig) => void) => {
      const draft = clone(DEFAULT_DOMAIN);
      mutate(draft);
      return rejection(() => validateDomain(draft, noAssets)).message;
    };
    // Two "Customs": a value written by label could only ever reach the first.
    expect(invalid((d) => d.stages.push({ id: 'customs_import', label: 'customs', color: '#7c3aed', progress: 0.92, behavior: 'at_place', scene: 'inspection' }))).toBe(
      'Stage "customs_import": label "customs" already means stage "customs"',
    );
    // A label that is another entry's id: ids win, so it would name the other entry.
    expect(invalid((d) => void (d.modes[1].label = 'SEA'))).toBe('Mode "air": label "SEA" already means mode "sea"');
    expect(invalid((d) => void (d.placeTypes[0].label = 'Store'))).toBe('Place type "factory": label "Store" already means place type "store"');
    // An alias equal to an earlier or later label is still refused, and an entry may repeat its own id as its label.
    expect(invalid((d) => void (d.stages[0].aliases = ['Customs']))).toMatch(/alias "Customs" already means stage "customs"/);
    const own = clone(DEFAULT_DOMAIN);
    own.modes[0].label = 'sea';
    expect(() => validateDomain(own, noAssets)).not.toThrow();
  });
});
