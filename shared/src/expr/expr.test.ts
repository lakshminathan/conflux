import { describe, expect, it } from 'vitest';
import { COUNTRIES, PORTS, bearingDeg, greatCircle, haversineKm } from '../geo.ts';
import { ExprError, FUNCTIONS, compile, evaluate, validate } from './index.ts';

const row = {
  id: 4217,
  sku: 'AB-12-34',
  qty: '12',
  price: 9.5,
  weight_kg: 1250,
  status: 'DEP',
  origin: 'CN',
  origin_port: 'CNSHA',
  dest_port: 'NLRTM',
  notes: null,
  active: true,
  tags: ['fragile', 'cold-chain'],
  departed_at: '2026-01-15T08:00:00Z',
  arrived_at: '2026-02-05T20:00:00Z',
  payload: { container: { id: 'MSCU1234567' }, legs: [{ port: 'CNSHA' }, { port: 'NLRTM' }] },
  'odd name': 7,
  'orders.total': 300,
  raw: '{"a":{"b":[1,2,3]}}',
};
const ev = (src: string, r: Record<string, unknown> = row) => evaluate(src, r);

describe('literals and fields', () => {
  it('reads literals', () => {
    expect(ev('42')).toBe(42);
    expect(ev('1.5e2')).toBe(150);
    expect(ev('.5')).toBe(0.5);
    expect(ev("'it\\'s'")).toBe("it's");
    expect(ev('"a\\n\\u0041"')).toBe('a\nA');
    expect(ev('true')).toBe(true);
    expect(ev('FALSE')).toBe(false);
    expect(ev('null')).toBe(null);
    expect(ev('[1, "a", [true],]')).toEqual([1, 'a', [true]]);
    expect(ev('[]')).toEqual([]);
  });
  it('reads fields, dotted paths, backticks and indexes', () => {
    expect(ev('id')).toBe(4217);
    expect(ev('payload.container.id')).toBe('MSCU1234567');
    expect(ev('`odd name` + 1')).toBe(8);
    expect(ev('payload.legs[1].port')).toBe('NLRTM');
    expect(ev('payload.legs[-1].port')).toBe('NLRTM');
    expect(ev("payload['container'].id")).toBe('MSCU1234567');
    expect(ev('tags.length')).toBe(2);
    expect(ev('orders.total')).toBe(300);
    expect(ev('`orders.total`')).toBe(300);
  });
  it('treats missing fields as null and never throws', () => {
    expect(ev('nope')).toBe(null);
    expect(ev('nope.deeper.still')).toBe(null);
    expect(ev('notes.x')).toBe(null);
    expect(ev('id.x[3]')).toBe(null);
    expect(ev('payload.legs[9].port')).toBe(null);
    expect(compile('a.b').evaluate(undefined as never)).toBe(null);
  });
  it('falls back to scope', () => {
    const c = compile('rate * price + $bonus');
    expect(c.evaluate({ price: 10 }, { rate: 2, $bonus: 1 })).toBe(21);
    expect(c.evaluate({ price: 10, rate: 3 }, { rate: 2, $bonus: 1 })).toBe(31);
  });
  it('reports distinct top-level fields', () => {
    expect(compile('a.b.c + a.d + upper(b) + `odd name` + (x in [y, 1]) + f[g]').fields).toEqual([
      'a', 'b', 'odd name', 'x', 'y', 'f', 'g',
    ]);
    expect(compile('1 + 2').fields).toEqual([]);
  });
});

describe('precedence and associativity', () => {
  it('orders arithmetic', () => {
    expect(ev('1 + 2 * 3')).toBe(7);
    expect(ev('(1 + 2) * 3')).toBe(9);
    expect(ev('10 - 4 - 3')).toBe(3);
    expect(ev('100 / 10 / 5')).toBe(2);
    expect(ev('2 * 3 % 4')).toBe(2);
    expect(ev('-2 * -3')).toBe(6);
    expect(ev('- -5')).toBe(5);
    expect(ev('10 - -2')).toBe(12);
  });
  it('orders comparison, logic and ternary', () => {
    expect(ev('1 + 1 == 2 && 3 > 2')).toBe(true);
    expect(ev('true || false && false')).toBe(true);
    expect(ev('(true || false) && false')).toBe(false);
    expect(ev('!false && true')).toBe(true);
    expect(ev('!(1 == 2)')).toBe(true);
    expect(ev('not 1 == 2')).toBe(true);
    expect(ev('not true and false')).toBe(false);
    expect(ev('1 < 2 == true')).toBe(true);
    expect(ev("false ? 'a' : true ? 'b' : 'c'")).toBe('b');
    expect(ev("1 > 2 ? 'a' : 2 > 1 ? 'b' : 'c'")).toBe('b');
    expect(ev("true ? false ? 1 : 2 : 3")).toBe(2);
    expect(ev('null ?? 1 + 1')).toBe(2);
    expect(ev('nope ?? notes ?? 5')).toBe(5);
    expect(ev('1 + 2 in [3]')).toBe(true);
  });
});

