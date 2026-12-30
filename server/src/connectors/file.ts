import type { Row } from '@conflux/shared';
import type { Connector, SourceReadContext, SourceReadResult } from '../contracts.ts';
import { downloadText } from './download.ts';
import { bool, clampLimit, errMsg, getPath, runTest, str, toRows } from './util.ts';

const MAX_BYTES = 50 * 1024 * 1024;
const DELIMITERS: Record<string, string> = { comma: ',', semicolon: ';', tab: '\t', pipe: '|' };

/** RFC 4180 parser: quoted fields, doubled quotes, delimiters and line breaks inside quotes, CRLF or LF. */
export function parseCsvRecords(text: string, delimiter: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let quoted = false;
  // Distinguishes an empty quoted field ("") from no field at all on a blank line.
  let touched = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const endRecord = () => {
    if (touched || field !== '' || record.length > 0) {
      record.push(field);
      records.push(record);
    }
    record = [];
    field = '';
    touched = false;
  };
  for (; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"' && field === '') {
      quoted = true;
      touched = true;
    } else if (c === delimiter) {
      record.push(field);
      field = '';
      touched = true;
    } else if (c === '\n') {
      endRecord();
    } else if (c === '\r') {
      if (text[i + 1] === '\n') i++;
      endRecord();
    } else {
      field += c;
    }
  }
  if (quoted) throw new Error('CSV ends inside a quoted field — a closing " is missing');
  endRecord();
  return records;
}

const NUMERIC = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/;

/** Numbers and booleans are typed; leading-zero codes ("007") and long digit strings stay text. */
function infer(value: string): unknown {
  const v = value.trim();
  if (v === '') return null;
  if (v === 'true' || v === 'TRUE' || v === 'True') return true;
  if (v === 'false' || v === 'FALSE' || v === 'False') return false;
  if (NUMERIC.test(v)) {
    const n = Number(v);
    if (Number.isFinite(n) && (v.includes('.') || /[eE]/.test(v) || Number.isSafeInteger(n))) return n;
  }
  return value;
}

export function parseCsv(text: string, delimiter: string, header: boolean): Row[] {
  const records = parseCsvRecords(text, delimiter);
  if (records.length === 0) return [];
  let names: string[];
  let start = 0;
  if (header) {
    const seen = new Map<string, number>();
    names = records[0].map((raw, i) => {
      const base = raw.trim() || `column_${i + 1}`;
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      return count === 0 ? base : `${base}_${count + 1}`;
    });
    start = 1;
  } else {
    const width = records.reduce((m, r) => Math.max(m, r.length), 0);
    names = Array.from({ length: width }, (_, i) => `column_${i + 1}`);
  }
  const rows: Row[] = [];
  for (let r = start; r < records.length; r++) {
    const rec = records[r];
    const row: Row = {};
    for (let c = 0; c < names.length; c++) row[names[c]] = c < rec.length ? infer(rec[c]) : null;
    for (let c = names.length; c < rec.length; c++) row[`column_${c + 1}`] = infer(rec[c]);
    rows.push(row);
  }
  return rows;
}

function parseNdjson(text: string): Row[] {
  const rows: Row[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      rows.push(...toRows(JSON.parse(line)));
    } catch (e) {
      throw new Error(`Line ${i + 1} is not valid JSON: ${errMsg(e)}`);
    }
  }
  return rows;
}

