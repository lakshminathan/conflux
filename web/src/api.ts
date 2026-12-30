import { useEffect, useRef } from 'react';
import type {
  Connection,
  ConnectorKind,
  ConnectorSpec,
  DataModel,
  Overview,
  Pipeline,
  PipelineDraft,
  PipelineRun,
  PreviewRequest,
  PreviewResult,
  RecordsPage,
  SampleResult,
  ServerEvent,
  Shipment,
  ShipmentDetail,
  TestResult,
  ValidationIssue,
  Alert,
  AlertChannel,
  AlertChannelDraft,
  AlertSummary,
  Check,
  CheckDraft,
  CheckResult,
  ConnectionTrace,
  IntegrationTrace,
  IntegrationTraceDetail,
  ModelTrace,
  RecordTrace,
  Asset,
  DomainConfig,
  Row,
  Site,
  SiteDetail,
} from '@conflux/shared';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: unknown = undefined;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    /* non-JSON error body */
  }
  if (!res.ok) {
    const msg = (data as { error?: string } | undefined)?.error ?? (text || res.statusText);
    throw new ApiError(res.status, msg);
  }
  return data as T;
}

type ModelInput = Pick<DataModel, 'name' | 'description' | 'primaryKey' | 'fields'>;

export const api = {
  overview: () => request<Overview>('GET', '/overview'),

  connectors: () => request<ConnectorSpec[]>('GET', '/connectors'),
  connections: () => request<Connection[]>('GET', '/connections'),
  connection: (id: string) => request<Connection>('GET', `/connections/${id}`),
  createConnection: (b: { name: string; kind: ConnectorKind; description?: string; config: Record<string, unknown> }) =>
    request<Connection>('POST', '/connections', b),
  updateConnection: (id: string, b: { name: string; description?: string; config: Record<string, unknown> }) =>
    request<Connection>('PUT', `/connections/${id}`, b),
  deleteConnection: (id: string) => request<{ ok: true }>('DELETE', `/connections/${id}`),
  testConnection: (b: { kind: ConnectorKind; config: Record<string, unknown>; id?: string }) =>
    request<TestResult>('POST', '/connections/test', b),
  sampleConnection: (id: string, options: Record<string, unknown>, limit = 20) =>
    request<SampleResult>('POST', `/connections/${id}/sample`, { options, limit }),

  models: () => request<DataModel[]>('GET', '/models'),
  model: (id: string) => request<DataModel>('GET', `/models/${id}`),
  createModel: (b: ModelInput) => request<DataModel>('POST', '/models', b),
  updateModel: (id: string, b: ModelInput) => request<DataModel>('PUT', `/models/${id}`, b),
  deleteModel: (id: string) => request<{ ok: true }>('DELETE', `/models/${id}`),
  records: (id: string, p: { limit?: number; offset?: number; q?: string } = {}) => {
    const qs = new URLSearchParams();
    if (p.limit != null) qs.set('limit', String(p.limit));
    if (p.offset != null) qs.set('offset', String(p.offset));
    if (p.q) qs.set('q', p.q);
    return request<RecordsPage>('GET', `/models/${id}/records?${qs}`);
  },
  clearRecords: (id: string) => request<{ ok: true }>('DELETE', `/models/${id}/records`),

  pipelines: () => request<Pipeline[]>('GET', '/pipelines'),
  pipeline: (id: string) => request<Pipeline>('GET', `/pipelines/${id}`),
  createPipeline: (d: PipelineDraft) => request<Pipeline>('POST', '/pipelines', d),
  updatePipeline: (id: string, d: PipelineDraft) => request<Pipeline>('PUT', `/pipelines/${id}`, d),
  deletePipeline: (id: string) => request<{ ok: true }>('DELETE', `/pipelines/${id}`),
  validatePipeline: (d: PipelineDraft) => request<ValidationIssue[]>('POST', '/pipelines/validate', d),
  previewPipeline: (r: PreviewRequest) => request<PreviewResult>('POST', '/pipelines/preview', r),
  runPipeline: (id: string) => request<PipelineRun>('POST', `/pipelines/${id}/run`),
  runs: (id: string, limit = 20) => request<PipelineRun[]>('GET', `/pipelines/${id}/runs?limit=${limit}`),

  shipments: (modelId?: string) =>
    request<Shipment[]>('GET', `/tracking/shipments${modelId ? `?modelId=${encodeURIComponent(modelId)}` : ''}`),
  shipment: (modelId: string, recordKey: string) =>
    request<ShipmentDetail>('GET', `/tracking/shipments/${encodeURIComponent(modelId)}/${encodeURIComponent(recordKey)}`),

  // traceability (open interface, /api/trace/v1)
  traceIntegrations: () => request<IntegrationTrace[]>('GET', '/trace/v1/integrations'),
  traceIntegration: (id: string) => request<IntegrationTraceDetail>('GET', `/trace/v1/integrations/${encodeURIComponent(id)}`),
  traceOpenLineage: (id: string, limit = 10) => request<unknown[]>('GET', `/trace/v1/integrations/${encodeURIComponent(id)}/openlineage?limit=${limit}`),
  traceConnection: (id: string) => request<ConnectionTrace>('GET', `/trace/v1/connections/${encodeURIComponent(id)}`),
  traceModel: (id: string) => request<ModelTrace>('GET', `/trace/v1/models/${encodeURIComponent(id)}`),
  traceRecord: (modelId: string, key: string) =>
    request<RecordTrace>('GET', `/trace/v1/records/${encodeURIComponent(modelId)}/${encodeURIComponent(key)}`),
  traceOpenApi: () => request<Record<string, unknown>>('GET', '/trace/v1/openapi.json'),

  // checks, alerts, channels
  checks: () => request<Check[]>('GET', '/checks'),
  createCheck: (d: CheckDraft) => request<Check>('POST', '/checks', d),
  updateCheck: (id: string, d: CheckDraft) => request<Check>('PUT', `/checks/${id}`, d),
  deleteCheck: (id: string) => request<{ ok: true }>('DELETE', `/checks/${id}`),
  evaluateCheck: (d: CheckDraft) => request<CheckResult[]>('POST', '/checks/evaluate', d),
  runCheck: (id: string) => request<CheckResult[]>('POST', `/checks/${id}/run`),
  alerts: (status?: 'open' | 'acknowledged' | 'resolved' | 'active', limit = 200) =>
    request<Alert[]>('GET', `/alerts?limit=${limit}${status ? `&status=${status}` : ''}`),
  alertSummary: () => request<AlertSummary>('GET', '/alerts/summary'),
  acknowledgeAlert: (id: string) => request<Alert>('POST', `/alerts/${id}/acknowledge`),
  resolveAlert: (id: string) => request<Alert>('POST', `/alerts/${id}/resolve`),
  channels: () => request<AlertChannel[]>('GET', '/channels'),
  createChannel: (d: AlertChannelDraft) => request<AlertChannel>('POST', '/channels', d),
  updateChannel: (id: string, d: AlertChannelDraft) => request<AlertChannel>('PUT', `/channels/${id}`, d),
  deleteChannel: (id: string) => request<{ ok: true }>('DELETE', `/channels/${id}`),
  testChannel: (id: string) => request<{ ok: boolean; message: string }>('POST', `/channels/${id}/test`),

  // domain configuration, 3D assets, places
  domain: () => request<DomainConfig>('GET', '/domain'),
  saveDomain: (d: DomainConfig) => request<DomainConfig>('PUT', '/domain', d),
  resetDomain: () => request<DomainConfig>('POST', '/domain/reset'),
  assets: () => request<Asset[]>('GET', '/assets'),
  uploadAsset: async (file: File, name: string): Promise<Asset> => {
    const qs = new URLSearchParams({ name, fileName: file.name });
    const res = await fetch(`/api/assets?${qs}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
    const data = (await res.json().catch(() => undefined)) as (Asset & { error?: string }) | undefined;
    if (!res.ok || !data) throw new ApiError(res.status, data?.error ?? res.statusText);
    return data;
  },
  renameAsset: (id: string, name: string) => request<Asset>('PUT', `/assets/${id}`, { name }),
  deleteAsset: (id: string) => request<{ ok: true }>('DELETE', `/assets/${id}`),
  sites: (modelId?: string) => request<Site[]>('GET', `/tracking/sites${modelId ? `?modelId=${encodeURIComponent(modelId)}` : ''}`),
  site: (modelId: string, recordKey: string) =>
    request<SiteDetail>('GET', `/tracking/sites/${encodeURIComponent(modelId)}/${encodeURIComponent(recordKey)}`),
  upsertRecord: (modelId: string, data: Row) => request<{ key: string }>('POST', `/models/${modelId}/records`, { data }),
  deleteRecord: (modelId: string, recordKey: string) =>
    request<{ ok: true }>('DELETE', `/models/${modelId}/records/${encodeURIComponent(recordKey)}`),

  resetDemo: () => request<{ ok: true }>('POST', '/demo/reset'),
};

/** Subscribe to the server event stream for the lifetime of the component. Reconnects automatically. */
export function useServerEvents(handler: (e: ServerEvent) => void): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const es = new EventSource('/api/events');
    es.onmessage = (m) => {
      try {
        ref.current(JSON.parse(m.data) as ServerEvent);
      } catch {
        /* ignore malformed frame */
      }
    };
    return () => es.close();
  }, []);
}