describe('operators', () => {
  it('arithmetic', () => {
    expect(ev('7 % 3')).toBe(1);
    expect(ev('qty * price')).toBe(114);
    expect(ev("'5' * '4'")).toBe(20);
    expect(ev('+qty')).toBe(12);
    expect(ev('true + 1')).toBe(2);
  });
  it('+ concatenates when either side is a string', () => {
    expect(ev("'a' + 1")).toBe('a1');
    expect(ev("1 + 'a'")).toBe('1a');
    expect(ev("origin_port + ' → ' + dest_port")).toBe('CNSHA → NLRTM');
    expect(ev("'n=' + notes")).toBe('n=');
    expect(ev("qty + 1")).toBe('121');
  });
  it('null-safe arithmetic', () => {
    expect(ev('notes + 1')).toBe(null);
    expect(ev('1 - nope')).toBe(null);
    expect(ev('nope * 2')).toBe(null);
    expect(ev('-nope')).toBe(null);
    expect(ev("'abc' * 2")).toBe(null);
    expect(ev('1 / 0')).toBe(null);
    expect(ev('1 % 0')).toBe(null);
    expect(ev('0 / 0')).toBe(null);
    expect(ev('tags - 1')).toBe(null);
  });
  it('equality', () => {
    expect(ev("qty == 12")).toBe(true);
    expect(ev("12.0 == '12'")).toBe(true);
    expect(ev("qty != 13")).toBe(true);
    expect(ev("status == 'DEP'")).toBe(true);
    expect(ev("status = 'DEP'")).toBe(true);
    expect(ev("status === 'DEP'")).toBe(true);
    expect(ev("status <> 'ARR'")).toBe(true);
    expect(ev("status !== 'DEP'")).toBe(false);
    expect(ev('notes == null')).toBe(true);
    expect(ev('nope == notes')).toBe(true);
    expect(ev('0 == null')).toBe(false);
    expect(ev("'' == null")).toBe(false);
    expect(ev("active == 'true'")).toBe(true);
    expect(ev('active == 1')).toBe(true);
    expect(ev("'01' == '1'")).toBe(false);
    expect(ev("[1, 'a'] == [1, 'a']")).toBe(true);
    expect(ev("tags == ['fragile']")).toBe(false);
    expect(ev("'abc' == 0")).toBe(false);
  });
  it('relational', () => {
    expect(ev('2 < 10')).toBe(true);
    expect(ev("'2' < '10'")).toBe(true);
    expect(ev("qty >= 12")).toBe(true);
    expect(ev("qty <= '11.5'")).toBe(false);
    expect(ev("'apple' < 'banana'")).toBe(true);
    expect(ev('notes < 1')).toBe(false);
    expect(ev('notes >= 1')).toBe(false);
    expect(ev("'abc' > 1")).toBe(false);
    expect(ev('arrived_at > departed_at')).toBe(true);
    expect(ev("'2026-01-15T10:00:00+02:00' == toDate(departed_at)")).toBe(false);
    expect(ev("'2026-01-15T10:00:00+02:00' <= '2026-01-15 08:00:00'")).toBe(true);
    expect(ev("'2026-01-15T10:00:00+02:00' < '2026-01-15 08:00:00'")).toBe(false);
    expect(compile('d > "2026-01-01"').evaluate({ d: new Date('2026-06-01') })).toBe(true);
    expect(compile('d == "2026-06-01"').evaluate({ d: new Date('2026-06-01') })).toBe(true);
    expect(compile('d < 1767225600').evaluate({ d: new Date('2025-06-01') })).toBe(true);
  });
  it('logical operators short-circuit and return operands', () => {
    expect(ev('false && toDate(1, 2)' .replace('toDate(1, 2)', "regexMatch('a', '(')"))).toBe(false);
    expect(ev("true || regexMatch('a', '(')")).toBe(true);
    expect(ev("1 ?? regexMatch('a', '(')")).toBe(1);
    expect(() => ev("true && regexMatch('a', '(')")).toThrow(ExprError);
    expect(ev("notes || 'none'")).toBe('none');
    expect(ev("status && 'yes'")).toBe('yes');
    expect(ev("0 ?? 5")).toBe(0);
    expect(ev("0 || 5")).toBe(5);
    expect(ev('true and false or true')).toBe(true);
    expect(ev('true AND NOT false')).toBe(true);
    expect(ev("!''")).toBe(true);
    expect(ev('!notes')).toBe(true);
    expect(ev('![]')).toBe(false);
  });
  it('in / not in', () => {
    expect(ev("status in ['DEP', 'ARR']")).toBe(true);
    expect(ev("status not in ['DEP', 'ARR']")).toBe(false);
    expect(ev("qty in [10, 12]")).toBe(true);
    expect(ev("'fragile' in tags")).toBe(true);
    expect(ev("'x' in nope")).toBe(false);
    expect(ev("'SHA' in origin_port")).toBe(true);
    expect(ev("'container' in payload")).toBe(true);
    expect(ev("'constructor' in payload")).toBe(false);
    expect(ev('null in [1, null]')).toBe(true);
  });
});

