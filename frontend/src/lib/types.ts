// Strict TypeScript contracts mirroring backend/app/schemas/*.py (1:1)

export type ApprovalStatus = "pending" | "approved" | "dismissed";

export type ProfileType =
  | "aggressive_undercutter"
  | "tit_for_tat"
  | "steady_premium";

export type SyncStatus =
  | "seeded"
  | "ok"
  | "fallback"
  | "rate_limited"
  | "error";

export type EquilibriumStrategy =
  | "blind_match_discount"
  | "hold_price"
  | "hold_plus_bundle"
  | "stockout_price_uplift";

export type HealthStatus = "ok" | "degraded" | "error";

export type ImportFormat = "csv" | "json";

export type PlaybookScope = "all" | "approved";

// --- Rival Schemas (backend/app/schemas/rival.py) ---

export interface BeliefWeights {
  aggressive_undercutter: number;
  tit_for_tat: number;
  steady_premium: number;
}

export interface RivalCreate {
  name: string;
  store_url: string;
  profile_type?: ProfileType | null;
}

export interface RivalSnapshotOut {
  id: number;
  rival_store_id: number;
  rival_name: string | null;
  rival_profile_type: ProfileType | null;
  matched_sku_id: number | null;
  external_product_id: string;
  external_variant_id: string;
  external_sku: string | null;
  title: string;
  price: number;
  compare_at_price: number | null;
  discount_pct: number;
  previous_price: number | null;
  price_drop_detected: boolean;
  available: boolean;
  captured_at: string;
}

export interface RivalOut {
  id: number;
  workspace_id: number;
  name: string;
  store_url: string;
  profile_type: ProfileType;
  belief_weights: BeliefWeights;
  last_sync_at: string | null;
  last_sync_status: SyncStatus;
  last_sync_error: string | null;
  matched_snapshot_count: number;
  active_promo_count: number;
  stockout_count: number;
}

export interface RivalSyncDiagnostic {
  rival_id: number;
  rival_name: string;
  store_url: string;
  status: SyncStatus;
  products_fetched: number;
  snapshots_matched: number;
  promos_detected: number;
  stockouts_detected: number;
  error: string | null;
}

export interface RivalSyncRequest {
  fixtures?: Record<string, Record<string, unknown>> | null;
  what_if_discount_pct?: number;
}

// --- Simulation Schemas (backend/app/schemas/simulation.py) ---

export interface StrategyPayoff {
  strategy: EquilibriumStrategy;
  label: string;
  recommended_price: number;
  rival_avg_response_price: number;
  expected_monthly_units: number;
  projected_30d_revenue: number;
  projected_30d_profit: number;
  profit_vs_baseline_usd: number;
  profit_vs_baseline_pct: number;
  gross_margin_pct: number;
  was_floor_clamped: boolean;
  is_equilibrium: boolean;
  summary: string;
}

export interface PayoffMatrixPayload {
  match_discount: StrategyPayoff;
  hold: StrategyPayoff;
  agent_equilibrium: StrategyPayoff;
  all_strategies: Record<EquilibriumStrategy, StrategyPayoff>;
}

export interface StrategyRoundMetrics {
  client_price: number;
  rival_avg_price: number;
  client_30d_profit: number;
}

export interface TrajectoryPoint {
  round: number;
  blind_match_discount: StrategyRoundMetrics;
  hold_price: StrategyRoundMetrics;
  hold_plus_bundle: StrategyRoundMetrics;
  stockout_price_uplift: StrategyRoundMetrics;
  prices?: Record<EquilibriumStrategy, number>;
  profits?: Record<EquilibriumStrategy, number>;
}

export interface TrajectoriesPayload {
  total_rounds: number;
  converged_round: number;
  rounds: TrajectoryPoint[];
}

export interface SimulationOut {
  id: number | null;
  workspace_id: number;
  sku_id: number;
  what_if_discount_pct: number;
  equilibrium_strategy: EquilibriumStrategy;
  recommended_price: number;
  min_safe_price: number;
  projected_30d_profit: number;
  baseline_30d_profit: number;
  projected_30d_upside: number;
  price_war_risk_score: number;
  payoff_matrix: PayoffMatrixPayload;
  trajectories: TrajectoriesPayload;
  why_behind_move: string;
  created_at: string;
}

export interface WhatIfRequest {
  what_if_discount_pct?: number;
  rounds?: number;
  simulate_rival_stockout?: boolean;
  persist?: boolean;
}

export interface WorkspaceSimulateRequest {
  what_if_discount_pct?: number;
  rounds?: number;
}

// --- SKU Schemas (backend/app/schemas/sku.py) ---

export interface SKUCreate {
  sku: string;
  title: string;
  variant_title?: string;
  price: number;
  compare_at_price?: number | null;
  cogs: number;
  min_margin_floor?: number;
  monthly_baseline_units?: number;
  bundle_name?: string | null;
  bundle_cost?: number;
  bundle_perceived_value?: number;
}

