"use client";

import {
  Activity,
  AlertTriangle,
  ShieldAlert,
  TrendingUp,
} from "lucide-react";
import type { WorkspaceKPIs } from "@/lib/types";
import {
  formatNumber,
  formatSignedCurrency,
  getRiskTier,
} from "@/lib/format";

interface KpiBarProps {
  kpis: WorkspaceKPIs;
  currency: string;
  isWhatIfRisk?: boolean;
}

export function KpiBar({
  kpis,
  currency,
  isWhatIfRisk = false,
}: KpiBarProps) {
  const riskTier = getRiskTier(kpis.price_war_risk_score);
  const upsidePositive = kpis.projected_30d_margin_upside >= 0;

  return (
    <section
      data-testid="kpi-bar"
      aria-label="Executive KPIs"
      className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4"
    >
      {/* KPI 1: Projected 30d Margin Upside */}
      <div className="rounded-xl border border-slate-800/90 bg-[#0d1424] p-4 sm:p-5 shadow-lg shadow-black/20">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
            Projected 30d Margin Upside
          </span>
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
            <TrendingUp className="h-4 w-4" />
          </span>
        </div>
        <div
          data-testid="kpi-margin-upside"
          className={`mt-2.5 text-2xl sm:text-3xl font-bold tracking-tight tabular-nums ${upsidePositive ? "text-emerald-400" : "text-rose-400"
            }`}
        >
          {formatSignedCurrency(kpis.projected_30d_margin_upside, currency, 2)}
        </div>
        <p className="mt-1.5 text-xs text-slate-400">
          {kpis.approved_skus_count} of {kpis.total_skus_count} SKUs owner-approved
        </p>
      </div>

      {/* KPI 2: Underpriced SKUs */}
      <div className="rounded-xl border border-slate-800/90 bg-[#0d1424] p-4 sm:p-5 shadow-lg shadow-black/20">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
            Underpriced SKUs
          </span>
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-sky-500/10 text-sky-400 border border-sky-500/20">
            <Activity className="h-4 w-4" />
          </span>
        </div>
        <div
          data-testid="kpi-underpriced-skus"
          className="mt-2.5 text-2xl sm:text-3xl font-bold tracking-tight text-slate-100 tabular-nums"
        >
          {formatNumber(kpis.underpriced_skus_count)}
        </div>
        <p className="mt-1.5 text-xs text-slate-400">
          Out of {kpis.total_skus_count} monitored catalog SKUs
        </p>
      </div>

      {/* KPI 3: Active Stockout Alerts */}
      <div className="rounded-xl border border-slate-800/90 bg-[#0d1424] p-4 sm:p-5 shadow-lg shadow-black/20">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
            Rival Stockout Alerts
          </span>
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/10 text-amber-400 border border-amber-500/20">
            <AlertTriangle className="h-4 w-4" />
          </span>
        </div>
        <div
          data-testid="kpi-stockout-alerts"
          className="mt-2.5 text-2xl sm:text-3xl font-bold tracking-tight text-amber-300 tabular-nums"
        >
          {formatNumber(kpis.active_stockout_alerts_count)}
        </div>
        <p className="mt-1.5 text-xs text-slate-400">
          Competitor OOS windows for margin uplift
        </p>
      </div>

      {/* KPI 4: Price-War Risk Score */}
      <div className="rounded-xl border border-slate-800/90 bg-[#0d1424] p-4 sm:p-5 shadow-lg shadow-black/20">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
            Price-War Risk Score
          </span>
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-rose-500/10 text-rose-400 border border-rose-500/20">
            <ShieldAlert className="h-4 w-4" />
          </span>
        </div>
        <div className="mt-2.5 flex flex-wrap items-baseline gap-2">
          <span className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-100 tabular-nums">
            <span data-testid="kpi-price-war-risk">
              {kpis.price_war_risk_score.toFixed(0)}
            </span>
            <span className="text-sm font-medium text-slate-500">/100</span>
          </span>
          <span
            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${riskTier.classes}`}
          >
            {riskTier.label}
          </span>
          {isWhatIfRisk && (
            <span className="inline-flex items-center rounded-full border border-indigo-500/40 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-indigo-300">
              What-If
            </span>
          )}
        </div>
        <p className="mt-1.5 text-xs text-slate-400">
          {isWhatIfRisk
            ? "Live What-If shock risk for selected SKU"
            : "Bayesian retaliation & promo intensity index"}
        </p>
      </div>
    </section>
  );
}