describe('text functions', () => {
  it('basics', () => {
    expect(ev('upper(status) + lower("ABC")')).toBe('DEPabc');
    expect(ev('UPPER("x")')).toBe('X');
    expect(ev("trim('  a b ')")).toBe('a b');
    expect(ev("concat(origin, '-', id, notes)")).toBe('CN-4217');
    expect(ev('substr(sku, 3, 2)')).toBe('12');
    expect(ev('substr(sku, -2)')).toBe('34');
    expect(ev("replace(sku, '-', '')")).toBe('AB1234');
    expect(ev("split(sku, '-')")).toEqual(['AB', '12', '34']);
    expect(ev("split(sku, '-')[1]")).toBe('12');
    expect(ev("join(tags, '|')")).toBe('fragile|cold-chain');
    expect(ev('length(sku)')).toBe(8);
    expect(ev('length(tags)')).toBe(2);
    expect(ev('length(notes)')).toBe(null);
    expect(ev("contains(sku, '12')")).toBe(true);
    expect(ev("contains(tags, 'fragile')")).toBe(true);
    expect(ev("contains(notes, 'x')")).toBe(false);
    expect(ev("startsWith(sku, 'AB') && endsWith(sku, '34')")).toBe(true);
    expect(ev("indexOf(sku, '-')")).toBe(2);
    expect(ev("lpad(id, 8, '0')")).toBe('00004217');
    expect(ev("rpad('ab', 4, 'x')")).toBe('abxx');
    expect(ev('upper(notes)')).toBe(null);
    expect(ev('toString(id)')).toBe('4217');
    expect(ev('toString(notes)')).toBe(null);
    expect(ev('toString(tags)')).toBe('["fragile","cold-chain"]');
  });
  it('regex and casing', () => {
    expect(ev("regexMatch(payload.container.id, '^[A-Z]{4}\\\\d{7}$')")).toBe(true);
    expect(ev("regexMatch(sku, '^ab', 'i')")).toBe(true);
    expect(ev("regexExtract('ref PO-4217 x', 'PO-(\\\\d+)', 1)")).toBe('4217');
    expect(ev("regexExtract('ref PO-4217 x', 'PO-\\\\d+')")).toBe('PO-4217');
    expect(ev("regexExtract('none', 'PO-(\\\\d+)', 1)")).toBe(null);
    expect(ev("regexReplace('+31 (20) 123', '[^0-9]', '')")).toBe('3120123');
    expect(ev("titleCase('port of rotterdam')")).toBe('Port Of Rotterdam');
    expect(ev("lowerCamel('Estimated arrival_date')")).toBe('estimatedArrivalDate');
    expect(ev("snakeCase('estimatedArrival Date')")).toBe('estimated_arrival_date');
  });
});

describe('number functions', () => {
  it('conversion and rounding', () => {
    expect(ev("toNumber('1,250.50')")).toBe(1250.5);
    expect(ev("toNumber('$12')")).toBe(12);
    expect(ev("toNumber('abc')")).toBe(null);
    expect(ev("toNumber('')")).toBe(null);
    expect(ev('toNumber(true)')).toBe(1);
    expect(ev("toInt('42.9')")).toBe(42);
    expect(ev('toInt(-42.9)')).toBe(-42);
    expect(ev('round(2.5)')).toBe(3);
    expect(ev('round(-2.5)')).toBe(-3);
    expect(ev('round(1.005, 2)')).toBe(1.01);
    expect(ev('round(1234.5678, -2)')).toBe(1200);
    expect(ev('round(notes)')).toBe(null);
    expect(ev('floor(7.8) + ceil(7.1)')).toBe(15);
    expect(ev('abs(-6)')).toBe(6);
  });
  it('aggregates and math', () => {
    expect(ev('min(3, 1, 2)')).toBe(1);
    expect(ev('max(3, notes, "10")')).toBe(10);
    expect(ev('max([1, 5, 2])')).toBe(5);
    expect(ev('min(notes)')).toBe(null);
    expect(ev('sum(1, 2, [3, null])')).toBe(6);
    expect(ev('clamp(15, 0, 10)')).toBe(10);
    expect(ev('clamp(-1, 0, 10)')).toBe(0);
    expect(ev('sqrt(144)')).toBe(12);
    expect(ev('sqrt(-1)')).toBe(null);
    expect(ev('pow(2, 10)')).toBe(1024);
  });
});

