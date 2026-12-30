import { useMemo, useState } from 'react';
import { Download, KeyRound, Play } from 'lucide-react';
import { api } from '../api.ts';
import { ErrorBanner, Loading } from '../components/Feedback.tsx';
import { errorMessage, useAsync } from '../components/useAsync.ts';
import { CopyButton, JsonView } from './JsonView.tsx';

const BASE_PATH = '/api/trace/v1';

interface Endpoint {
  method: string;
  /** Path template relative to the base, e.g. /integrations/{id}. */
  path: string;
  summary: string;
}

/** Used only when the OpenAPI document cannot be loaded; mirrors the contract in shared/src/types.ts. */
const FALLBACK: Endpoint[] = [
  { method: 'GET', path: '/openapi.json', summary: 'OpenAPI 3.1 document describing every route of this interface.' },
  { method: 'GET', path: '/integrations', summary: 'Every integration with its sources, steps, destination models, health and 24h statistics.' },
  { method: 'GET', path: '/integrations/{id}', summary: 'One integration in full: graph, field lineage, recent runs and active alerts.' },
  { method: 'GET', path: '/integrations/{id}/runs', summary: 'Recent runs of an integration, newest first (query: limit).' },
  { method: 'GET', path: '/integrations/{id}/openlineage', summary: 'Recent runs as OpenLineage RunEvents: START, COMPLETE or FAIL (query: limit).' },
  { method: 'GET', path: '/connections/{id}', summary: 'A connection and the integrations and models it feeds.' },
  { method: 'GET', path: '/models/{id}', summary: 'A destination model, the integrations that write it and the latest result of its checks.' },
  { method: 'GET', path: '/records/{modelId}/{recordKey}', summary: 'One record: current values, lineage, change history and check violations.' },
];

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

/** Reads the endpoint list out of an OpenAPI document, normalising paths to be relative to the trace base. */
function endpointsFromOpenApi(doc: Record<string, unknown>): Endpoint[] {
  if (!isObject(doc.paths)) return [];
  let prefix = '';
  const servers = doc.servers;
  if (Array.isArray(servers) && isObject(servers[0]) && typeof servers[0].url === 'string') {
    prefix = servers[0].url.replace(/^https?:\/\/[^/]+/, '').replace(/\/$/, '');
  }
  const out: Endpoint[] = [];
  for (const [rawPath, item] of Object.entries(doc.paths)) {
    if (!isObject(item)) continue;
    let full = rawPath.startsWith('/api/') ? rawPath : `${prefix}${rawPath}`;
    if (!full.startsWith(BASE_PATH)) full = `${BASE_PATH}${rawPath}`;
    const rel = full.slice(BASE_PATH.length) || '/';
    for (const method of METHODS) {
      const op = item[method];
      if (!isObject(op)) continue;
      const summary = typeof op.summary === 'string' ? op.summary : typeof op.description === 'string' ? op.description : '';
      const extra = typeof op.summary === 'string' && typeof op.description === 'string' && op.description !== op.summary ? ` ${op.description}` : '';
      out.push({ method: method.toUpperCase(), path: rel, summary: `${summary}${extra}`.trim() });
    }
  }
  return out;
}

export interface TryContext {
  integrationId?: string;
  integrationName?: string;
  connectionId?: string;
  modelId?: string;
  recordKey?: string;
}

/** Fills {params} from the current selection. A parameter is identified by the path segment before it. */
function resolvePath(template: string, ctx: TryContext): { path: string; missing?: string } {
  const segs = template.split('/');
  let missing: string | undefined;
  let afterRecords = 0;
  const out = segs.map((seg, i) => {
    const m = /^\{(.+)\}$/.exec(seg) ?? /^:(.+)$/.exec(seg);
    if (!m) return seg;
    const prev = segs[i - 1] ?? '';
    const name = m[1].toLowerCase();
    let value: string | undefined;
    let need = '';
    if (prev === 'integrations') {
      value = ctx.integrationId;
      need = 'an integration';
    } else if (prev === 'connections') {
      value = ctx.connectionId;
      need = 'an integration with a source connection';
    } else if (prev === 'models') {
      value = ctx.modelId;
      need = 'an integration with a destination model';
    } else if (prev === 'records' || afterRecords > 0 || name.includes('key')) {
      if (name.includes('key') || afterRecords > 0) {
        value = ctx.recordKey;
        need = 'a record (use Record trace or a sample key first)';
      } else {
        value = ctx.modelId;
        need = 'an integration with a destination model';
      }
      afterRecords++;
    }
    if (!value) {
      missing = missing ?? need ?? 'a selection';
      return seg;
    }
    return encodeURIComponent(value);
  });
  return { path: out.join('/'), missing };
}

