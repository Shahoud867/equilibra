import type {
  ApiValidationErrorItem,
  HealthResponse,
  PlaybookScope,
  PreviewResponse,
  RivalSyncRequest,
  RivalSyncResponse,
  SimulationOut,
  SKUActionResponse,
  SKUApproveRequest,
  SKUCreate,
  SKUImportRequest,
  SKUImportResponse,
  SKUUpdate,
  WhatIfRequest,
  WorkspaceCreate,
  WorkspaceDetailResponse,
  WorkspaceSimulateRequest,
  WorkspaceSummary,
} from "./types";

export class ApiError extends Error {
  status: number;
  detail: unknown;

  constructor(status: number, message: string, detail?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
  }
}

export function getApiBaseUrl(): string {
  if (typeof window !== "undefined") {
    return "/api";
  }
  const backendUrl = (process.env.BACKEND_URL || "http://127.0.0.1:8000").replace(
    /\/+$/,
    ""
  );
  return `${backendUrl}/api`;
}

export function formatApiErrorDetail(detail: unknown, fallback: string): string {
  if (typeof detail === "string" && detail.trim()) {
    return detail;
  }
  if (Array.isArray(detail)) {
    const messages = detail
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object") {
          const err = item as Partial<ApiValidationErrorItem>;
          const loc = Array.isArray(err.loc)
            ? err.loc
                .filter((segment) => segment !== "body")
                .map(String)
                .join(".")
            : "";
          const msg = err.msg || "Invalid value";
          return loc ? `${loc}: ${msg}` : msg;
        }
        return null;
      })
      .filter((m): m is string => Boolean(m));
    if (messages.length > 0) {
      return messages.join(" | ");
    }
  }
  if (detail && typeof detail === "object" && "message" in detail) {
    const msg = (detail as { message?: unknown }).message;
    if (typeof msg === "string" && msg.trim()) return msg;
  }
  return fallback;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const url = `${getApiBaseUrl()}${path.startsWith("/") ? path : `/${path}`}`;
  const headers = new Headers(init?.headers);
  if (!headers.has("Accept")) {
    headers.set("Accept", "application/json");
  }
  if (typeof init?.body === "string" && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers,
      cache: "no-store",
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    throw new ApiError(
      0,
      "Unable to reach Equilibra API server. Verify the backend is running on http://127.0.0.1:8000."
    );
  }

  const contentType = response.headers.get("content-type") || "";
  const isJson = contentType.includes("application/json");

  if (!response.ok) {
    let payload: unknown = null;
    try {
      payload = isJson ? await response.json() : await response.text();
    } catch {
      payload = null;
    }
    const detail =
      payload && typeof payload === "object" && "detail" in payload
        ? (payload as { detail: unknown }).detail
        : payload;
    const message = formatApiErrorDetail(
      detail,
      `Request failed (${response.status} ${response.statusText})`
    );
    throw new ApiError(response.status, message, detail);
  }

  if (!isJson) {
    return (await response.text()) as unknown as T;
  }
  return (await response.json()) as T;
}

// --- Client-Side Input Hygiene Helpers ---