describe('logic functions', () => {
  it('if / coalesce / switch are lazy', () => {
    expect(ev("if(weight_kg > 1000, 'heavy', 'standard')")).toBe('heavy');
    expect(ev('if(false, 1)')).toBe(null);
    expect(ev("if(true, 1, regexMatch('a', '('))")).toBe(1);
    expect(ev("coalesce(notes, nope, 'x', regexMatch('a', '('))")).toBe('x');
    expect(ev('coalesce(notes, nope)')).toBe(null);
    expect(ev("switch(status, 'DEP', 'at_sea', 'ARR', 'destination_port', 'origin')")).toBe('at_sea');
    expect(ev("switch(status, 'X', 1, 'Y', 2, 'other')")).toBe('other');
    expect(ev("switch(status, 'X', 1, 'Y', 2)")).toBe(null);
    expect(ev("switch(qty, 12, 'dozen', regexMatch('a', '('))")).toBe('dozen');
  });
  it('null helpers and booleans', () => {
    expect(ev('isNull(notes) && isNull(nope) && !isNull(id)')).toBe(true);
    expect(ev("isEmpty('  ') && isEmpty([]) && !isEmpty(tags)")).toBe(true);
    expect(ev("nullIf('N/A', 'N/A')")).toBe(null);
    expect(ev("nullIf(status, 'N/A')")).toBe('DEP');
    expect(ev("toBool('Y')")).toBe(true);
    expect(ev("toBool('no')")).toBe(false);
    expect(ev('toBool(0)')).toBe(false);
    expect(ev("toBool('maybe')")).toBe(null);
    expect(ev('toBool(notes)')).toBe(null);
  });
});

describe('date functions', () => {
  it('toDate accepts ISO, epoch seconds, epoch millis and Date', () => {
    expect(ev("toDate('2026-01-01')")).toBe('2026-01-01T00:00:00.000Z');
    expect(ev("toDate('2026-01-01 10:30:00')")).toBe('2026-01-01T10:30:00.000Z');
    expect(ev("toDate('2026-01-01T10:30:00+02:00')")).toBe('2026-01-01T08:30:00.000Z');
    expect(ev('toDate(1767225600)')).toBe('2026-01-01T00:00:00.000Z');
    expect(ev('toDate(1767225600000)')).toBe('2026-01-01T00:00:00.000Z');
    expect(ev("toDate('1767225600')")).toBe('2026-01-01T00:00:00.000Z');
    expect(compile('toDate(d)').evaluate({ d: new Date(Date.UTC(2026, 0, 1)) })).toBe('2026-01-01T00:00:00.000Z');
    expect(ev("toDate('not a date')")).toBe(null);
    expect(ev('toDate(notes)')).toBe(null);
  });
  it('dateAdd / dateDiff', () => {
    expect(ev("dateAdd(departed_at, 21, 'day')")).toBe('2026-02-05T08:00:00.000Z');
    expect(ev("dateAdd(departed_at, -90, 'minute')")).toBe('2026-01-15T06:30:00.000Z');
    expect(ev("dateAdd(departed_at, 30, 'seconds')")).toBe('2026-01-15T08:00:30.000Z');
    expect(ev("dateAdd(departed_at, 2, 'hour')")).toBe('2026-01-15T10:00:00.000Z');
    expect(ev("dateAdd(departed_at, 1, 'month')")).toBe('2026-02-15T08:00:00.000Z');
    expect(ev("dateAdd(notes, 1, 'day')")).toBe(null);
    expect(ev("dateDiff(departed_at, arrived_at, 'day')")).toBe(21.5);
    expect(ev("dateDiff(departed_at, arrived_at, 'hour')")).toBe(516);
    expect(ev("dateDiff(arrived_at, departed_at, 'minute')")).toBe(-30960);
    expect(ev("dateDiff('2026-01-01', '2026-01-01T00:00:10Z', 'second')")).toBe(10);
    expect(ev("dateDiff('2026-01-31', '2026-03-30', 'month')")).toBe(1);
    expect(ev("dateDiff(departed_at, notes, 'day')")).toBe(null);
    expect(() => ev("dateAdd(departed_at, 1, 'fortnight')")).toThrow(/unknown unit "fortnight"/);
  });
  it('formatDate and parts', () => {
    expect(ev("formatDate(arrived_at, 'dd/MM/yyyy HH:mm:ss')")).toBe('05/02/2026 20:00:00');
    expect(ev("formatDate(arrived_at, \"yyyy-MM-dd'T'HH\")")).toBe('2026-02-05T20');
    expect(ev("formatDate(notes, 'yyyy')")).toBe(null);
    expect(ev('year(arrived_at) * 10000 + month(arrived_at) * 100 + day(arrived_at)')).toBe(20260205);
    expect(ev('hour(arrived_at)')).toBe(20);
    expect(ev('dayOfWeek(arrived_at)')).toBe(4);
    expect(ev('startOfDay(arrived_at)')).toBe('2026-02-05T00:00:00.000Z');
    expect(ev("toEpoch('2026-01-01')")).toBe(1767225600);
    expect(String(ev('now()'))).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(ev("dateDiff(now(), dateAdd(now(), 1, 'day'), 'hour')")).toBeCloseTo(24, 3);
  });
});