export interface SKUUpdate {
  title?: string | null;
  variant_title?: string | null;
  price?: number | null;
  compare_at_price?: number | null;
  cogs?: number | null;
  min_margin_floor?: number | null;
  monthly_baseline_units?: number | null;
  bundle_name?: string | null;
  bundle_cost?: number | null;
  bundle_perceived_value?: number | null;
}

export interface SKUApproveRequest {
  status: ApprovalStatus;
  approved_price?: number | null;
  approved_strategy?: EquilibriumStrategy | null;
}

export interface SKUOut {
  id: number;
  workspace_id: number;
  sku: string;
  title: string;
  variant_title: string;
  price: number;
  compare_at_price: number | null;
  cogs: number;
  min_margin_floor: number;
  monthly_baseline_units: number;
  bundle_name: string | null;
  bundle_cost: number;
  bundle_perceived_value: number;
  approval_status: ApprovalStatus;
  approved_price: number | null;
  approved_strategy: EquilibriumStrategy | null;
  approved_at: string | null;
  updated_at: string;
  min_safe_price: number | null;
  current_gross_margin_pct: number | null;
  rival_offers: RivalSnapshotOut[];
  latest_simulation: SimulationOut | null;
}

export interface SKUImportError {
  row_index: number;
  sku: string | null;
  message: string;
}

export interface SKUImportRequest {
  format?: ImportFormat;
  content?: string | null;
  items?: SKUCreate[] | null;
}

// --- Workspace, Playbook & Preview Schemas (backend/app/schemas/workspace.py) ---

export interface HealthResponse {
  status: HealthStatus;
  database: string;
}

export interface WorkspaceKPIs {
  projected_30d_margin_upside: number;
  underpriced_skus_count: number;
  active_stockout_alerts_count: number;
  price_war_risk_score: number;
  approved_skus_count: number;
  total_skus_count: number;
}

export interface WorkspaceCreate {
  name: string;
  slug?: string | null;
  vertical: string;
  store_url?: string | null;
  currency?: string;
  monthly_market_volume?: number;
  price_sensitive_share?: number;
  skus?: SKUCreate[];
  rivals?: RivalCreate[];
}

export interface WorkspaceOut {
  id: number;
  slug: string;
  name: string;
  vertical: string;
  store_url: string | null;
  currency: string;
  monthly_market_volume: number;
  price_sensitive_share: number;
  created_at: string;
  updated_at: string;
}

export interface WorkspaceSummary {
  id: number;
  slug: string;
  name: string;
  vertical: string;
  store_url: string | null;
  currency: string;
  sku_count: number;
  rival_count: number;
  kpis: WorkspaceKPIs;
  created_at: string;
  updated_at: string;
}

export interface WorkspaceDetailResponse {
  workspace: WorkspaceOut;
  kpis: WorkspaceKPIs;
  rivals: RivalOut[];
  skus: SKUOut[];
  sync_diagnostics: RivalSyncDiagnostic[];
}

export interface RivalSyncResponse {
  sync_diagnostics: RivalSyncDiagnostic[];
  workspace: WorkspaceDetailResponse;
}

export interface SKUImportResponse {
  imported_count: number;
  created_count: number;
  updated_count: number;
  errors: SKUImportError[];
  workspace: WorkspaceDetailResponse;
}

export interface SKUActionResponse {
  sku: SKUOut;
  kpis: WorkspaceKPIs;
}

export interface PlaybookSKUItem {
  sku: string;
  title: string;
  variant_title: string;
  current_price: number;
  cogs: number;
  min_margin_floor: number;
  min_safe_price: number;
  recommended_price: number;
  approved_price: number | null;
  effective_price: number;
  equilibrium_strategy: EquilibriumStrategy;
  approval_status: ApprovalStatus | string;
  projected_30d_profit: number;
  projected_30d_upside: number;
  rival_lowest_price: number | null;
  rival_stockout_count: number;
  why_behind_move: string;
}

export interface PlaybookJSONResponse {
  workspace_slug: string;
  workspace_name: string;
  currency: string;
  exported_at: string;
  scope: PlaybookScope;
  kpis: WorkspaceKPIs;
  items: PlaybookSKUItem[];
}

export interface PreviewResponse extends WorkspaceDetailResponse {
  preview_mode: boolean;
  generated_at: string;
}

// --- Chart & Validation Helpers ---

export interface FlattenedTrajectoryRow {
  round: number;
  match_price: number;
  match_rival_price: number;
  match_profit: number;
  hold_price: number;
  hold_rival_price: number;
  hold_profit: number;
  bundle_price: number;
  bundle_rival_price: number;
  bundle_profit: number;
  uplift_price: number;
  uplift_rival_price: number;
  uplift_profit: number;
}

export interface ApiValidationErrorItem {
  loc: (string | number)[];
  msg: string;
  type: string;
}