interface TryState {
  loading: boolean;
  status?: number;
  ms?: number;
  body?: unknown;
  error?: string;
}

function EndpointRow({ ep, ctx, origin }: { ep: Endpoint; ctx: TryContext; origin: string }) {
  const resolved = useMemo(() => resolvePath(ep.path, ctx), [ep.path, ctx]);
  const url = `${origin}${BASE_PATH}${resolved.path}`;
  const curl = `curl -s "${url}"`;
  // The result belongs to the path it was fetched from: when the selection changes, the old response is not shown.
  const [result, setResult] = useState<{ path: string; state: TryState } | undefined>(undefined);
  const state = result && result.path === resolved.path ? result.state : undefined;
  const canTry = ep.method === 'GET' && !resolved.missing;

  async function run() {
    const path = resolved.path;
    setResult({ path, state: { loading: true } });
    // A response is stored only while its own request is still the latest one.
    const settle = (next: TryState) => setResult((cur) => (cur && cur.path === path && cur.state.loading ? { path, state: next } : cur));
    const t0 = performance.now();
    try {
      const res = await fetch(`${BASE_PATH}${path}`, { headers: { Accept: 'application/json' } });
      const text = await res.text();
      let body: unknown = text;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        /* keep the raw text */
      }
      settle({ loading: false, status: res.status, ms: Math.round(performance.now() - t0), body });
    } catch (e) {
      settle({ loading: false, error: errorMessage(e) });
    }
  }

  return (
    <li className="tr-ep">
      <div className="tr-ep-head">
        <span className="badge green tr-ep-method">{ep.method}</span>
        <code className="tr-ep-path">
          {BASE_PATH}
          {ep.path}
        </code>
        <span className="spacer" />
        <button
          type="button"
          className="btn sm"
          onClick={() => void run()}
          disabled={!canTry || state?.loading}
          title={resolved.missing ? `Needs ${resolved.missing}` : `GET ${BASE_PATH}${resolved.path}`}
        >
          <Play size={13} aria-hidden="true" /> {state?.loading ? 'Calling…' : 'Try it'}
        </button>
      </div>
      {ep.summary && <p className="muted tr-ep-sum">{ep.summary}</p>}
      <div className="tr-curl">
        <code className="mono">{curl}</code>
        <CopyButton text={curl} label="Copy curl" />
      </div>
      {resolved.missing && <p className="faint tr-ep-note">Try it needs {resolved.missing}; the curl above keeps the placeholder.</p>}
      {state?.error && <ErrorBanner message={`Request failed: ${state.error}`} />}
      {state && !state.loading && state.status !== undefined && (
        <div className="tr-ep-result" aria-live="polite">
          <p className="tr-ep-status">
            <span className={`badge ${state.status < 300 ? 'green' : 'red'}`}>HTTP {state.status}</span>
            <span className="faint">{state.ms} ms</span>
          </p>
          <JsonView value={state.body} label="Response" />
        </div>
      )}
    </li>
  );
}