describe('geo functions', () => {
  it('countries and ports', () => {
    expect(ev('countryName(origin)')).toBe('China');
    expect(ev("countryName('nl')")).toBe('Netherlands');
    expect(ev("countryName('ZZ')")).toBe(null);
    expect(ev("countryName('constructor')")).toBe(null);
    expect(ev('countryLat(origin)')).toBe(COUNTRIES.CN!.lat);
    expect(ev('countryLng(origin)')).toBe(COUNTRIES.CN!.lng);
    expect(ev("countryCode('South Korea')")).toBe('KR');
    expect(ev("countryCode('USA')")).toBe('US');
    expect(ev("countryCode(\"Cote d'Ivoire\")")).toBe('CI');
    expect(ev('portName(dest_port)')).toBe('Rotterdam');
    expect(ev("portName('nl rtm')")).toBe('Rotterdam');
    expect(ev('portCountry(origin_port)')).toBe('CN');
    expect(ev('portLat(dest_port)')).toBe(PORTS.NLRTM!.lat);
    expect(ev('portLng(dest_port)')).toBe(PORTS.NLRTM!.lng);
    expect(ev("portName('XXXXX')")).toBe(null);
    expect(ev("portCode('Mumbai')")).toBe('INNSA');
    expect(ev("portCode('rotterdam')")).toBe('NLRTM');
  });
  it('distance and bearing', () => {
    const d = ev('distanceKm(portLat(origin_port), portLng(origin_port), portLat(dest_port), portLng(dest_port))') as number;
    expect(d).toBeGreaterThan(8700);
    expect(d).toBeLessThan(9100);
    expect(ev('distanceKm(0, 0, 0, notes)')).toBe(null);
    expect(ev('bearingDeg(0, 0, 0, 10)')).toBeCloseTo(90, 6);
    expect(ev('bearingDeg(0, 0, -10, 0)')).toBeCloseTo(180, 6);
  });
});

describe('data functions', () => {
  it('get / jsonParse / array helpers', () => {
    expect(ev("get(payload, 'legs[0].port')")).toBe('CNSHA');
    expect(ev("get(payload, 'container.id')")).toBe('MSCU1234567');
    expect(ev("get(payload, 'nope.x')")).toBe(null);
    expect(ev("get(notes, 'a')")).toBe(null);
    expect(ev('jsonParse(raw).a.b[2]')).toBe(3);
    expect(ev("get(jsonParse(raw), 'a.b[0]')")).toBe(1);
    expect(ev("jsonParse('{bad')")).toBe(null);
    expect(ev('jsonStringify([origin, 1])')).toBe('["CN",1]');
    expect(ev('first(tags) + last(tags)')).toBe('fragilecold-chain');
    expect(ev('at(tags, -1)')).toBe('cold-chain');
    expect(ev('typeOf(tags) + typeOf(payload) + typeOf(notes) + typeOf(id)')).toBe('arrayobjectnullnumber');
  });
});

