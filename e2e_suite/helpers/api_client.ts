import { APIRequestContext, APIResponse } from '@playwright/test';
import {
  BeliefWeights,
  CreateWorkspacePayload,
  HealthResponse,
  ImportResponse,
  PayoffColumn,
  PayoffMatrix,
  PlaybookJson,
  PreviewPayload,
  RivalOut,
  RivalSnapshotOut,
  SimulationOut,
  SkuApprovePayload,
  SkuOut,
  SkuPatchPayload,
  SkuSnapshot,
  SyncResponse,
  TrajectoryPoint,
  WhatIfPayload,
  WorkspaceDetail,
  WorkspaceSummary,
} from './types';

export const API_BASE_URL = process.env.E2E_API_URL || 'http://127.0.0.1:8000';
export const UI_BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:3000';

export const SEEDED_SLUGS = [
  'apex-vitality-supplements',
  'roastcraft-coffee-co',
  'luma-botanicals-skincare',
  'pawpure-pet-nutrition',
] as const;

export function getSim(sku: SkuOut): SimulationOut {
  const sim = sku.latest_simulation ?? sku.simulation;
  if (!sim) {
    throw new Error(`SKU ${sku.sku} (id=${sku.id}) has no latest_simulation/simulation payload`);
  }
  return sim;
}

export function getBeliefWeights(rival: RivalOut): BeliefWeights {
  const weights = rival.belief_weights ?? rival.belief_weights_json;
  if (!weights) {
    throw new Error(`Rival ${rival.name} (id=${rival.id}) has no belief_weights`);
  }
  return weights;
}

export function getRivalOffers(sku: SkuOut): RivalSnapshotOut[] {
  return sku.rival_offers ?? sku.matched_rivals ?? [];
}

export function getTrajectoryArray(sim: SimulationOut): TrajectoryPoint[] {
  if (Array.isArray(sim.trajectories)) {
    return sim.trajectories;
  }
  if (sim.trajectories && typeof sim.trajectories === 'object') {
    // Handle keyed dictionary of strategy -> array of rounds or { rounds: [...] }
    const rec = sim.trajectories as Record<string, unknown>;
    if (Array.isArray(rec.rounds)) {
      return rec.rounds as TrajectoryPoint[];
    }
    const arrays = Object.values(rec).filter((v) => Array.isArray(v)) as TrajectoryPoint[][];
    if (arrays.length > 0) {
      return arrays[0];
    }
  }
  return [];
}

export function getPayoffColumn(
  matrix: PayoffMatrix,
  key: 'match_discount' | 'hold' | 'agent_equilibrium'
): PayoffColumn {
  const col = matrix[key];
  if (col && typeof col === 'object') {
    return col as PayoffColumn;
  }
  throw new Error(`Payoff matrix missing expected column "${key}"`);
}

export function getStrategyColumn(
  matrix: PayoffMatrix,
  strategyKey: string
): PayoffColumn {
  const all = matrix.all_strategies;
  if (!all) {
    throw new Error(`Payoff matrix missing all_strategies when looking up "${strategyKey}"`);
  }
  const normalizedTarget = strategyKey.toLowerCase().replace(/[^a-z0-9]+/g, '_');

  if (Array.isArray(all)) {
    const found = all.find((col) => {
      if (!col || typeof col !== 'object') return false;
      const strat = typeof col.strategy === 'string'
        ? col.strategy.toLowerCase().replace(/[^a-z0-9]+/g, '_')
        : '';
      const label = typeof col.label === 'string'
        ? col.label.toLowerCase().replace(/[^a-z0-9]+/g, '_')
        : '';
      return strat === normalizedTarget || label === normalizedTarget;
    });
    if (found) {
      return found;
    }
    throw new Error(
      `Payoff matrix all_strategies array missing "${strategyKey}": ${JSON.stringify(all)}`
    );
  }

  if (typeof all === 'object') {
    const dict = all as Record<string, PayoffColumn>;
    if (dict[strategyKey] && typeof dict[strategyKey] === 'object') {
      return dict[strategyKey];
    }
    const matchingKey = Object.keys(dict).find(
      (k) => k.toLowerCase().replace(/[^a-z0-9]+/g, '_') === normalizedTarget
    );
    if (matchingKey && dict[matchingKey] && typeof dict[matchingKey] === 'object') {
      return dict[matchingKey];
    }
    throw new Error(
      `Payoff matrix all_strategies dictionary missing "${strategyKey}": keys=${Object.keys(dict).join(', ')}`
    );
  }

  throw new Error(`Unexpected all_strategies shape in payoff_matrix: ${typeof all}`);
}

