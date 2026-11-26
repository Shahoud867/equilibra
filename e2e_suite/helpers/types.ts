export type RivalProfileType =
  | 'aggressive_undercutter'
  | 'tit_for_tat'
  | 'steady_premium';

export type EquilibriumStrategy =
  | 'blind_match_discount'
  | 'hold_price'
  | 'hold_plus_bundle'
  | 'stockout_price_uplift';

export type ApprovalStatus = 'pending' | 'approved' | 'dismissed';

export type SyncStatus = 'seeded' | 'ok' | 'fallback' | 'rate_limited' | 'error';

export interface HealthResponse {
  status: string;
  database: string;
}

export interface WorkspaceKpis {
  projected_30d_margin_upside: number;
  underpriced_skus_count: number;
  active_stockout_alerts_count: number;
  price_war_risk_score: number;
  approved_skus_count: number;
  total_skus_count: number;
}

export interface WorkspaceMetadata {
  id: number;
  slug: string;
  name: string;
  vertical: string;
  store_url?: string | null;
  currency?: string;
  monthly_market_volume?: number;
  price_sensitive_share?: number;
  created_at?: string;
  updated_at?: string;
}

export interface WorkspaceSummary {
  id: number;
  slug: string;
  name: string;
  vertical: string;
  store_url?: string | null;
  currency?: string;
  sku_count: number;
  rival_count: number;
  kpis: WorkspaceKpis;
}

export interface BeliefWeights {
  aggressive_undercutter: number;
  tit_for_tat: number;
  steady_premium: number;
  [key: string]: number;
}

export interface RivalSnapshotOut {
  id?: number;
  rival_store_id?: number;
  matched_sku_id?: number | null;
  external_product_id?: string;
  external_variant_id?: string;
  external_sku?: string | null;
  title?: string;
  price: number;
  compare_at_price?: number | null;
  discount_pct: number;
  previous_price?: number | null;
  price_drop_detected?: boolean;
  available: boolean;
  captured_at?: string;
  rival_name?: string;
  profile_type?: string;
}

export interface RivalOut {
  id: number;
  workspace_id?: number;
  name: string;
  store_url: string;
  profile_type: RivalProfileType | string;
  belief_weights?: BeliefWeights;
  belief_weights_json?: BeliefWeights;
  last_sync_at?: string | null;
  last_sync_status: SyncStatus | string;
  last_sync_error?: string | null;
  matched_count?: number;
  matched_snapshot_count?: number;
  active_promos_count?: number;
  stockout_count?: number;
  snapshots?: RivalSnapshotOut[];
}

export interface PayoffColumn {
  strategy?: string;
  label?: string;
  recommended_price?: number;
  price?: number;
  projected_30d_profit?: number;
  profit?: number;
  delta_vs_baseline?: number;
  margin_pct?: number;
  guardrail_triggered?: boolean;
  was_clamped?: boolean;
  explanation?: string;
  rationale?: string;
  [key: string]: unknown;
}

export interface PayoffMatrix {
  match_discount?: PayoffColumn;
  hold?: PayoffColumn;
  agent_equilibrium?: PayoffColumn;
  all_strategies?: Record<string, PayoffColumn> | PayoffColumn[];
  [key: string]: unknown;
}

export interface TrajectoryPoint {
  round: number;
  prices?: Record<string, number>;
  profits?: Record<string, number>;
  [key: string]: unknown;
}

export interface SimulationOut {
  id?: number;
  sku_id?: number;
  what_if_discount_pct: number;
  equilibrium_strategy: EquilibriumStrategy | string;
  recommended_price: number;
  min_safe_price: number;
  projected_30d_profit: number;
  baseline_30d_profit: number;
  projected_30d_upside: number;
  price_war_risk_score: number;
  payoff_matrix: PayoffMatrix;
  trajectories: TrajectoryPoint[] | Record<string, TrajectoryPoint[]>;
  why_behind_move: string;
  created_at?: string;
}

export interface SkuOut {
  id: number;
  workspace_id?: number;
  sku: string;
  title: string;
  variant_title?: string;
  price: number;
  compare_at_price?: number | null;
  cogs: number;
  min_margin_floor: number;
  min_safe_price: number;
  current_gross_margin_pct?: number;
  gross_margin_pct?: number;
  monthly_baseline_units: number;
  bundle_name?: string | null;
  bundle_cost: number;
  bundle_perceived_value: number;
  approval_status: ApprovalStatus | string;
  approved_price?: number | null;
  approved_strategy?: string | null;
  approved_at?: string | null;
  rival_offers?: RivalSnapshotOut[];
  matched_rivals?: RivalSnapshotOut[];
  latest_simulation?: SimulationOut | null;
  simulation?: SimulationOut | null;
}

export interface WorkspaceDetail {
  workspace: WorkspaceMetadata;
  kpis: WorkspaceKpis;
  rivals: RivalOut[];
  skus: SkuOut[];
  sync_diagnostics?: SyncDiagnostic[];
}

export interface SyncDiagnostic {
  rival_id?: number;
  rival_name?: string;
  name?: string;
  store_url?: string;
  status: string;
  matched_count?: number;
  error?: string | null;
  message?: string | null;
  [key: string]: unknown;
}

export interface SyncResponse {
  sync_diagnostics: SyncDiagnostic[];
  workspace?: WorkspaceDetail;
  kpis?: WorkspaceKpis;
  rivals?: RivalOut[];
  skus?: SkuOut[];
}

export interface SkuImportItem {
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

export interface CreateWorkspacePayload {
  name: string;
  vertical: string;
  store_url?: string;
  currency?: string;
  monthly_market_volume?: number;
  price_sensitive_share?: number;
  skus: SkuImportItem[];
  rivals: Array<{
    name: string;
    store_url: string;
    profile_type?: RivalProfileType | string;
  }>;
}

export interface ImportResponse {
  imported_count?: number;
  imported?: number;
  updated_count?: number;
  row_errors?: Array<unknown>;
  errors?: Array<unknown>;
  workspace?: WorkspaceDetail;
  skus?: SkuOut[];
  kpis?: WorkspaceKpis;
}

export interface SkuPatchPayload {
  cogs?: number;
  min_margin_floor?: number;
  price?: number;
  bundle_name?: string | null;
  bundle_cost?: number;
  bundle_perceived_value?: number;
  monthly_baseline_units?: number;
}

export interface SkuApprovePayload {
  status: ApprovalStatus | string;
  approved_price?: number;
  approved_strategy?: string;
}

export interface WhatIfPayload {
  what_if_discount_pct: number;
  rounds?: number;
  simulate_rival_stockout?: boolean;
}

export interface PlaybookJson {
  workspace?: WorkspaceMetadata | Record<string, unknown>;
  workspace_name?: string;
  workspace_slug?: string;
  exported_at?: string;
  generated_at?: string;
  timestamp?: string;
  scope?: string;
  skus?: Array<Record<string, unknown>>;
  items?: Array<Record<string, unknown>>;
  rows?: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

export interface PreviewPayload {
  workspace: WorkspaceMetadata;
  kpis: WorkspaceKpis;
  rivals?: RivalOut[];
  skus: SkuOut[];
}

export interface SkuSnapshot {
  id: number;
  sku: string;
  cogs: number;
  min_margin_floor: number;
  price: number;
  bundle_name?: string | null;
  bundle_cost: number;
  bundle_perceived_value: number;
  monthly_baseline_units: number;
  approval_status: string;
  approved_price?: number | null;
  approved_strategy?: string | null;
}