export function toOptionalTrimmed(
  value: string | null | undefined
): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function assertFiniteNumber(value: number, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${label} must be a finite number.`);
  }
  return value;
}

export function sanitizeSkuCreate(sku: SKUCreate): SKUCreate {
  const price = assertFiniteNumber(sku.price, `SKU ${sku.sku} price`);
  const cogs = assertFiniteNumber(sku.cogs, `SKU ${sku.sku} COGS`);
  if (price <= 0) {
    throw new Error(`SKU ${sku.sku}: price must be greater than 0.`);
  }
  if (cogs < 0) {
    throw new Error(`SKU ${sku.sku}: COGS cannot be negative.`);
  }
  const floor =
    sku.min_margin_floor !== undefined
      ? assertFiniteNumber(sku.min_margin_floor, `SKU ${sku.sku} margin floor`)
      : 0.35;
  if (floor < 0 || floor >= 1) {
    throw new Error(
      `SKU ${sku.sku}: min_margin_floor must be between 0% and 99.9%.`
    );
  }

  let compareAt: number | null = null;
  if (
    sku.compare_at_price !== null &&
    sku.compare_at_price !== undefined &&
    Number.isFinite(sku.compare_at_price) &&
    sku.compare_at_price > 0
  ) {
    compareAt = sku.compare_at_price;
  }

  return {
    sku: sku.sku.trim(),
    title: sku.title.trim(),
    variant_title: toOptionalTrimmed(sku.variant_title) ?? "Default",
    price,
    compare_at_price: compareAt,
    cogs,
    min_margin_floor: floor,
    monthly_baseline_units:
      sku.monthly_baseline_units !== undefined &&
      Number.isFinite(sku.monthly_baseline_units)
        ? Math.max(0, Math.round(sku.monthly_baseline_units))
        : 180,
    bundle_name: toOptionalTrimmed(sku.bundle_name),
    bundle_cost:
      sku.bundle_cost !== undefined && Number.isFinite(sku.bundle_cost)
        ? Math.max(0, sku.bundle_cost)
        : 0,
    bundle_perceived_value:
      sku.bundle_perceived_value !== undefined &&
      Number.isFinite(sku.bundle_perceived_value)
        ? Math.max(0, sku.bundle_perceived_value)
        : 0,
  };
}

export function sanitizeSkuUpdate(patch: SKUUpdate): SKUUpdate {
  const clean: SKUUpdate = {};
  if (patch.title !== undefined) {
    clean.title = toOptionalTrimmed(patch.title);
  }
  if (patch.variant_title !== undefined) {
    clean.variant_title = toOptionalTrimmed(patch.variant_title);
  }
  if (patch.price !== undefined && patch.price !== null) {
    clean.price = assertFiniteNumber(patch.price, "Price");
  }
  if (patch.compare_at_price !== undefined) {
    clean.compare_at_price =
      patch.compare_at_price !== null &&
      Number.isFinite(patch.compare_at_price) &&
      patch.compare_at_price > 0
        ? patch.compare_at_price
        : null;
  }
  if (patch.cogs !== undefined && patch.cogs !== null) {
    clean.cogs = assertFiniteNumber(patch.cogs, "COGS");
  }
  if (
    patch.min_margin_floor !== undefined &&
    patch.min_margin_floor !== null
  ) {
    clean.min_margin_floor = assertFiniteNumber(
      patch.min_margin_floor,
      "Minimum margin floor"
    );
  }
  if (
    patch.monthly_baseline_units !== undefined &&
    patch.monthly_baseline_units !== null
  ) {
    clean.monthly_baseline_units = Math.max(
      0,
      Math.round(
        assertFiniteNumber(patch.monthly_baseline_units, "Monthly baseline units")
      )
    );
  }
  if (patch.bundle_name !== undefined) {
    clean.bundle_name = toOptionalTrimmed(patch.bundle_name);
  }
  if (patch.bundle_cost !== undefined && patch.bundle_cost !== null) {
    clean.bundle_cost = Math.max(
      0,
      assertFiniteNumber(patch.bundle_cost, "Bundle cost")
    );
  }
  if (
    patch.bundle_perceived_value !== undefined &&
    patch.bundle_perceived_value !== null
  ) {
    clean.bundle_perceived_value = Math.max(
      0,
      assertFiniteNumber(patch.bundle_perceived_value, "Bundle perceived value")
    );
  }
  return clean;
}

export function sanitizeWorkspaceCreate(
  payload: WorkspaceCreate
): WorkspaceCreate {
  const name = payload.name.trim();
  const vertical = payload.vertical.trim();
  if (!name) throw new Error("Brand name is required.");
  if (!vertical) throw new Error("Vertical is required.");

  const slug = toOptionalTrimmed(payload.slug);
  const storeUrl = toOptionalTrimmed(payload.store_url);
  const currency = toOptionalTrimmed(payload.currency) ?? "USD";

  const share =
    payload.price_sensitive_share !== undefined
      ? assertFiniteNumber(
          payload.price_sensitive_share,
          "Price-sensitive share"
        )
      : 0.62;
  if (share < 0 || share > 1) {
    throw new Error("Price-sensitive share must be between 0% and 100%.");
  }

  return {
    name,
    ...(slug ? { slug } : {}),
    vertical,
    store_url: storeUrl,
    currency: currency.toUpperCase(),
    monthly_market_volume:
      payload.monthly_market_volume !== undefined &&
      Number.isFinite(payload.monthly_market_volume) &&
      payload.monthly_market_volume > 0
        ? Math.round(payload.monthly_market_volume)
        : 2500,
    price_sensitive_share: share,
    skus: (payload.skus ?? []).map(sanitizeSkuCreate),
    rivals: (payload.rivals ?? [])
      .filter((r) => r.name.trim() && r.store_url.trim())
      .map((r) => ({
        name: r.name.trim(),
        store_url: r.store_url.trim(),
        profile_type: r.profile_type ?? null,
      })),
  };
}

// --- Typed API Endpoints ---

export function getHealth(): Promise<HealthResponse> {
  return requestJson<HealthResponse>("/health");
}

export function listWorkspaces(): Promise<WorkspaceSummary[]> {
  return requestJson<WorkspaceSummary[]>("/workspaces");
}

export function getWorkspace(
  idOrSlug: number | string
): Promise<WorkspaceDetailResponse> {
  return requestJson<WorkspaceDetailResponse>(
    `/workspaces/${encodeURIComponent(String(idOrSlug))}`
  );
}

export function createWorkspace(
  payload: WorkspaceCreate
): Promise<WorkspaceDetailResponse> {
  const sanitized = sanitizeWorkspaceCreate(payload);
  return requestJson<WorkspaceDetailResponse>("/workspaces", {
    method: "POST",
    body: JSON.stringify(sanitized),
  });
}

export function importSkus(
  workspaceId: number,
  payload: SKUImportRequest
): Promise<SKUImportResponse> {
  return requestJson<SKUImportResponse>(`/workspaces/${workspaceId}/skus/import`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function importSkusFile(
  workspaceId: number,
  file: File
): Promise<SKUImportResponse> {
  const content = await file.text();
  const isJson =
    file.name.toLowerCase().endsWith(".json") ||
    content.trimStart().startsWith("[") ||
    content.trimStart().startsWith("{");
  return importSkus(workspaceId, {
    format: isJson ? "json" : "csv",
    content,
  });
}

export function updateSku(
  skuId: number,
  payload: SKUUpdate
): Promise<SKUActionResponse> {
  const sanitized = sanitizeSkuUpdate(payload);
  return requestJson<SKUActionResponse>(`/skus/${skuId}`, {
    method: "PATCH",
    body: JSON.stringify(sanitized),
  });
}

export function approveSku(
  skuId: number,
  payload: SKUApproveRequest
): Promise<SKUActionResponse> {
  return requestJson<SKUActionResponse>(`/skus/${skuId}/approve`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function syncRivals(
  workspaceId: number,
  payload?: RivalSyncRequest
): Promise<RivalSyncResponse> {
  return requestJson<RivalSyncResponse>(
    `/workspaces/${workspaceId}/rivals/sync`,
    {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    }
  );
}

export function simulateWorkspace(
  workspaceId: number,
  payload?: WorkspaceSimulateRequest
): Promise<WorkspaceDetailResponse> {
  return requestJson<WorkspaceDetailResponse>(
    `/workspaces/${workspaceId}/simulate`,
    {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    }
  );
}

export function runSkuWhatIf(
  skuId: number,
  payload: WhatIfRequest,
  signal?: AbortSignal
): Promise<SimulationOut> {
  return requestJson<SimulationOut>(`/skus/${skuId}/what-if`, {
    method: "POST",
    body: JSON.stringify(payload),
    signal,
  });
}

export async function downloadPlaybook(
  workspaceId: number,
  format: "csv" | "json",
  scope: PlaybookScope = "all"
): Promise<string> {
  const url = `${getApiBaseUrl()}/workspaces/${workspaceId}/playbook?format=${format}&scope=${scope}`;
  const response = await fetch(url, {
    method: "GET",
    cache: "no-store",
  });

  if (!response.ok) {
    let detail: unknown = null;
    try {
      detail = await response.json();
    } catch {
      detail = await response.text().catch(() => null);
    }
    throw new ApiError(
      response.status,
      formatApiErrorDetail(
        detail && typeof detail === "object" && "detail" in detail
          ? (detail as { detail: unknown }).detail
          : detail,
        `Playbook export failed (${response.status})`
      ),
      detail
    );
  }

  const blob = await response.blob();
  const disposition = response.headers.get("content-disposition") || "";
  const filenameMatch = /filename\*?=(?:UTF-8'')?["']?([^"';\n]+)["']?/i.exec(
    disposition
  );
  const filename =
    filenameMatch?.[1] || `equilibra-playbook-${workspaceId}.${format}`;

  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  } finally {
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
  return filename;
}

export function getPreview(slug: string): Promise<PreviewResponse> {
  return requestJson<PreviewResponse>(
    `/preview/${encodeURIComponent(slug)}`
  );
}
