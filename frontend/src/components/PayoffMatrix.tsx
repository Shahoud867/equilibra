"use client";

import { CheckCircle2, Lock, ShieldAlert, Trophy } from "lucide-react";
import type { PayoffMatrixPayload, StrategyPayoff } from "@/lib/types";
import {
  formatCurrency,
  formatNumber,
  formatPct,
  formatSignedCurrency,
  formatStrategyLabel,
} from "@/lib/format";

interface PayoffMatrixProps {
  payoffMatrix: PayoffMatrixPayload;
  currency: string;
}

interface ColumnConfig {
  testId: string;
  tag: string;
  payoff: StrategyPayoff;
  variant: "danger" | "neutral" | "equilibrium";
}

export function PayoffMatrix({ payoffMatrix, currency }: PayoffMatrixProps) {
  const columns: ColumnConfig[] = [
    {
      testId: "payoff-match-discount",
      tag: "Margin Bleed Path",
      payoff: payoffMatrix.match_discount,
      variant: "danger",
    },
    {
      testId: "payoff-hold",
      tag: "Defensive Hold",
      payoff: payoffMatrix.hold,
      variant: "neutral",
    },
    {
      testId: "payoff-equilibrium",
      tag: "Nash Equilibrium · Best Move",
      payoff: payoffMatrix.agent_equilibrium,
      variant: "equilibrium",
    },
  ];

  return (
    <section aria-label="Strategy Payoff Matrix">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm sm:text-base font-semibold text-slate-100">
            3-Path Payoff Matrix
          </h3>
          <p className="text-xs text-slate-400">
            Side-by-side 30-day profit & margin comparison against rival best-responses
          </p>
        </div>
      </div>

      <div
        data-testid="payoff-matrix"
        className="grid grid-cols-1 md:grid-cols-3 gap-4"
      >
        {columns.map(({ testId, tag, payoff, variant }) => {
          const isEq = variant === "equilibrium" || payoff.is_equilibrium;
          const isDanger = variant === "danger";

          const borderClass = isEq
            ? "border-emerald-500/60 bg-gradient-to-b from-emerald-950/35 to-[#0d1424] shadow-lg shadow-emerald-950/30"
            : isDanger
              ? "border-rose-500/30 bg-[#0d1424]"
              : "border-slate-800/90 bg-[#0d1424]";

          const tagClass = isEq
            ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
            : isDanger
              ? "bg-rose-500/15 text-rose-300 border-rose-500/30"
              : "bg-sky-500/15 text-sky-300 border-sky-500/30";

          return (
            <div
              key={testId}
              data-testid={testId}
              className={`rounded-xl border p-4 sm:p-5 flex flex-col justify-between transition-colors ${borderClass}`}
            >
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${tagClass}`}
                  >
                    {isEq && <Trophy className="h-3 w-3" />}
                    {isDanger && <ShieldAlert className="h-3 w-3" />}
                    {tag}
                  </span>
                  {payoff.was_floor_clamped && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                      <Lock className="h-3 w-3" />
                      Profit Guard Clamped
                    </span>
                  )}
                </div>

                <h4 className="mt-3 text-base font-semibold text-slate-100">
                  {payoff.label || formatStrategyLabel(payoff.strategy)}
                </h4>

                <div className="mt-3 flex items-baseline justify-between border-b border-slate-800/80 pb-3">
                  <div>
                    <div className="text-[11px] uppercase tracking-wider text-slate-400">
                      Recommended Price
                    </div>
                    <div
                      className={`text-2xl font-bold tabular-nums ${
                        isEq
                          ? "text-emerald-300"
                          : isDanger
                            ? "text-rose-300"
                            : "text-slate-100"
                      }`}
                    >
                      {formatCurrency(payoff.recommended_price, currency)}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-[11px] uppercase tracking-wider text-slate-400">
                      Rival Avg Response
                    </div>
                    <div className="text-sm font-semibold text-slate-300 tabular-nums">
                      {formatCurrency(payoff.rival_avg_response_price, currency)}
                    </div>
                  </div>
                </div>

                <dl className="mt-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <dt className="text-slate-400">30-Day Net Profit</dt>
                    <dd className="font-semibold text-slate-100 tabular-nums">
                      {formatCurrency(payoff.projected_30d_profit, currency, 0)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between">
                    <dt className="text-slate-400">Delta vs Baseline</dt>
                    <dd
                      className={`font-semibold tabular-nums ${
                        payoff.profit_vs_baseline_usd >= 0
                          ? "text-emerald-400"
                          : "text-rose-400"
                      }`}
                    >
                      {formatSignedCurrency(
                        payoff.profit_vs_baseline_usd,
                        currency,
                        0
                      )}{" "}
                      ({formatPct(payoff.profit_vs_baseline_pct, 1, true)})
                    </dd>
                  </div>
                  <div className="flex items-center justify-between">
                    <dt className="text-slate-400">Gross Margin</dt>
                    <dd className="font-semibold text-slate-200 tabular-nums">
                      {formatPct(payoff.gross_margin_pct, 1)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between">
                    <dt className="text-slate-400">30-Day Revenue</dt>
                    <dd className="text-slate-300 tabular-nums">
                      {formatCurrency(payoff.projected_30d_revenue, currency, 0)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between">
                    <dt className="text-slate-400">Expected Monthly Units</dt>
                    <dd className="text-slate-300 tabular-nums">
                      {formatNumber(payoff.expected_monthly_units, 0)} units
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="mt-4 rounded-lg border border-slate-800/80 bg-slate-950/60 p-3 text-xs leading-relaxed text-slate-300">
                {isEq && (
                  <span className="inline-flex items-center gap-1 font-semibold text-emerald-300 mr-1.5">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Optimal:
                  </span>
                )}
                {payoff.summary}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
