/**
 * Self-check for the trade simulator. Run from the repo root with:
 *   npx tsx server/src/connectors/simulator.check.ts
 */
import assert from 'node:assert/strict';
import { COUNTRIES, PORTS, haversineKm } from '@conflux/shared';
import type { Row } from '@conflux/shared';
import { FEEDS, TICK_MS, roster, simulator, snapshot } from './simulator.ts';
import type { Feed } from './simulator.ts';

const config = { seed: 42, generations: 2 };
const DAY = 24 * 3600 * 1000;

async function read(feed: Feed, cursor?: unknown, preview = false, limit = 5000) {
  return simulator.read({ config, options: { feed }, limit, cursor, preview });
}

const isIso = (v: unknown): boolean => typeof v === 'string' && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString() === v;
const validLatLng = (lat: unknown, lng: unknown): boolean =>
  typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

function checkOrders(rows: Row[]): void {
  assert.equal(rows.length, roster(config.seed).length, 'one order per simulated shipment');
  assert.equal(new Set(rows.map((r) => r.po_number)).size, rows.length, 'PO numbers are unique');
  for (const r of rows) {
    assert.match(String(r.po_number), /^PO-\d+-\w+$/);
    assert.ok(COUNTRIES[String(r.supplier_country)], `known supplier country ${r.supplier_country}`);
    assert.ok(COUNTRIES[String(r.delivery_country)], `known delivery country ${r.delivery_country}`);
    assert.ok(validLatLng(r.factory_lat, r.factory_lon) && validLatLng(r.delivery_lat, r.delivery_lon), 'order coordinates');
    assert.ok(typeof r.qty === 'number' && r.qty > 0 && typeof r.gross_weight_kg === 'number' && r.gross_weight_kg > 0);
    assert.ok(isIso(r.created_at) && isIso(r.requested_delivery_at));
  }
}

function checkBookings(rows: Row[], orders: Row[]): void {
  const pos = new Set(orders.map((o) => o.po_number));
  assert.equal(new Set(rows.map((r) => r.bookingRef)).size, rows.length, 'booking refs are unique');
  for (const r of rows) {
    assert.ok(pos.has(r.poNumber), `booking ${r.bookingRef} references an existing order`);
    assert.ok(['OCEAN', 'AIR', 'TRUCK', 'RAIL'].includes(String(r.transportMode)));
    assert.ok(PORTS[String(r.pol)] && PORTS[String(r.pod)], `ports ${r.pol} → ${r.pod} exist in the shared gazetteer`);
    const carrier = r.carrier as { scac?: unknown; name?: unknown };
    assert.ok(typeof carrier.scac === 'string' && typeof carrier.name === 'string');
    if (r.transportMode === 'OCEAN') assert.match(String((r.vessel as { imo: string }).imo), /^IMO\d{7}$/);
    else assert.equal(r.vessel, null);
    if (r.transportMode === 'AIR') assert.ok(typeof r.flightNo === 'string');
    assert.ok(isIso(r.etd) && isIso(r.eta) && Date.parse(String(r.eta)) > Date.parse(String(r.etd)));
  }
}

function checkPositions(rows: Row[], bookingRefs: Set<unknown>, strictRefs: boolean): void {
  assert.equal(new Set(rows.map((r) => r.msg_id)).size, rows.length, 'msg_id is unique');
  for (const r of rows) {
    assert.ok(validLatLng(r.lat, r.lon), `valid position ${r.lat},${r.lon}`);
    assert.ok(typeof r.ts === 'number' && r.ts % TICK_MS === 0);
    assert.ok(typeof r.heading === 'number' && r.heading >= 0 && r.heading < 360);
    assert.ok(typeof r.sog_knots === 'number' && r.sog_knots >= 0);
    assert.ok(['UNDER_WAY', 'MOORED', 'AIRBORNE', 'LANDED', 'MOVING', 'STOPPED'].includes(String(r.nav_status)));
    if (strictRefs) assert.ok(bookingRefs.has(r.booking_ref), `position for known booking ${r.booking_ref}`);
  }
}

function checkCustoms(rows: Row[], bookings: Row[]): void {
  const byRef = new Map(bookings.map((b) => [b.bookingRef, b]));
  for (const r of rows) {
    const b = byRef.get(r.BOOKING_REF);
    assert.ok(b, `customs event for known booking ${r.BOOKING_REF}`);
    assert.equal(r.PORT_CODE, b.pod, 'declared at the port of discharge');
    assert.ok(['LODGED', 'HELD', 'INSPECTION', 'CLEARED'].includes(String(r.STATUS)));
    assert.ok(Date.parse(String(r.UPDATED_AT)) >= Date.parse(String(b.eta)), 'customs rows only appear once the shipment reached the destination port');
    assert.ok(typeof r.DUTY_AMOUNT === 'number' && typeof r.CURRENCY === 'string');
  }
}