describe('errors', () => {
  const err = (src: string): ExprError => {
    try {
      compile(src);
    } catch (e) {
      expect(e).toBeInstanceOf(ExprError);
      return e as ExprError;
    }
    throw new Error(`expected "${src}" to fail`);
  };
  it('reports positions for syntax errors', () => {
    expect(err('')).toMatchObject({ pos: 0, message: expect.stringContaining('empty') });
    expect(err('   ').pos).toBe(3);
    expect(err('1 +').pos).toBe(3);
    expect(err('1 + * 2').pos).toBe(4);
    expect(err('(1 + 2').pos).toBe(6);
    expect(err('1 + 2)').pos).toBe(5);
    expect(err("'abc").pos).toBe(0);
    expect(err("a + 'abc").pos).toBe(4);
    expect(err('a # b').pos).toBe(2);
    expect(err('a b').pos).toBe(2);
    expect(err('a ? b').pos).toBe(5);
    expect(err('[1, 2').pos).toBe(5);
    expect(err('a.').pos).toBe(2);
    expect(err('1abc').pos).toBe(0);
    expect(err('`open').pos).toBe(0);
    expect(err('a & b').message).toMatch(/&&/);
    expect(err('and b').message).toMatch(/keyword/);
    expect(err('(a)(1)').message).toMatch(/Only named functions/);
    expect(err('1 + * 2').message).toMatch(/position 4/);
  });
  it('rejects unknown functions and wrong arity at compile time', () => {
    const unknown = err('1 + nope(2)');
    expect(unknown.message).toContain('Unknown function "nope"');
    expect(unknown.pos).toBe(4);
    expect(err('uper(x)').message).toContain('did you mean upper()');
    expect(err('upper()').message).toMatch(/upper\(\) expects 1 argument but got 0/);
    expect(err('upper(a, b)').message).toMatch(/expects 1 argument but got 2/);
    expect(err('substr(a)').message).toMatch(/expects 2 to 3 arguments but got 1/);
    expect(err('concat()').message).toMatch(/at least 1/);
    expect(err('switch(a, 1)').message).toMatch(/at least 3/);
    expect(err('x + now(1)').pos).toBe(4);
  });
  it('validate mirrors compile', () => {
    expect(validate('a.b + upper(c)')).toEqual({ ok: true, fields: ['a', 'c'] });
    const bad = validate('a +');
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.pos).toBe(3);
      expect(bad.error).toMatch(/end of expression/);
    }
  });
  it('bounds nesting instead of overflowing the stack', () => {
    expect(err('('.repeat(5000) + '1' + ')'.repeat(5000)).message).toMatch(/deeply nested/);
    expect(err('-'.repeat(5000) + '1').message).toMatch(/deeply nested/);
    expect(err(Array(1000).fill('1').join('+')).message).toMatch(/deeply nested/);
    expect(ev(Array(150).fill('1').join('+'))).toBe(150);
  });
  it('wraps runtime function failures with the call position', () => {
    try {
      ev("1 + regexMatch('a', '(')");
      throw new Error('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(ExprError);
      expect((e as ExprError).pos).toBe(4);
      expect((e as ExprError).message).toMatch(/regexMatch\(\): invalid regular expression/);
    }
  });
});