export function extractColumnProfit(col: PayoffColumn): number {
  const val = col.projected_30d_profit ?? col.profit;
  if (typeof val !== 'number' || Number.isNaN(val)) {
    throw new Error(`Payoff column missing numeric projected_30d_profit/profit: ${JSON.stringify(col)}`);
  }
  return val;
}

export function extractColumnPrice(col: PayoffColumn): number {
  const val = col.recommended_price ?? col.price;
  if (typeof val !== 'number' || Number.isNaN(val)) {
    throw new Error(`Payoff column missing numeric recommended_price/price: ${JSON.stringify(col)}`);
  }
  return val;
}

export class EquilibraApiClient {
  constructor(
    private readonly request: APIRequestContext,
    public readonly baseUrl: string = API_BASE_URL
  ) {}

  private url(path: string): string {
    return `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
  }

  async health(): Promise<HealthResponse> {
    const res = await this.request.get(this.url('/api/health'));
    if (!res.ok()) {
      throw new Error(`GET /api/health failed: ${res.status()} ${await res.text()}`);
    }
    return (await res.json()) as HealthResponse;
  }

  async listWorkspaces(): Promise<WorkspaceSummary[]> {
    const res = await this.request.get(this.url('/api/workspaces'));
    if (!res.ok()) {
      throw new Error(`GET /api/workspaces failed: ${res.status()} ${await res.text()}`);
    }
    const data = await res.json();
    return Array.isArray(data) ? (data as WorkspaceSummary[]) : ((data.workspaces ?? []) as WorkspaceSummary[]);
  }

  async getWorkspaceRaw(idOrSlug: number | string): Promise<APIResponse> {
    return this.request.get(this.url(`/api/workspaces/${idOrSlug}`));
  }

  async getWorkspace(idOrSlug: number | string): Promise<WorkspaceDetail> {
    const res = await this.getWorkspaceRaw(idOrSlug);
    if (!res.ok()) {
      throw new Error(`GET /api/workspaces/${idOrSlug} failed: ${res.status()} ${await res.text()}`);
    }
    return (await res.json()) as WorkspaceDetail;
  }

  async createWorkspaceRaw(payload: CreateWorkspacePayload | Record<string, unknown>): Promise<APIResponse> {
    return this.request.post(this.url('/api/workspaces'), {
      data: payload,
    });
  }

  async createWorkspace(payload: CreateWorkspacePayload): Promise<WorkspaceDetail> {
    const res = await this.createWorkspaceRaw(payload);
    if (res.status() !== 201 && res.status() !== 200) {
      throw new Error(`POST /api/workspaces failed: ${res.status()} ${await res.text()}`);
    }
    return (await res.json()) as WorkspaceDetail;
  }

  async importSkusCsvRaw(
    workspaceId: number,
    filename: string,
    csvContent: string | Buffer
  ): Promise<APIResponse> {
    return this.request.post(this.url(`/api/workspaces/${workspaceId}/skus/import`), {
      multipart: {
        file: {
          name: filename,
          mimeType: 'text/csv',
          buffer: typeof csvContent === 'string' ? Buffer.from(csvContent, 'utf-8') : csvContent,
        },
      },
    });
  }

  async importSkusJsonRaw(
    workspaceId: number,
    body: { format?: string; content?: string; items?: unknown[] } | Record<string, unknown>
  ): Promise<APIResponse> {
    return this.request.post(this.url(`/api/workspaces/${workspaceId}/skus/import`), {
      data: body,
    });
  }

  async importSkusJson(
    workspaceId: number,
    items: CreateWorkspacePayload['skus']
  ): Promise<ImportResponse> {
    const res = await this.importSkusJsonRaw(workspaceId, { format: 'json', items });
    if (!res.ok()) {
      throw new Error(`POST /api/workspaces/${workspaceId}/skus/import failed: ${res.status()} ${await res.text()}`);
    }
    return (await res.json()) as ImportResponse;
  }

  async patchSkuRaw(skuId: number, payload: SkuPatchPayload | Record<string, unknown>): Promise<APIResponse> {
    return this.request.patch(this.url(`/api/skus/${skuId}`), {
      data: payload,
    });
  }

  async patchSku(skuId: number, payload: SkuPatchPayload): Promise<SkuOut & { kpis?: unknown }> {
    const res = await this.patchSkuRaw(skuId, payload);
    if (!res.ok()) {
      throw new Error(`PATCH /api/skus/${skuId} failed: ${res.status()} ${await res.text()}`);
    }
    return (await res.json()) as SkuOut & { kpis?: unknown };
  }

  async approveSkuRaw(skuId: number, payload: SkuApprovePayload | Record<string, unknown>): Promise<APIResponse> {
    return this.request.post(this.url(`/api/skus/${skuId}/approve`), {
      data: payload,
    });
  }

  async approveSku(skuId: number, payload: SkuApprovePayload): Promise<SkuOut & { kpis?: unknown }> {
    const res = await this.approveSkuRaw(skuId, payload);
    if (!res.ok()) {
      throw new Error(`POST /api/skus/${skuId}/approve failed: ${res.status()} ${await res.text()}`);
    }
    return (await res.json()) as SkuOut & { kpis?: unknown };
  }

  async syncRivalsRaw(workspaceId: number, payload?: Record<string, unknown>): Promise<APIResponse> {
    return this.request.post(this.url(`/api/workspaces/${workspaceId}/rivals/sync`), {
      data: payload ?? {},
    });
  }

  async syncRivals(workspaceId: number, payload?: Record<string, unknown>): Promise<SyncResponse> {
    const res = await this.syncRivalsRaw(workspaceId, payload);
    if (!res.ok()) {
      throw new Error(`POST /api/workspaces/${workspaceId}/rivals/sync failed: ${res.status()} ${await res.text()}`);
    }
    return (await res.json()) as SyncResponse;
  }

  async simulateWorkspaceRaw(
    workspaceId: number,
    payload?: { what_if_discount_pct?: number; rounds?: number }
  ): Promise<APIResponse> {
    return this.request.post(this.url(`/api/workspaces/${workspaceId}/simulate`), {
      data: payload ?? {},
    });
  }

  async simulateWorkspace(
    workspaceId: number,
    payload?: { what_if_discount_pct?: number; rounds?: number }
  ): Promise<WorkspaceDetail> {
    const res = await this.simulateWorkspaceRaw(workspaceId, payload);
    if (!res.ok()) {
      throw new Error(`POST /api/workspaces/${workspaceId}/simulate failed: ${res.status()} ${await res.text()}`);
    }
    return (await res.json()) as WorkspaceDetail;
  }

  async whatIfSkuRaw(skuId: number, payload: WhatIfPayload | Record<string, unknown>): Promise<APIResponse> {
    return this.request.post(this.url(`/api/skus/${skuId}/what-if`), {
      data: payload,
    });
  }

  async whatIfSku(skuId: number, payload: WhatIfPayload): Promise<SimulationOut> {
    const res = await this.whatIfSkuRaw(skuId, payload);
    if (!res.ok()) {
      throw new Error(`POST /api/skus/${skuId}/what-if failed: ${res.status()} ${await res.text()}`);
    }
    return (await res.json()) as SimulationOut;
  }

  async exportPlaybookRaw(
    workspaceId: number,
    format: string = 'csv',
    scope: string = 'all'
  ): Promise<APIResponse> {
    return this.request.get(
      this.url(`/api/workspaces/${workspaceId}/playbook?format=${encodeURIComponent(format)}&scope=${encodeURIComponent(scope)}`)
    );
  }

  async exportPlaybookCsv(workspaceId: number, scope: 'all' | 'approved' = 'all'): Promise<{
    text: string;
    contentDisposition: string;
  }> {
    const res = await this.exportPlaybookRaw(workspaceId, 'csv', scope);
    if (!res.ok()) {
      throw new Error(`GET /api/workspaces/${workspaceId}/playbook CSV failed: ${res.status()} ${await res.text()}`);
    }
    return {
      text: await res.text(),
      contentDisposition: res.headers()['content-disposition'] || '',
    };
  }

  async exportPlaybookJson(workspaceId: number, scope: 'all' | 'approved' = 'all'): Promise<PlaybookJson> {
    const res = await this.exportPlaybookRaw(workspaceId, 'json', scope);
    if (!res.ok()) {
      throw new Error(`GET /api/workspaces/${workspaceId}/playbook JSON failed: ${res.status()} ${await res.text()}`);
    }
    return (await res.json()) as PlaybookJson;
  }

  async getPreviewRaw(slug: string): Promise<APIResponse> {
    return this.request.get(this.url(`/api/preview/${encodeURIComponent(slug)}`));
  }

  async getPreview(slug: string): Promise<PreviewPayload> {
    const res = await this.getPreviewRaw(slug);
    if (!res.ok()) {
      throw new Error(`GET /api/preview/${slug} failed: ${res.status()} ${await res.text()}`);
    }
    return (await res.json()) as PreviewPayload;
  }

  async sendRawRequest(
    method: 'POST' | 'PATCH',
    path: string,
    rawBody: string,
    headers: Record<string, string> = { 'Content-Type': 'application/json' }
  ): Promise<APIResponse> {
    if (method === 'POST') {
      return this.request.post(this.url(path), { data: rawBody, headers });
    }
    return this.request.patch(this.url(path), { data: rawBody, headers });
  }
}

export async function createIsolatedWorkspace(
  api: EquilibraApiClient,
  options?: Partial<CreateWorkspacePayload> & { tag?: string }
): Promise<WorkspaceDetail> {
  const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const tag = options?.tag ?? 'E2E';
  const payload: CreateWorkspacePayload = {
    name: options?.name ?? `${tag} Brand ${unique}`,
    vertical: options?.vertical ?? 'Supplements',
    store_url: options?.store_url ?? 'https://e2e-isolated-brand.example.com',
    currency: options?.currency ?? 'USD',
    monthly_market_volume: options?.monthly_market_volume ?? 2500,
    price_sensitive_share: options?.price_sensitive_share ?? 0.62,
    skus: options?.skus ?? [
      {
        sku: `ISO-${unique.slice(-5)}-A`.toUpperCase(),
        title: 'Isolated Creatine Monohydrate',
        variant_title: '500g',
        price: 45.0,
        compare_at_price: 52.0,
        cogs: 15.0,
        min_margin_floor: 0.35,
        monthly_baseline_units: 200,
        bundle_name: 'Free Travel Scoop',
        bundle_cost: 2.0,
        bundle_perceived_value: 10.0,
      },
    ],
    rivals: options?.rivals ?? [],
  };
  return api.createWorkspace(payload);
}

export function snapshotSku(sku: SkuOut): SkuSnapshot {
  return {
    id: sku.id,
    sku: sku.sku,
    cogs: sku.cogs,
    min_margin_floor: sku.min_margin_floor,
    price: sku.price,
    bundle_name: sku.bundle_name ?? null,
    bundle_cost: sku.bundle_cost ?? 0,
    bundle_perceived_value: sku.bundle_perceived_value ?? 0,
    monthly_baseline_units: sku.monthly_baseline_units ?? 180,
    approval_status: sku.approval_status,
    approved_price: sku.approved_price ?? null,
    approved_strategy: sku.approved_strategy ?? null,
  };
}

export async function restoreSku(
  api: EquilibraApiClient,
  workspaceId: number,
  snap: SkuSnapshot
): Promise<void> {
  await api.patchSku(snap.id, {
    cogs: snap.cogs,
    min_margin_floor: snap.min_margin_floor,
    price: snap.price,
    bundle_name: snap.bundle_name,
    bundle_cost: snap.bundle_cost,
    bundle_perceived_value: snap.bundle_perceived_value,
    monthly_baseline_units: snap.monthly_baseline_units,
  });
  await api.approveSku(snap.id, {
    status: snap.approval_status,
    ...(snap.approved_price != null ? { approved_price: snap.approved_price } : {}),
    ...(snap.approved_strategy != null ? { approved_strategy: snap.approved_strategy } : {}),
  });
  await api.simulateWorkspace(workspaceId, { what_if_discount_pct: 0.0 });
}