function checkTrucks(rows: Row[], bookingRefs: Set<unknown>, strictRefs: boolean): void {
  for (const r of rows) {
    const gps = r.gps as { lat: unknown; lng: unknown };
    assert.ok(validLatLng(gps.lat, gps.lng), 'valid truck position');
    assert.ok(['PICKUP', 'DELIVERY'].includes(String(r.leg)));
    assert.ok(['EN_ROUTE', 'ARRIVED', 'UNLOADED'].includes(String(r.status)));
    assert.ok(r.leg === 'DELIVERY' || r.status !== 'UNLOADED', 'only delivery legs unload');
    assert.ok(isIso(r.recordedAt));
    if (strictRefs) assert.ok(bookingRefs.has(r.jobRef), `truck job for known booking ${r.jobRef}`);
  }
}

/** Whole-roster properties, checked across a simulated day without waiting. */
function checkWorld(): void {
  const slots = roster(config.seed);
  assert.ok(slots.length >= 44 && slots.length <= 52, 'about 48 shipments');
  const origins = new Set(slots.map((s) => s.origin.country));
  assert.ok(origins.size >= 14, `at least 14 origin countries (got ${origins.size})`);
  const domestic = slots.filter((s) => !s.international);
  assert.equal(domestic.length, 6, 'six domestic shipments');
  assert.ok(domestic.every((s) => s.mode === 'TRUCK'), 'domestic shipments go by road');
  const sea = slots.filter((s) => s.mode === 'OCEAN').length / slots.length;
  const air = slots.filter((s) => s.mode === 'AIR').length / slots.length;
  assert.ok(sea >= 0.65 && sea <= 0.8, `~75% sea (got ${Math.round(sea * 100)}%)`);
  assert.ok(air >= 0.1 && air <= 0.2, `~15% air (got ${Math.round(air * 100)}%)`);
  for (const s of slots) assert.ok(s.cycleMs >= 6 * 60_000 && s.cycleMs <= 10 * 60_000, 'journeys take 6–10 minutes');

  const base = Math.floor(Date.now() / DAY) * DAY;
  const statuses = new Set<unknown>();
  let minMoving = Infinity;
  const jumps = new Map<string, { lat: number; lon: number; t: number }>();
  for (let t = base; t < base + 3600_000; t += TICK_MS) {
    const positions = snapshot(config, 'vessel_positions', t);
    const trucks = snapshot(config, 'truck_telemetry', t);
    const bookings = new Set(snapshot(config, 'bookings', t).map((b) => b.bookingRef));
    minMoving = Math.min(minMoving, positions.length);
    assert.ok(trucks.length > 0, 'some lorry is always active');
    for (const p of positions) {
      assert.ok(validLatLng(p.lat, p.lon));
      assert.ok(bookings.has(p.booking_ref), 'positions always belong to a current booking');
      // A vehicle must move smoothly: no teleporting between consecutive ticks.
      const key = String(p.msg_id).replace(/-\d+$/, '') + '|' + p.booking_ref;
      const prev = jumps.get(key);
      const lat = p.lat as number;
      const lon = p.lon as number;
      // Identifiers are reused by a later journey, so only consecutive ticks are compared.
      if (prev && prev.t === t - TICK_MS) {
        assert.ok(haversineKm({ lat: prev.lat, lng: prev.lon }, { lat, lng: lon }) < 400, `smooth track for ${key}`);
      }
      jumps.set(key, { lat, lon, t });
    }
    for (const c of snapshot(config, 'customs_events', t)) statuses.add(c.STATUS);
    for (const tr of trucks) assert.ok(bookings.has(tr.jobRef), 'truck jobs always belong to a current booking');
  }
  assert.ok(minMoving >= 5, `all stages stay populated (min ${minMoving} vehicles reporting)`);
  for (const s of ['LODGED', 'HELD', 'INSPECTION', 'CLEARED']) assert.ok(statuses.has(s), `customs status ${s} occurs`);
}

