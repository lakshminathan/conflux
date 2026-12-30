/**
 * Validation of uploaded 3D models. Only self-contained binary glTF 2.0 (.glb) is accepted: the browser's
 * loader fetches whatever URI a model names, so a model that points outside itself is refused.
 */
import { HttpError } from './contracts.ts';

export const MAX_GLB_BYTES = 25 * 1024 * 1024;

const MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a; // "JSON"
const CHUNK_BIN = 0x004e4942; // "BIN\0"

function reject(message: string): never {
  throw new HttpError(400, message);
}

/** Every `uri` string anywhere in the document, with the JSON path it was found at. */
function collectUris(value: unknown, path: string, out: { path: string; uri: unknown }[], depth = 0): void {
  if (depth > 64 || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((item, i) => collectUris(item, `${path}[${i}]`, out, depth + 1));
    return;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const at = path ? `${path}.${key}` : key;
    if (key === 'uri') out.push({ path: at, uri: child });
    else collectUris(child, at, out, depth + 1);
  }
}

function showUri(uri: unknown): string {
  const text = typeof uri === 'string' ? uri : JSON.stringify(uri);
  return text.length > 60 ? `${text.slice(0, 57)}…` : text;
}

/**
 * Throws HttpError(400) with the reason unless `bytes` is a well-formed, self-contained GLB:
 * magic "glTF", container version 2, declared length equal to the byte length, a first chunk of type JSON that
 * parses to a glTF 2.x document, after it at most one binary chunk and nothing else, and no `uri` other than `data:` URIs.
 */
export function validateGlb(bytes: Buffer): void {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) reject('The upload is empty. Send the bytes of a .glb file as the request body.');
  if (bytes.length > MAX_GLB_BYTES) reject(`The file is ${(bytes.length / 1024 / 1024).toFixed(1)} MB; uploaded models may be at most 25 MB.`);

  if (bytes.length < 12 || bytes.readUInt32LE(0) !== MAGIC) {
    const start = bytes.subarray(0, 64).toString('utf8').trimStart();
    if (start.startsWith('{')) {
      reject('This looks like a text glTF (.gltf) file. Only binary glTF (.glb) is accepted: export the model as a single .glb with its buffers and textures embedded.');
    }
    reject('This is not a binary glTF file: a .glb starts with the bytes "glTF". Only .glb models can be uploaded.');
  }
  const version = bytes.readUInt32LE(4);
  if (version !== 2) reject(`This is a glTF ${version} binary; only glTF 2.0 (.glb version 2) is supported.`);
  const declared = bytes.readUInt32LE(8);
  if (declared !== bytes.length) {
    reject(`The file is damaged or incomplete: its header declares ${declared} bytes but ${bytes.length} were received.`);
  }

  if (bytes.length < 20) reject('The file is damaged: it has no JSON chunk.');
  const jsonLength = bytes.readUInt32LE(12);
  if (bytes.readUInt32LE(16) !== CHUNK_JSON) reject('The file is damaged: the first chunk of a .glb must be its JSON chunk.');
  if (jsonLength === 0 || 20 + jsonLength > bytes.length) reject('The file is damaged: its JSON chunk runs past the end of the file.');

  let doc: unknown;
  try {
    doc = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString('utf8'));
  } catch {
    reject('The file is damaged: its JSON chunk is not valid JSON.');
  }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) reject('The file is damaged: its JSON chunk is not a glTF document.');
  const gltf = doc as Record<string, unknown>;
  const asset = gltf.asset as { version?: unknown } | undefined;
  if (typeof asset !== 'object' || asset === null || typeof asset.version !== 'string' || !/^2(\.|$)/.test(asset.version)) {
    reject('The JSON chunk is not a glTF 2.0 document (asset.version must be "2.0").');
  }

  // After the JSON chunk a .glb may hold one binary chunk and nothing else. Loaders differ in what they do with
  // anything more (three.js takes the LAST JSON chunk as the document), so a file that could be read in two ways
  // is refused: the document checked here has to be the one that is drawn.
  let offset = 20 + jsonLength;
  let binChunks = 0;
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) reject('The file is damaged: a chunk header runs past the end of the file.');
    const length = bytes.readUInt32LE(offset);
    const type = bytes.readUInt32LE(offset + 4);
    if (type === CHUNK_JSON) reject('The file has more than one JSON chunk. A .glb holds exactly one: export the model again as a single .glb.');
    if (binChunks > 0) {
      reject(
        type === CHUNK_BIN
          ? 'The file has more than one binary chunk. A .glb holds at most one: export the model again as a single .glb.'
          : 'The file has extra data after its binary chunk. Export the model again as a single .glb.',
      );
    }
    if (type !== CHUNK_BIN) reject('The file has a chunk that is neither JSON nor binary. Export the model again as a single .glb.');
    binChunks++;
    offset += 8 + length;
    if (offset > bytes.length) reject('The file is damaged: a chunk runs past the end of the file.');
  }

  const uris: { path: string; uri: unknown }[] = [];
  collectUris(gltf, '', uris);
  for (const { path, uri } of uris) {
    if (uri === undefined || uri === null) continue;
    if (typeof uri !== 'string' || !/^data:/i.test(uri)) {
      reject(
        `The model refers to an external file (${path} = ${showUri(uri)}). Uploaded models must be self-contained: ` +
          'export a single .glb with all buffers and textures embedded.',
      );
    }
  }

  // A buffer without a uri lives in the binary chunk, which then has to be there.
  const buffers = Array.isArray(gltf.buffers) ? (gltf.buffers as unknown[]) : [];
  const embedded = buffers.filter((b) => typeof b === 'object' && b !== null && (b as { uri?: unknown }).uri === undefined).length;
  if (embedded > 0 && binChunks === 0) reject('The file is damaged: the model stores data in a binary chunk that is missing from the file.');
}

/** A display or file name made safe to store, show and put in a header: no control characters, path separators or quotes. */
export function cleanName(value: unknown, fallback: string, max = 80): string {
  const text = typeof value === 'string' ? value : '';
  const cleaned = text
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    // No leading dots: nothing that reads as a hidden file or a parent directory.
    .replace(/^[.\s]+/, '')
    .trim();
  return (cleaned.slice(0, max).trim() || fallback).trim();
}

/** The original file name, sanitised and always ending in .glb. */
export function cleanFileName(value: unknown): string {
  const base = cleanName(value, 'model.glb', 120);
  return /\.glb$/i.test(base) ? base : `${base.replace(/\.[A-Za-z0-9]{1,5}$/, '')}.glb`;
}

/** Content-Disposition for a download: an ASCII fallback plus the UTF-8 name (RFC 6266). */
export function attachmentHeader(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\;%]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}
