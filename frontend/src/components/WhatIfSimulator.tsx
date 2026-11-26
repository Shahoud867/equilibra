"use client";

import { Loader2, RotateCcw, ShieldAlert, SlidersHorizontal, Zap } from "lucide-react";
import { getRiskTier } from "@/lib/format";

interface WhatIfSimulatorProps {
  skuCode: string;
  discountPct: number;
  simulateStockout: boolean;
  simulatedRiskScore?: number | null;
  isWhatIfActive?: boolean;
  isLoading: boolean;
  error: string | null;
  onChangeDiscount: (pct: number) => void;
  onToggleStockout: (enabled: boolean) => void;
  onReset: () => void;
}

const PRESET_VALUES = [0, -10, -15, -20, -30];

export function WhatIfSimulator({
  skuCode,
  discountPct,
  simulateStockout,
  simulatedRiskScore = null,
  isWhatIfActive = false,
  isLoading,
  error,
  onChangeDiscount,
  onToggleStockout,
  onReset,
}: WhatIfSimulatorProps) {
  const riskTier =
    simulatedRiskScore !== null && simulatedRiskScore !== undefined
      ? getRiskTier(simulatedRiskScore)
      : null;
  return (
    <div className="rounded-xl border border-slate-800/90 bg-[#0d1424] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
            <SlidersHorizontal className="h-4 w-4" />
          </span>
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              What-If Competitor Promo Shock
            </h3>
            <p className="text-xs text-slate-400">
              Stress-test <span className="font-mono text-slate-300">{skuCode}</span>{" "}
              against hypothetical rival price cuts
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isLoading && (
            <span className="inline-flex items-center gap-1.5 text-xs text-sky-300">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Simulating…
            </span>
          )}
          {riskTier && simulatedRiskScore !== null && (
            <span
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold tabular-nums ${
                isWhatIfActive
                  ? riskTier.classes
                  : "border-slate-700 bg-slate-900 text-slate-300"
              }`}
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              Simulated Price-War Risk: {simulatedRiskScore.toFixed(0)} / 100
            </span>
          )}
          <span
            data-testid="what-if-value"
            className={`inline-flex items-center rounded-lg border px-2.5 py-1 text-sm font-bold tabular-nums ${
              discountPct < 0
                ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
                : "border-slate-700 bg-slate-800/80 text-slate-200"
            }`}
          >
            {discountPct === 0 ? "0% (Baseline)" : `${discountPct}%`}
          </span>
          <button
            type="button"
            onClick={onReset}
            disabled={discountPct === 0 && !simulateStockout}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/70 px-2.5 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset
          </button>
        </div>
      </div>

      <div className="mt-4">
        <input
          data-testid="what-if-slider"
          aria-label="What-If Competitor Discount Percentage"
          type="range"
          min={-40}
          max={0}
          step={1}
          value={discountPct}
          onChange={(e) => onChangeDiscount(Number(e.target.value))}
          className="w-full accent-indigo-500 cursor-pointer h-2 rounded-lg bg-slate-800"
        />
        <div className="mt-1.5 flex justify-between text-[11px] font-mono text-slate-500">
          <span>-40% Severe Cut</span>
          <span>-20% Flash Promo</span>
          <span>0% Baseline</span>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {PRESET_VALUES.map((preset) => {
            const active = discountPct === preset;
            return (
              <button
                key={preset}
                type="button"
                onClick={() => onChangeDiscount(preset)}
                className={`rounded-md border px-2.5 py-1 text-xs font-mono transition-colors cursor-pointer ${
                  active
                    ? "border-indigo-400 bg-indigo-500/20 text-indigo-200 font-semibold"
                    : "border-slate-700/80 bg-slate-900/80 text-slate-400 hover:text-slate-200 hover:border-slate-600"
                }`}
              >
                {preset === 0 ? "0%" : `${preset}%`}
              </button>
            );
          })}
        </div>

        <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={simulateStockout}
            onChange={(e) => onToggleStockout(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-900 text-amber-500 focus:ring-amber-500"
          />
          <Zap className="h-3.5 w-3.5 text-amber-400" />
          Simulate Rival Stockout
        </label>
      </div>

      {error && (
        <div className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}
    </div>
  );
}
