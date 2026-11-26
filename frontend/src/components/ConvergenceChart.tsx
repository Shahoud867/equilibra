"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { SimulationOut } from "@/lib/types";
import {
  flattenTrajectories,
  formatCurrency,
  formatStrategyLabel,
} from "@/lib/format";

interface ConvergenceChartProps {
  simulation: SimulationOut | null;
  currency: string;
  skuCode: string;
}

type ChartMetric = "profit" | "price";

export function ConvergenceChart({
  simulation,
  currency,
  skuCode,
}: ConvergenceChartProps) {
  const [metric, setMetric] = useState<ChartMetric>("profit");
  const chartBoxRef = useRef<HTMLDivElement | null>(null);
  const [hasRechartsSvg, setHasRechartsSvg] = useState(false);

  const data = useMemo(
    () => flattenTrajectories(simulation?.trajectories),
    [simulation]
  );

  useEffect(() => {
    const el = chartBoxRef.current;
    if (!el || data.length === 0) return;
    const check = () => {
      if (el.querySelector("svg.recharts-surface")) {
        setHasRechartsSvg(true);
        return true;
      }
      return false;
    };
    if (check()) return;
    const observer = new MutationObserver(() => {
      if (check()) {
        observer.disconnect();
      }
    });
    observer.observe(el, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [data.length]);

  const ssrSeriesPaths = useMemo(() => {
    if (data.length === 0) return [];
    const series = [
      {
        key: "bundle",
        color: "#10b981",
        field: metric === "profit" ? "bundle_profit" : "bundle_price",
      },
      {
        key: "uplift",
        color: "#f59e0b",
        field: metric === "profit" ? "uplift_profit" : "uplift_price",
      },
      {
        key: "hold",
        color: "#38bdf8",
        field: metric === "profit" ? "hold_profit" : "hold_price",
      },
      {
        key: "match",
        color: "#f43f5e",
        field: metric === "profit" ? "match_profit" : "match_price",
      },
    ] as const;

    const allVals: number[] = [];
    for (const row of data) {
      for (const s of series) {
        const val = row[s.field];
        if (Number.isFinite(val)) allVals.push(val);
      }
    }
    const minVal = allVals.length > 0 ? Math.min(...allVals) : 0;
    const maxVal = allVals.length > 0 ? Math.max(...allVals) : 1;
    const span = maxVal - minVal > 1e-6 ? maxVal - minVal : 1;
    const count = data.length;

    return series
      .map((s) => {
        const cmds: string[] = [];
        for (let i = 0; i < count; i += 1) {
          const val = data[i][s.field];
          if (!Number.isFinite(val)) continue;
          const x = 56 + (count > 1 ? (i / (count - 1)) * 568 : 284);
          const y = 284 - ((val - minVal) / span) * 268;
          cmds.push(
            `${cmds.length === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`
          );
        }
        return { key: s.key, color: s.color, d: cmds.join(" ") };
      })
      .filter((s) => s.d.length > 0);
  }, [data, metric]);

  if (!simulation || data.length === 0) {
    return (
      <div
        data-testid="convergence-chart"
        className="rounded-xl border border-slate-800/90 bg-[#0d1424] p-5 flex flex-col items-center justify-center min-h-[320px] text-center"
      >
        <p className="text-sm font-medium text-slate-300">
          No simulation trajectory available yet
        </p>
        <p className="mt-1 text-xs text-slate-500">
          Select a SKU or run workspace simulation to plot 50-round convergence.
        </p>
      </div>
    );
  }

  const { total_rounds, converged_round } = simulation.trajectories;

  return (
    <div
      data-testid="convergence-chart"
      className="rounded-xl border border-slate-800/90 bg-[#0d1424] p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm sm:text-base font-semibold text-slate-100">
              {total_rounds}-Round Game-Theoretic Convergence
            </h3>
            <span className="inline-flex items-center rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
              {formatStrategyLabel(simulation.equilibrium_strategy)} · Eq. Round{" "}
              {converged_round}
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Multi-agent equilibrium trajectory for{" "}
            <span className="font-mono text-slate-300">{skuCode}</span> across{" "}
            {total_rounds} repeated market rounds
          </p>
        </div>

        <div className="inline-flex rounded-lg border border-slate-800 bg-slate-950/70 p-0.5">
          <button
            type="button"
            onClick={() => setMetric("profit")}
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
              metric === "profit"
                ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"
                : "text-slate-400 hover:text-slate-200 border border-transparent"
            }`}
          >
            30-Day Profit ({currency})
          </button>
          <button
            type="button"
            onClick={() => setMetric("price")}
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
              metric === "price"
                ? "bg-sky-500/20 text-sky-300 border border-sky-500/30"
                : "text-slate-400 hover:text-slate-200 border border-transparent"
            }`}
          >
            Unit Price ({currency})
          </button>
        </div>
      </div>

      <div ref={chartBoxRef} className="relative h-72 sm:h-80 w-full min-w-0">
        {!hasRechartsSvg && ssrSeriesPaths.length > 0 && (
          <svg
            viewBox="0 0 640 320"
            className="absolute inset-0 h-full w-full pointer-events-none"
            aria-hidden="true"
          >
            {ssrSeriesPaths.map((line) => (
              <path
                key={line.key}
                d={line.d}
                fill="none"
                stroke={line.color}
                strokeWidth={2}
              />
            ))}
          </svg>
        )}
        <ResponsiveContainer
          width="100%"
          height="100%"
          initialDimension={{ width: 640, height: 320 }}
        >
          <LineChart
            data={data}
            margin={{ top: 10, right: 16, left: 4, bottom: 4 }}
          >
            <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
            <XAxis
              dataKey="round"
              stroke="#64748b"
              tick={{ fill: "#94a3b8", fontSize: 11 }}
              tickLine={false}
            />
            <YAxis
              stroke="#64748b"
              tick={{ fill: "#94a3b8", fontSize: 11 }}
              tickLine={false}
              width={66}
              tickFormatter={(val: number) =>
                metric === "profit"
                  ? formatCurrency(val, currency, 0)
                  : formatCurrency(val, currency, 2)
              }
            />
            <Tooltip
              contentStyle={{
                backgroundColor: "#0b1120",
                borderColor: "#334155",
                borderRadius: "0.75rem",
                fontSize: "12px",
                color: "#f1f5f9",
              }}
              labelFormatter={(label) => `Market Round ${label}`}
              formatter={(value, name) => [
                formatCurrency(
                  typeof value === "number" ? value : Number(value),
                  currency,
                  metric === "profit" ? 0 : 2
                ),
                String(name),
              ]}
            />
            <Legend wrapperStyle={{ fontSize: "12px", paddingTop: "8px" }} />
            <ReferenceLine
              x={converged_round}
              stroke="#10b981"
              strokeDasharray="4 4"
              label={{
                value: `Eq R${converged_round}`,
                position: "top",
                fill: "#34d399",
                fontSize: 11,
              }}
            />

            <Line
              type="monotone"
              dataKey={metric === "profit" ? "bundle_profit" : "bundle_price"}
              name="Hold + Bundle"
              stroke="#10b981"
              strokeWidth={2.5}
              dot={false}
              activeDot={{ r: 4 }}
            />
            <Line
              type="monotone"
              dataKey={metric === "profit" ? "uplift_profit" : "uplift_price"}
              name="Stockout Uplift"
              stroke="#f59e0b"
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4 }}
            />
            <Line
              type="monotone"
              dataKey={metric === "profit" ? "hold_profit" : "hold_price"}
              name="Hold Price"
              stroke="#38bdf8"
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4 }}
            />
            <Line
              type="monotone"
              dataKey={metric === "profit" ? "match_profit" : "match_price"}
              name="Match Discount"
              stroke="#f43f5e"
              strokeWidth={2}
              strokeDasharray="5 3"
              dot={false}
              activeDot={{ r: 4 }}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