async function main(): Promise<void> {
  const test = await simulator.test(config);
  assert.equal(test.ok, true);
  assert.deepEqual(simulator.spec.sourceFields[0].options?.map((o) => o.value), [...FEEDS]);

  checkWorld();

  // First read of every feed.
  const orders1 = (await read('purchase_orders')).rows;
  const bookings1 = (await read('bookings')).rows;
  const customs1 = (await read('customs_events')).rows;
  const pos1 = await read('vessel_positions');
  const trucks1 = await read('truck_telemetry');
  const refs1 = new Set(bookings1.map((b) => b.bookingRef));
  checkOrders(orders1);
  checkBookings(bookings1, orders1);
  checkCustoms(customs1, bookings1);
  // Replayed ticks can belong to a journey that finished seconds ago, so refs are checked on the snapshot above instead.
  checkPositions(pos1.rows, refs1, false);
  checkTrucks(trucks1.rows, refs1, false);
  assert.ok(pos1.rows.length > 0 && trucks1.rows.length > 0, 'streams are never empty');
  assert.ok(isIso(pos1.cursor) && isIso(trucks1.cursor), 'streams return a time cursor');

  // Re-reading at once with the cursor still yields the newest report of every active vehicle.
  const again = await read('vessel_positions', pos1.cursor);
  assert.ok(again.rows.length > 0, 'a caught-up stream read still carries the latest reports');
  const latestTs = Math.max(...again.rows.map((r) => r.ts as number));
  assert.ok(again.rows.every((r) => r.ts === latestTs) || Date.parse(String(again.cursor)) > Date.parse(String(pos1.cursor)));

  // Previews are side-effect free and return no cursor; tight limits keep the newest tick.
  const preview = await read('vessel_positions', undefined, true);
  assert.equal(preview.cursor, undefined);
  const tight = await read('truck_telemetry', undefined, false, 1);
  assert.ok(tight.rows.length > 0 && new Set(tight.rows.map((r) => r.seq)).size === 1, 'a tight limit keeps exactly the newest tick');

  await new Promise((r) => setTimeout(r, 4500));

  // Second read: cursors advance, only new ticks arrive, batch feeds stay consistent.
  const orders2 = (await read('purchase_orders')).rows;
  const bookings2 = (await read('bookings')).rows;
  const customs2 = (await read('customs_events')).rows;
  const pos2 = await read('vessel_positions', pos1.cursor);
  const trucks2 = await read('truck_telemetry', trucks1.cursor);
  checkOrders(orders2);
  checkBookings(bookings2, orders2);
  checkCustoms(customs2, bookings2);
  checkPositions(pos2.rows, new Set(), false);
  checkTrucks(trucks2.rows, new Set(), false);
  assert.ok(Date.parse(String(pos2.cursor)) > Date.parse(String(pos1.cursor)), 'position cursor advances');
  assert.ok(Date.parse(String(trucks2.cursor)) > Date.parse(String(trucks1.cursor)), 'truck cursor advances');
  assert.ok(pos2.rows.every((r) => (r.ts as number) > Date.parse(String(pos1.cursor))), 'only reports after the cursor are returned');
  assert.ok(trucks2.rows.every((r) => Date.parse(String(r.recordedAt)) > Date.parse(String(trucks1.cursor))));
  const seen = new Set(pos1.rows.map((r) => r.msg_id));
  assert.ok(pos2.rows.every((r) => !seen.has(r.msg_id)), 'no position report is delivered twice');

  // The same vehicle actually moved between the two reads.
  const last1 = new Map(pos1.rows.map((r) => [`${r.vehicle_id}|${r.booking_ref}`, r]));
  const moved = pos2.rows.filter((r) => {
    const before = last1.get(`${r.vehicle_id}|${r.booking_ref}`);
    return before && r.nav_status !== 'MOORED' && (before.lat !== r.lat || before.lon !== r.lon);
  });
  assert.ok(moved.length > 0, 'vehicles move between reads');

  // Determinism: an independent evaluation of the same instant gives identical data.
  const t = Date.now();
  for (const feed of FEEDS) assert.deepEqual(snapshot(config, feed, t), snapshot({ ...config }, feed, t), `${feed} is deterministic`);
  assert.notDeepEqual(snapshot({ seed: 7 }, 'purchase_orders', t), snapshot(config, 'purchase_orders', t), 'the seed changes the world');

  const stages = {
    orders: orders2.length,
    bookings: bookings2.length,
    positions: pos2.rows.length,
    customs: customs2.length,
    trucks: trucks2.rows.length,
  };
  console.log('simulator.check: all assertions passed', stages);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