describe('prototype safety', () => {
  const victim = { a: { b: 1 }, list: [1, 2], s: 'str' };
  it('never reaches inherited members', () => {
    for (const src of [
      'constructor',
      '__proto__',
      'toString',
      'hasOwnProperty',
      'a.constructor',
      'a.__proto__',
      'a.__proto__.polluted',
      'a.constructor.constructor',
      "a['constructor']",
      "a['__proto__']",
      'a.toString',
      'a.valueOf',
      'list.constructor',
      'list.map',
      'list.push',
      's.constructor',
      's.toUpperCase',
      "get(a, 'constructor.constructor')",
      "get(a, '__proto__')",
      "get(a, ['constructor', 'prototype'])",
      "get(list, 'constructor')",
      "jsonParse('{\"__proto__\":{\"x\":1}}').__proto__",
      "jsonParse('{\"__proto__\":{\"x\":1}}').x",
      "jsonParse('{\"constructor\":{\"x\":1}}').constructor",
      '`__proto__`.x',
      '`constructor`.name',
      "countryName('__proto__')",
      "portName('toString')",
    ]) {
      expect(ev(src, victim), src).toBe(null);
    }
  });
  it('cannot call anything that is not a registered function', () => {
    for (const src of ['constructor("return 1")', '__proto__()', 'toString()', 'hasOwnProperty("a")', 'eval("1")', 'a.constructor("x")']) {
      expect(validate(src).ok, src).toBe(false);
    }
  });
  it('does not expose own keys named like prototype members or pollute Object.prototype', () => {
    const nasty = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}');
    expect(ev('__proto__.polluted', nasty)).toBe(null);
    expect(ev('constructor.prototype.polluted', nasty)).toBe(null);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
  it('ignores function-valued properties', () => {
    expect(compile('f').evaluate({ f: () => 1 })).toBe(null);
  });
});

describe('FUNCTIONS reference', () => {
  it('documents every guaranteed function and compiles as declared', () => {
    const guaranteed = [
      'upper', 'lower', 'trim', 'concat', 'substr', 'replace', 'split', 'length', 'contains', 'startsWith', 'endsWith',
      'toNumber', 'toString', 'toBool', 'round', 'floor', 'ceil', 'abs', 'min', 'max', 'coalesce', 'if', 'isNull',
      'switch', 'now', 'toDate', 'dateAdd', 'dateDiff', 'formatDate', 'countryName', 'countryLat', 'countryLng',
      'portName', 'portCountry', 'portLat', 'portLng', 'distanceKm', 'get', 'jsonParse',
    ];
    const names = FUNCTIONS.map((f) => f.name);
    for (const g of guaranteed) expect(names, g).toContain(g);
    expect(new Set(names).size).toBe(names.length);
    for (const f of FUNCTIONS) {
      expect(['text', 'number', 'logic', 'date', 'geo', 'data']).toContain(f.category);
      expect(f.signature.startsWith(`${f.name}(`), f.name).toBe(true);
      expect(f.description.length, f.name).toBeGreaterThan(5);
      // The part of each example before the arrow must itself be a valid expression.
      const res = validate(f.example.split(' → ')[0]!);
      expect(res.ok, `${f.name}: ${f.example} ${res.ok ? '' : res.error}`).toBe(true);
    }
  });
});

describe('geo data', () => {
  it('has the required coverage and sane coordinates', () => {
    expect(Object.keys(COUNTRIES).length).toBeGreaterThanOrEqual(120);
    expect(Object.keys(PORTS).length).toBeGreaterThanOrEqual(45);
    for (const [code, x] of Object.entries(COUNTRIES)) {
      expect(code).toMatch(/^[A-Z]{2}$/);
      expect(Math.abs(x.lat)).toBeLessThanOrEqual(90);
      expect(Math.abs(x.lng)).toBeLessThanOrEqual(180);
    }
    for (const [code, x] of Object.entries(PORTS)) {
      expect(code).toMatch(/^[A-Z]{5}$/);
      expect(code.slice(0, 2), code).toBe(x.country);
      expect(COUNTRIES[x.country], code).toBeDefined();
      // A port should be within a plausible distance of its own country's centroid.
      expect(haversineKm(x, COUNTRIES[x.country]!), code).toBeLessThan(5200);
    }
  });
  it('haversine, bearing and great circles', () => {
    expect(haversineKm({ lat: 0, lng: 0 }, { lat: 0, lng: 180 })).toBeCloseTo(Math.PI * 6371.0088, 3);
    expect(haversineKm(PORTS.SGSIN!, PORTS.SGSIN!)).toBe(0);
    expect(bearingDeg({ lat: 0, lng: 0 }, { lat: 10, lng: 0 })).toBeCloseTo(0, 6);
    expect(bearingDeg({ lat: 0, lng: 0 }, { lat: 0, lng: -10 })).toBeCloseTo(270, 6);

    const path = greatCircle(PORTS.CNSHA!, PORTS.USLAX!, 64);
    expect(path).toHaveLength(65);
    expect(path[0]).toEqual({ lat: PORTS.CNSHA!.lat, lng: PORTS.CNSHA!.lng });
    expect(path[64]!.lat).toBeCloseTo(PORTS.USLAX!.lat, 6);
    // Crosses the antimeridian: longitudes keep increasing past 180 instead of wrapping.
    expect(path[64]!.lng).toBeCloseTo(PORTS.USLAX!.lng + 360, 6);
    for (let i = 1; i < path.length; i++) {
      expect(Math.abs(path[i]!.lng - path[i - 1]!.lng)).toBeLessThan(20);
    }
    const total = haversineKm(PORTS.CNSHA!, PORTS.USLAX!);
    const walked = path.slice(1).reduce((s, p, i) => s + haversineKm(path[i]!, p), 0);
    expect(walked).toBeCloseTo(total, 0);
    expect(greatCircle({ lat: 10, lng: 20 }, { lat: 10, lng: 20 }, 4)).toHaveLength(5);
    expect(greatCircle({ lat: 0, lng: 0 }, { lat: 0, lng: 180 }, 2)[1]!.lat).toBeCloseTo(0, 6);
  });
});

describe('regressions', () => {
  it('regex functions refuse patterns that backtrack exponentially', () => {
    const subject = { s: `${'a'.repeat(40)}!` };
    for (const pattern of ['^(a+)+$', '(a*)*b', '^(a|a)*$', '^(a|ab)+$', '^(\\\\w+\\\\s?)*$', '(a?a)*b', '((a+)?)*b']) {
      const started = Date.now();
      expect(() => ev(`regexMatch(s, '${pattern}')`, subject), pattern).toThrow(/exponential time/);
      expect(Date.now() - started).toBeLessThan(200);
    }
    // Ordinary patterns, including repeated groups without inner repetition, still work.
    expect(ev("regexMatch('2026-01-15', '^\\\\d{4}(-\\\\d{2}){2}$')")).toBe(true);
    expect(ev("regexMatch('abcxyz', '^(abc|xyz)+$')")).toBe(true);
    expect(ev("regexMatch('GET /x', '^(GET|POST)? ?/')")).toBe(true);
    expect(ev("regexExtract('a, b, c', '(\\\\w+)\\\\s*,\\\\s*(\\\\w+)', 2)")).toBe('b');
    expect(ev("regexReplace('a  b   c', '\\\\s+', ' ')")).toBe('a b c');
  });

  it('regex functions give up on slow patterns and oversized text instead of blocking', () => {
    const slow = { s: `${'a'.repeat(30_000)}!` };
    const started = Date.now();
    expect(() => ev("regexMatch(s, 'a*a*a*a*b')", slow)).toThrow(/too slow/);
    expect(Date.now() - started).toBeLessThan(1500);
    // Once a pattern has timed out, further long inputs fail without running it again.
    const again = Date.now();
    expect(() => ev("regexMatch(s, 'a*a*a*a*b')", slow)).toThrow(/too slow/);
    expect(Date.now() - again).toBeLessThan(50);
    expect(ev("regexMatch(s, 'a*a*a*a*b')", { s: 'aaab' })).toBe(true);
    expect(() => ev("regexMatch(s, 'x')", { s: 'y'.repeat(100_001) })).toThrow(/too long/);
    expect(ev("regexMatch(s, '!$')", { s: `${'y'.repeat(90_000)}!` })).toBe(true);
  });

  it('dateAdd by month or year stays inside the target month', () => {
    expect(ev("dateAdd('2026-01-31', 1, 'month')")).toBe('2026-02-28T00:00:00.000Z');
    expect(ev("dateAdd('2024-02-29', 1, 'year')")).toBe('2025-02-28T00:00:00.000Z');
    expect(ev("dateAdd('2026-03-31', -1, 'month')")).toBe('2026-02-28T00:00:00.000Z');
    expect(ev("dateAdd('2026-01-15T08:00:00Z', 13, 'month')")).toBe('2027-02-15T08:00:00.000Z');
    expect(ev("dateDiff('2026-01-31', '2026-02-28', 'month')")).toBe(1);
    expect(ev("dateDiff('2026-01-31', '2026-02-27', 'month')")).toBe(0);
  });

  it('dates without a zone are read as UTC whatever the host time zone is', () => {
    const before = process.env.TZ;
    try {
      for (const tz of ['America/New_York', 'Asia/Tokyo', 'UTC']) {
        process.env.TZ = tz;
        expect(ev("toDate('01/15/2024')"), tz).toBe('2024-01-15T00:00:00.000Z');
        expect(ev("toDate('2024-1-5')"), tz).toBe('2024-01-05T00:00:00.000Z');
        expect(ev("toDate('Jan 15 2024 10:00')"), tz).toBe('2024-01-15T10:00:00.000Z');
        expect(ev("toDate('2024-01-15 10:00:00')"), tz).toBe('2024-01-15T10:00:00.000Z');
        expect(ev("toDate('2024-01-15')"), tz).toBe('2024-01-15T00:00:00.000Z');
        // An explicit zone is honoured.
        expect(ev("toDate('Jan 15 2024 10:00 EST')"), tz).toBe('2024-01-15T15:00:00.000Z');
        expect(ev("toDate('2024-01-15T10:00:00+02:00')"), tz).toBe('2024-01-15T08:00:00.000Z');
        expect(ev("toDate('Mon, 15 Jan 2024 10:00:00 GMT')"), tz).toBe('2024-01-15T10:00:00.000Z');
        expect(ev("year('01/15/2024 23:30')"), tz).toBe(2024);
      }
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });

  it('compact dates and bare years are calendar dates, not epochs in 1970', () => {
    expect(ev("toDate('20240115')")).toBe('2024-01-15T00:00:00.000Z');
    expect(ev('toDate(20240115)')).toBe('2024-01-15T00:00:00.000Z');
    expect(ev("year('2024')")).toBe(2024);
    expect(ev("toDate('20241345')")).not.toBe(null); // not a calendar date: still an epoch
    expect(ev('toDate(1767225600)')).toBe('2026-01-01T00:00:00.000Z');
    expect(ev('toDate(0)')).toBe('1970-01-01T00:00:00.000Z');
  });

  it('contains / startsWith / endsWith / indexOf do not match a null search', () => {
    expect(ev('contains(sku, notes)')).toBe(false);
    expect(ev('contains(sku, missing)')).toBe(false);
    expect(ev('startsWith(sku, notes)')).toBe(false);
    expect(ev('endsWith(sku, notes)')).toBe(false);
    expect(ev('indexOf(sku, notes)')).toBe(null);
    expect(ev("contains(sku, '')")).toBe(true);
    expect(ev('contains(tags, notes)')).toBe(false);
  });

  it('exposes the path of a plain field reference', () => {
    expect(compile('`order id`').fieldPath).toEqual(['order id']);
    expect(compile('payload.container.id').fieldPath).toEqual(['payload', 'container', 'id']);
    expect(compile('upper(sku)').fieldPath).toBeUndefined();
  });
});
