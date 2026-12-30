import type { ConnectorRegistry, Engine, EventBus, Store } from '../contracts.ts';
import { HttpError } from '../contracts.ts';
import type { Quality } from '../quality/service.ts';

export interface RouteDeps {
  store: Store;
  engine: Engine;
  connectors: ConnectorRegistry;
  bus: EventBus;
  quality: Quality;
  seedDemo: (store: Store) => void | Promise<void>;
}

/**
 * Fastify's limit on the length of one path parameter (its default is 100). Record keys travel as path parameters
 * and are far longer than that for composite keys, URLs and long natural ids, more so once percent-encoded.
 */
export const MAX_PARAM_LENGTH = 4096;

export type Obj = Record<string, unknown>;

export function isObject(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function bodyObject(body: unknown, what = 'Request body'): Obj {
  if (!isObject(body)) throw new HttpError(400, `${what} must be a JSON object`);
  return body;
}

export function requiredString(obj: Obj, key: string, what = key): string {
  const value = obj[key];
  if (typeof value !== 'string' || value.trim() === '') throw new HttpError(400, `"${what}" is required and must be a non-empty string`);
  return value.trim();
}

export function optionalString(obj: Obj, key: string, what = key): string | undefined {
  const value = obj[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new HttpError(400, `"${what}" must be a string`);
  return value;
}

export function optionalObject(obj: Obj, key: string, what = key): Obj | undefined {
  const value = obj[key];
  if (value === undefined || value === null) return undefined;
  if (!isObject(value)) throw new HttpError(400, `"${what}" must be an object`);
  return value;
}

/** Parses a non-negative integer from a query string or JSON value; undefined when absent. */
export function optionalInt(value: unknown, what: string): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) throw new HttpError(400, `"${what}" must be a non-negative number`);
  return Math.trunc(n);
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