async function load(location: string, basePath: string): Promise<string> {
  const isHttp = (s: string) => /^https?:\/\//i.test(s);
  if (isHttp(location) || (isHttp(basePath) && !/^[a-z]+:\/\//i.test(location))) {
    let url: URL;
    if (isHttp(location)) {
      url = new URL(location);
    } else {
      const base = new URL(basePath.endsWith('/') ? basePath : `${basePath}/`);
      url = new URL(location.replace(/^[/\\]+/, ''), base);
      // "../" segments must not climb out of the folder the connection owner chose.
      if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) {
        throw new Error(`"${location}" is outside the connection's base URL`);
      }
    }
    return await downloadText(url, MAX_BYTES, 15000);
  }
  if (!basePath) {
    throw new Error('Reading a file from the server disk needs a base folder on the connection; alternatively use an http(s) URL or paste the content.');
  }
  const path = await import('node:path');
  const fs = await import('node:fs/promises');
  const root = await fs.realpath(path.resolve(basePath));
  const target = await fs.realpath(path.resolve(root, location.replace(/^file:\/\//, '')));
  // Source nodes may only reach files below the folder the connection owner chose.
  if (target !== root && !target.startsWith(root + path.sep)) throw new Error(`"${location}" is outside the connection's base folder`);
  const stat = await fs.stat(target);
  if (!stat.isFile()) throw new Error(`"${location}" is not a file`);
  if (stat.size > MAX_BYTES) throw new Error(`File is larger than ${MAX_BYTES / 1024 / 1024} MB`);
  return await fs.readFile(target, 'utf8');
}

async function read(ctx: SourceReadContext): Promise<SourceReadResult> {
  const { options } = ctx;
  const limit = clampLimit(ctx.limit);
  const format = str(options.format, 'json').toLowerCase();
  const pasted = typeof options.content === 'string' ? options.content : options.content == null ? '' : JSON.stringify(options.content);
  const location = str(options.url);
  if (pasted.trim() === '' && !location) throw new Error('Paste some content or give a URL / file path');
  const text = pasted.trim() !== '' ? pasted : await load(location, str(ctx.config.basePath));

  let rows: Row[];
  if (format === 'csv') {
    const delimiter = DELIMITERS[str(options.delimiter, 'comma')] ?? ',';
    rows = parseCsv(text, delimiter, bool(options.header, true));
  } else if (format === 'ndjson') {
    rows = parseNdjson(text);
  } else if (format === 'json') {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch (e) {
      throw new Error(`Content is not valid JSON: ${errMsg(e)}`);
    }
    const recordsPath = str(options.recordsPath);
    const records = getPath(data, recordsPath);
    if (recordsPath && records === undefined) throw new Error(`Records path "${recordsPath}" was not found in the JSON`);
    rows = toRows(records);
  } else {
    throw new Error(`Unsupported format "${format}"`);
  }
  return { rows: rows.slice(0, limit) };
}

export const file: Connector = {
  spec: {
    kind: 'file',
    label: 'File / pasted data',
    description: 'Bring in CSV, JSON or NDJSON by pasting it, from a URL, or from a folder on the server. No setup needed.',
    category: 'file',
    mode: 'batch',
    connectionFields: [
      {
        key: 'basePath',
        label: 'Base folder or URL',
        type: 'text',
        placeholder: '/data/imports  or  https://files.example.com/exports/',
        help: 'Optional. Relative locations in sources are resolved against it. Files on the server disk can only be read from inside this folder. Not needed for pasted content or full URLs.',
      },
    ],
    sourceFields: [
      {
        key: 'format',
        label: 'Format',
        type: 'select',
        required: true,
        default: 'csv',
        options: [
          { value: 'csv', label: 'CSV' },
          { value: 'json', label: 'JSON (array or object)' },
          { value: 'ndjson', label: 'NDJSON (one JSON object per line)' },
        ],
      },
      {
        key: 'content',
        label: 'Pasted content',
        type: 'textarea',
        placeholder: 'order_id,sku,qty\nA-1001,WIDGET-9,40\nA-1002,"GASKET, LARGE",12',
        help: 'Paste the data here, or leave empty and use the location below.',
      },
      {
        key: 'url',
        label: 'URL or file path',
        type: 'text',
        placeholder: 'https://example.com/orders.csv  or  orders/2025-06.csv',
        help: 'Used when no content is pasted. An http(s) URL, or a path relative to the connection\'s base folder.',
      },
      {
        key: 'delimiter',
        label: 'CSV delimiter',
        type: 'select',
        default: 'comma',
        options: [
          { value: 'comma', label: 'Comma  ,' },
          { value: 'semicolon', label: 'Semicolon  ;' },
          { value: 'tab', label: 'Tab' },
          { value: 'pipe', label: 'Pipe  |' },
        ],
      },
      { key: 'header', label: 'CSV has a header row', type: 'boolean', default: true, help: 'When off, columns are named column_1, column_2…' },
      { key: 'recordsPath', label: 'JSON records path', type: 'text', placeholder: 'data.items', help: 'JSON only: dot path to the array of records. Leave empty when the document itself is the array.' },
    ],
  },

  test: (config) =>
    runTest('File connection', async () => {
      const basePath = str(config.basePath);
      if (!basePath) return 'Ready — paste content or give a full URL in each source.';
      if (/^https?:\/\//i.test(basePath)) {
        new URL(basePath);
        return `Ready — relative locations resolve against ${basePath}.`;
      }
      const fs = await import('node:fs/promises');
      const stat = await fs.stat(basePath).catch(() => undefined);
      if (!stat) throw new Error(`Folder "${basePath}" does not exist on the server`);
      if (!stat.isDirectory()) throw new Error(`"${basePath}" is not a folder`);
      const entries = await fs.readdir(basePath);
      return `Folder is readable (${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}).`;
    }),

  async read(ctx) {
    try {
      return await read(ctx);
    } catch (e) {
      throw new Error(`File: ${errMsg(e)}`);
    }
  },
};