export function OpenInterface({ ctx }: { ctx: TryContext }) {
  const origin = window.location.origin;
  const openapi = useAsync(() => api.traceOpenApi(), []);
  const fromDoc = useMemo(() => (openapi.data ? endpointsFromOpenApi(openapi.data) : []), [openapi.data]);
  const endpoints = fromDoc.length > 0 ? fromDoc : FALLBACK;
  const lineage = useAsync(
    () => (ctx.integrationId ? api.traceOpenLineage(ctx.integrationId, 5) : Promise.resolve(undefined)),
    [ctx.integrationId],
  );
  const info = openapi.data && isObject(openapi.data.info) ? openapi.data.info : undefined;
  const authCurl = `curl -s "${origin}${BASE_PATH}/integrations" \\\n  -H "Authorization: Bearer $CONFLUX_TRACE_API_KEY"`;

  return (
    <div className="tr-open">
      <section className="card tr-open-intro" aria-labelledby="tr-open-h">
        <div>
          <h2 id="tr-open-h">Open traceability interface</h2>
          <p className="muted">
            A versioned, read-only JSON API over everything this page shows. Other systems can ask where a record came from, how a field is computed
            and whether an integration is healthy, without going through this UI.
          </p>
        </div>
        <div className="tr-base">
          <span className="eyebrow">Base URL</span>
          <div className="tr-curl">
            <code className="mono">
              {origin}
              {BASE_PATH}
            </code>
            <CopyButton text={`${origin}${BASE_PATH}`} />
          </div>
        </div>
        <div className="tr-open-actions">
          <a className="btn" href={`${BASE_PATH}/openapi.json`} download="conflux-trace-openapi.json">
            <Download size={14} aria-hidden="true" /> Download openapi.json
          </a>
          {info && (
            <span className="faint">
              {typeof info.title === 'string' ? info.title : 'OpenAPI'}
              {typeof info.version === 'string' ? ` · version ${info.version}` : ''}
              {typeof openapi.data?.openapi === 'string' ? ` · OpenAPI ${openapi.data.openapi}` : ''}
            </span>
          )}
        </div>
        <div className="tr-auth">
          <KeyRound size={15} aria-hidden="true" />
          <div>
            <p>
              <strong>Authentication is optional.</strong> When the server is started with <code>CONFLUX_TRACE_API_KEY</code>, every route requires the
              header <code>Authorization: Bearer &lt;key&gt;</code> and answers 401 without it. This app's own web server adds the key to the
              requests this page makes, so Try it keeps working here; every other client has to send it.
            </p>
            <div className="tr-curl">
              <code className="mono tr-pre">{authCurl}</code>
              <CopyButton text={authCurl} label="Copy curl" />
            </div>
          </div>
        </div>
      </section>

      <section aria-labelledby="tr-ep-h">
        <div className="tr-sec-head">
          <h2 id="tr-ep-h">Endpoints</h2>
          <span className="muted">
            {ctx.integrationName ? (
              <>
                Try it uses <strong>{ctx.integrationName}</strong>
                {ctx.recordKey ? (
                  <>
                    {' '}
                    and record <span className="mono">{ctx.recordKey}</span>
                  </>
                ) : null}
              </>
            ) : (
              'Select an integration to try the parameterised routes'
            )}
          </span>
        </div>
        {openapi.loading && !openapi.data && <Loading label="Reading openapi.json…" />}
        {openapi.error && (
          <div className="banner warn" role="status">
            openapi.json could not be loaded ({openapi.error}). The list below is the built-in copy of the contract.
          </div>
        )}
        {openapi.data && fromDoc.length === 0 && (
          <div className="banner warn" role="status">
            openapi.json lists no paths. The list below is the built-in copy of the contract.
          </div>
        )}
        <ul className="tr-eps">
          {endpoints.map((ep) => (
            <EndpointRow key={`${ep.method} ${ep.path}`} ep={ep} ctx={ctx} origin={origin} />
          ))}
        </ul>
      </section>

      <section className="card" aria-labelledby="tr-ol-h">
        <div className="tr-sec-head">
          <h2 id="tr-ol-h">OpenLineage</h2>
          <code className="faint">
            GET {BASE_PATH}/integrations/{'{id}'}/openlineage
          </code>
        </div>
        <p className="muted tr-ol-note">
          OpenLineage is an open standard for describing which job read which datasets and wrote which others, so catalogues and lineage tools such as
          Marquez or DataHub can ingest these run events without a custom adapter.
        </p>
        {!ctx.integrationId && <p className="faint">Select an integration to see its run events.</p>}
        {lineage.loading && !lineage.data && ctx.integrationId && <Loading label="Loading run events…" />}
        {lineage.error && <ErrorBanner message={lineage.error} onRetry={() => void lineage.reload()} />}
        {lineage.data &&
          (lineage.data.length === 0 ? (
            <p className="faint">This integration has not run yet, so there are no run events.</p>
          ) : (
            <JsonView value={lineage.data} label={`${lineage.data.length} run events for ${ctx.integrationName ?? 'this integration'}`} maxHeight={420} />
          ))}
      </section>
    </div>
  );
}
