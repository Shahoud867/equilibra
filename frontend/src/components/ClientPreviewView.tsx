"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Copy,
  Download,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { downloadPlaybook } from "@/lib/api";
import {
  formatCurrency,
  formatPct,
  formatSignedCurrency,
  formatStrategyLabel,
  getApprovalBadgeStyle,
} from "@/lib/format";
import type { PreviewResponse } from "@/lib/types";
import { ConvergenceChart } from "@/components/ConvergenceChart";
import { KpiBar } from "@/components/KpiBar";
import { PayoffMatrix } from "@/components/PayoffMatrix";
import { RivalWatchlist } from "@/components/RivalWatchlist";
import { WhyBehindMove } from "@/components/WhyBehindMove";

export interface ClientPreviewViewProps {
  initialSlug: string;
  initialData: PreviewResponse | null;
  initialNotFound: boolean;
  initialError: string | null;
}

function formatGeneratedUtc(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return `${new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(date)} UTC`;
}

export function ClientPreviewView({
  initialSlug,
  initialData,
  initialNotFound,
  initialError,
}: ClientPreviewViewProps) {
  const data = initialData;
  const notFound = initialNotFound;
  const error = initialError;

  const [selectedSkuId, setSelectedSkuId] = useState<number | null>(
    () => initialData?.skus[0]?.id ?? null
  );
  const [copied, setCopied] = useState(false);
  const [copyNotice, setCopyNotice] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState<"csv" | "json" | null>(null);

  const selectedSku = useMemo(() => {
    if (!data || data.skus.length === 0) return null;
    return data.skus.find((s) => s.id === selectedSkuId) ?? data.skus[0];
  }, [data, selectedSkuId]);

  const stockoutSkus = useMemo(() => {
    if (!data) return [];
    return data.skus.filter((s) => s.rival_offers.some((o) => !o.available));
  }, [data]);

  const generatedLabel = useMemo(() => {
    if (!data) return null;
    return `${data.workspace.vertical} · Generated ${formatGeneratedUtc(
      data.generated_at
    )}`;
  }, [data]);

  const handleCopyShareLink = async () => {
    if (typeof window === "undefined") return;
    const url = window.location.href;
    setCopyNotice(null);

    let success = false;
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(url);
        success = true;
      } catch {
        success = false;
      }
    }

    if (!success && typeof document !== "undefined") {
      try {
        const textarea = document.createElement("textarea");
        textarea.value = url;
        textarea.setAttribute("readonly", "");
        textarea.style.position = "fixed";
        textarea.style.left = "-9999px";
        textarea.style.top = "-9999px";
        document.body.appendChild(textarea);
        textarea.select();
        success = document.execCommand("copy");
        document.body.removeChild(textarea);
      } catch {
        success = false;
      }
    }

    if (success) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2200);
    } else {
      setCopied(false);
      setCopyNotice("Clipboard blocked — copy URL from address bar");
      setTimeout(() => setCopyNotice(null), 5000);
    }
  };

  const handleExport = async (format: "csv" | "json") => {
    if (!data) return;
    setIsExporting(format);
    setExportError(null);
    try {
      await downloadPlaybook(data.workspace.id, format, "all");
    } catch (err) {
      setExportError(
        err instanceof Error
          ? err.message
          : `Failed to export ${format.toUpperCase()} playbook.`
      );
    } finally {
      setIsExporting(null);
    }
  };

  return (
    <div className="min-h-screen bg-[#060a13] text-slate-100 overflow-x-hidden">
      <header className="border-b border-slate-800/90 bg-[#060a13]/95 backdrop-blur-md">
        <div className="max-w-[1440px] mx-auto px-3 sm:px-6 lg:px-8 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500 to-sky-600 text-white font-black text-base">
              E
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-base sm:text-lg font-bold tracking-tight text-slate-100">
                  {data ? data.workspace.name : "Equilibra Client Preview"}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-sky-300">
                  <Sparkles className="h-3 w-3" />
                  Executive Showcase
                </span>
              </div>
              <p className="text-xs text-slate-400 truncate">
                {generatedLabel ??
                  "Shareable game-theoretic pricing & margin protection brief"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {data && (
              <button
                type="button"
                onClick={() => void handleCopyShareLink()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors cursor-pointer"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <Copy className="h-3.5 w-3.5 text-sky-400" />
                )}
                {copied ? "Share Link Copied!" : "Copy Share Link"}
              </button>
            )}
            <Link
              href={
                data
                  ? `/?workspace=${encodeURIComponent(data.workspace.slug)}`
                  : "/"
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Open War-Room
            </Link>
          </div>
        </div>
      </header>

      <main className="max-w-[1440px] mx-auto px-3 sm:px-6 lg:px-8 py-6 space-y-6">
        {copyNotice && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
            <span>{copyNotice}</span>
            <button
              type="button"
              onClick={() => setCopyNotice(null)}
              className="text-current opacity-80 hover:opacity-100 underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}
        {exportError && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-300">
            <span>{exportError}</span>
            <button
              type="button"
              onClick={() => setExportError(null)}
              className="text-current opacity-80 hover:opacity-100 underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}
        {notFound ? (
          <div className="rounded-2xl border border-slate-800 bg-[#0d1424] p-10 text-center max-w-xl mx-auto">
            <ShieldCheck className="h-9 w-9 text-amber-400 mx-auto mb-3" />
            <h1 className="text-lg font-bold text-slate-100">
              Workspace Preview Not Found
            </h1>
            <p className="mt-2 text-xs text-slate-400">
              No Equilibra workspace matched slug{" "}
              <span className="font-mono text-slate-200">{initialSlug}</span>.
            </p>
            <Link
              href="/"
              className="mt-5 inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Return to War-Room
            </Link>
          </div>
        ) : error ? (
          <div className="rounded-2xl border border-rose-500/30 bg-[#0d1424] p-8 text-center max-w-xl mx-auto">
            <h1 className="text-base font-bold text-slate-100">
              Unable to Load Preview
            </h1>
            <p className="mt-2 text-xs text-rose-300">{error}</p>
            <Link
              href="/"
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-100 hover:bg-slate-700"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Return to War-Room
            </Link>
          </div>
        ) : data ? (
          <>
            <KpiBar kpis={data.kpis} currency={data.workspace.currency} />

            {stockoutSkus.length > 0 && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 text-xs text-amber-200">
                  <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0" />
                  <span>
                    <strong className="font-semibold">
                      Competitor Stockout Opportunity:
                    </strong>{" "}
                    {stockoutSkus.map((s) => s.sku).join(", ")} detected out-of-stock rivals — Profit Uplift strategies active.
                  </span>
                </div>
              </div>
            )}

            {/* SKU Selector Pills */}
            {data.skus.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-slate-400 mr-1">
                    Inspect SKU:
                  </span>
                  {data.skus.map((s) => {
                    const active = s.id === selectedSku?.id;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setSelectedSkuId(s.id)}
                        className={`rounded-lg border px-3 py-1.5 text-xs font-mono transition-colors cursor-pointer ${
                          active
                            ? "border-emerald-500 bg-emerald-500/20 text-emerald-200 font-semibold"
                            : "border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700"
                        }`}
                      >
                        {s.sku}
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    data-testid="export-csv-btn"
                    onClick={() => void handleExport("csv")}
                    disabled={isExporting !== null}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 cursor-pointer"
                  >
                    <Download className="h-3.5 w-3.5 text-emerald-400" />
                    Export CSV
                  </button>
                  <button
                    type="button"
                    data-testid="export-json-btn"
                    onClick={() => void handleExport("json")}
                    disabled={isExporting !== null}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 cursor-pointer"
                  >
                    <Download className="h-3.5 w-3.5 text-sky-400" />
                    Export JSON
                  </button>
                </div>
              </div>
            )}

            {selectedSku && (
              <div className="space-y-6">
                <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
                  <div className="xl:col-span-7 min-w-0">
                    <ConvergenceChart
                      simulation={selectedSku.latest_simulation}
                      currency={data.workspace.currency}
                      skuCode={selectedSku.sku}
                    />
                  </div>
                  <div className="xl:col-span-5 min-w-0">
                    <WhyBehindMove
                      sku={selectedSku}
                      simulation={selectedSku.latest_simulation}
                      currency={data.workspace.currency}
                    />
                  </div>
                </div>

                {selectedSku.latest_simulation && (
                  <PayoffMatrix
                    payoffMatrix={selectedSku.latest_simulation.payoff_matrix}
                    currency={data.workspace.currency}
                  />
                )}
              </div>
            )}

            {/* Read-Only Equilibrium Summary Table */}
            <section aria-label="Read-Only Equilibrium Summary">
              <h3 className="text-sm sm:text-base font-semibold text-slate-100 mb-3">
                Catalog Equilibrium Pricing Summary
              </h3>
              <div className="w-full overflow-x-auto rounded-xl border border-slate-800/90 bg-[#0d1424]">
                <table className="w-full min-w-[780px] text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-950/70 text-[11px] uppercase tracking-wider text-slate-400">
                      <th className="py-3 px-4 font-semibold">SKU / Product</th>
                      <th className="py-3 px-3 font-semibold text-right">Current Price</th>
                      <th className="py-3 px-3 font-semibold text-right">Min Safe Floor</th>
                      <th className="py-3 px-3 font-semibold text-right">Equilibrium Price</th>
                      <th className="py-3 px-3 font-semibold">Recommended Strategy</th>
                      <th className="py-3 px-3 font-semibold text-right">30d Profit Upside</th>
                      <th className="py-3 px-4 font-semibold">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {data.skus.map((sku) => {
                      const sim = sku.latest_simulation;
                      return (
                        <tr
                          key={sku.id}
                          onClick={() => setSelectedSkuId(sku.id)}
                          className={`cursor-pointer transition-colors ${
                            sku.id === selectedSku?.id
                              ? "bg-emerald-500/10"
                              : "hover:bg-slate-900/70"
                          }`}
                        >
                          <td className="py-3 px-4">
                            <div className="font-mono font-semibold text-slate-100">
                              {sku.sku}
                            </div>
                            <div className="text-slate-400">{sku.title}</div>
                          </td>
                          <td className="py-3 px-3 text-right tabular-nums text-slate-200">
                            {formatCurrency(sku.price, data.workspace.currency)} (
                            {formatPct(sku.current_gross_margin_pct, 1)})
                          </td>
                          <td className="py-3 px-3 text-right tabular-nums text-emerald-300 font-mono">
                            {formatCurrency(
                              sim?.min_safe_price ?? sku.min_safe_price,
                              data.workspace.currency
                            )}
                          </td>
                          <td className="py-3 px-3 text-right tabular-nums font-bold text-slate-100">
                            {formatCurrency(
                              sim?.recommended_price ?? sku.price,
                              data.workspace.currency
                            )}
                          </td>
                          <td className="py-3 px-3 text-emerald-300">
                            {sim
                              ? formatStrategyLabel(sim.equilibrium_strategy)
                              : "—"}
                          </td>
                          <td
                            className={`py-3 px-3 text-right tabular-nums font-semibold ${
                              (sim?.projected_30d_upside ?? 0) >= 0
                                ? "text-emerald-400"
                                : "text-rose-400"
                            }`}
                          >
                            {formatSignedCurrency(
                              sim?.projected_30d_upside ?? 0,
                              data.workspace.currency,
                              0
                            )}
                          </td>
                          <td className="py-3 px-4">
                            <span
                              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold capitalize ${getApprovalBadgeStyle(
                                sku.approval_status
                              )}`}
                            >
                              {sku.approval_status}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            <RivalWatchlist rivals={data.rivals} />
          </>
        ) : null}
      </main>
    </div>
  );
}
