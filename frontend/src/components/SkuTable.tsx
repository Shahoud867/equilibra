"use client";

import { useEffect, useRef, useState } from "react";
import { Check, CheckCircle2, Loader2, Save } from "lucide-react";
import type { EquilibriumStrategy, SKUOut } from "@/lib/types";
import {
  computeMinSafePrice,
  formatCurrency,
  formatPct,
  formatSignedCurrency,
  formatStrategyLabel,
  getApprovalBadgeStyle,
} from "@/lib/format";

interface SkuTableProps {
  skus: SKUOut[];
  selectedSkuId: number | null;
  currency: string;
  onSelectSku: (skuId: number) => void;
  onSaveCalibration: (
    skuId: number,
    cogs: number,
    minMarginFloorFraction: number
  ) => Promise<void>;
  onApproveSku: (
    skuId: number,
    approvedPrice: number,
    approvedStrategy: EquilibriumStrategy | null
  ) => Promise<void>;
}

interface DraftValues {
  cogs: string;
  floorPct: string;
}

function formatFloorPctInput(minMarginFloor: number): string {
  return String(Number((minMarginFloor * 100).toFixed(2)));
}

export function SkuTable({
  skus,
  selectedSkuId,
  currency,
  onSelectSku,
  onSaveCalibration,
  onApproveSku,
}: SkuTableProps) {
  const [drafts, setDrafts] = useState<Record<number, DraftValues>>({});
  const [savingId, setSavingId] = useState<number | null>(null);
  const [approvingId, setApprovingId] = useState<number | null>(null);
  const [savedNoticeId, setSavedNoticeId] = useState<number | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<number, string>>({});
  const syncedSourceRef = useRef<
    Record<number, { cogs: number; min_margin_floor: number }>
  >({});
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const prevSource = syncedSourceRef.current;
    const nextSource: Record<
      number,
      { cogs: number; min_margin_floor: number }
    > = {};
    const changedIds = new Set<number>();

    for (const s of skus) {
      nextSource[s.id] = {
        cogs: s.cogs,
        min_margin_floor: s.min_margin_floor,
      };
      const prev = prevSource[s.id];
      if (
        !prev ||
        prev.cogs !== s.cogs ||
        prev.min_margin_floor !== s.min_margin_floor
      ) {
        changedIds.add(s.id);
      }
    }

    syncedSourceRef.current = nextSource;

    setDrafts((prevDrafts) => {
      const nextDrafts: Record<number, DraftValues> = {};
      for (const s of skus) {
        if (changedIds.has(s.id) || !prevDrafts[s.id]) {
          nextDrafts[s.id] = {
            cogs: s.cogs.toFixed(2),
            floorPct: formatFloorPctInput(s.min_margin_floor),
          };
        } else {
          nextDrafts[s.id] = prevDrafts[s.id];
        }
      }
      return nextDrafts;
    });

    setRowErrors((prevErrors) => {
      const nextErrors: Record<number, string> = {};
      for (const s of skus) {
        if (!changedIds.has(s.id) && prevErrors[s.id]) {
          nextErrors[s.id] = prevErrors[s.id];
        }
      }
      return nextErrors;
    });
  }, [skus]);

  const updateDraft = (skuId: number, field: keyof DraftValues, val: string) => {
    setDrafts((prev) => ({
      ...prev,
      [skuId]: {
        cogs: prev[skuId]?.cogs ?? "0",
        floorPct: prev[skuId]?.floorPct ?? "35",
        [field]: val,
      },
    }));
    setRowErrors((prev) => {
      if (!prev[skuId]) return prev;
      const copy = { ...prev };
      delete copy[skuId];
      return copy;
    });
  };

  const handleSave = async (sku: SKUOut) => {
    const draft = drafts[sku.id];
    const cogsStr = (draft?.cogs ?? String(sku.cogs)).trim();
    const floorStr = (
      draft?.floorPct ?? formatFloorPctInput(sku.min_margin_floor)
    ).trim();

    if (cogsStr === "") {
      setRowErrors((prev) => ({
        ...prev,
        [sku.id]: "COGS cannot be empty.",
      }));
      return;
    }
    if (floorStr === "") {
      setRowErrors((prev) => ({
        ...prev,
        [sku.id]: "Margin floor % cannot be empty.",
      }));
      return;
    }

    const parsedCogs = Number(cogsStr);
    const parsedFloorPct = Number(floorStr);

    if (!Number.isFinite(parsedCogs) || parsedCogs < 0) {
      setRowErrors((prev) => ({
        ...prev,
        [sku.id]: "COGS must be a valid number >= 0.",
      }));
      return;
    }
    if (
      !Number.isFinite(parsedFloorPct) ||
      parsedFloorPct < 0 ||
      parsedFloorPct >= 100
    ) {
      setRowErrors((prev) => ({
        ...prev,
        [sku.id]: "Margin floor % must be between 0 and 99.9.",
      }));
      return;
    }

    setSavingId(sku.id);
    setRowErrors((prev) => {
      const copy = { ...prev };
      delete copy[sku.id];
      return copy;
    });

    try {
      await onSaveCalibration(sku.id, parsedCogs, parsedFloorPct / 100);
      if (!isMountedRef.current) return;
      setSavedNoticeId(sku.id);
      setTimeout(() => {
        if (!isMountedRef.current) return;
        setSavedNoticeId((cur) => (cur === sku.id ? null : cur));
      }, 2000);
    } catch (err) {
      if (!isMountedRef.current) return;
      const message =
        err instanceof Error ? err.message : "Failed to save calibration.";
      setRowErrors((prev) => ({ ...prev, [sku.id]: message }));
    } finally {
      if (isMountedRef.current) {
        setSavingId(null);
      }
    }
  };

  const handleApprove = async (sku: SKUOut) => {
    const sim = sku.latest_simulation;
    const minSafe =
      sim?.min_safe_price ??
      sku.min_safe_price ??
      computeMinSafePrice(sku.cogs, sku.min_margin_floor);
    const recPrice = sim?.recommended_price ?? sku.price;
    const approvedPrice = Math.max(recPrice, minSafe > 0 ? minSafe : 0.01);

    setApprovingId(sku.id);
    setRowErrors((prev) => {
      const copy = { ...prev };
      delete copy[sku.id];
      return copy;
    });

    try {
      await onApproveSku(
        sku.id,
        Number(approvedPrice.toFixed(2)),
        sim?.equilibrium_strategy ?? null
      );
    } catch (err) {
      if (!isMountedRef.current) return;
      const message =
        err instanceof Error ? err.message : "Failed to approve SKU.";
      setRowErrors((prev) => ({ ...prev, [sku.id]: message }));
    } finally {
      if (isMountedRef.current) {
        setApprovingId(null);
      }
    }
  };

  return (
    <section aria-label="SKU Equilibrium Action Table" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm sm:text-base font-semibold text-slate-100">
            SKU Equilibrium Action & Calibration Table
          </h3>
          <p className="text-xs text-slate-400">
            Click any SKU row to inspect its 50-round convergence & payoff matrix. Edit COGS or margin floor to re-run Profit Guard.
          </p>
        </div>
      </div>

      <div className="w-full overflow-x-auto rounded-xl border border-slate-800/90 bg-[#0d1424] shadow-lg shadow-black/20">
        <table
          data-testid="sku-table"
          className="w-full min-w-[960px] text-left text-xs border-collapse"
        >
          <thead>
            <tr className="border-b border-slate-800 bg-slate-950/70 text-[11px] uppercase tracking-wider text-slate-400">
              <th className="py-3 px-4 font-semibold">SKU / Product</th>
              <th className="py-3 px-3 font-semibold text-right">Current Price</th>
              <th className="py-3 px-3 font-semibold">COGS ({currency})</th>
              <th className="py-3 px-3 font-semibold">Min Floor %</th>
              <th className="py-3 px-3 font-semibold text-right">Min Safe Floor</th>
              <th className="py-3 px-3 font-semibold text-right">Recommended</th>
              <th className="py-3 px-3 font-semibold text-right">30d Upside</th>
              <th className="py-3 px-3 font-semibold">Status</th>
              <th className="py-3 px-4 font-semibold text-right">Owner Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {skus.length === 0 ? (
              <tr>
                <td
                  colSpan={9}
                  className="py-8 px-4 text-center text-sm text-slate-400"
                >
                  No SKUs in this workspace yet. Import a CSV/JSON catalog to begin.
                </td>
              </tr>
            ) : (
              skus.map((sku) => {
                const isSelected = sku.id === selectedSkuId;
                const draft = drafts[sku.id] ?? {
                  cogs: sku.cogs.toFixed(2),
                  floorPct: formatFloorPctInput(sku.min_margin_floor),
                };
                const sim = sku.latest_simulation;
                const draftCogsTrim = draft.cogs.trim();
                const draftFloorTrim = draft.floorPct.trim();
                const draftCogsNum =
                  draftCogsTrim === "" ? NaN : Number(draftCogsTrim);
                const draftFloorNum =
                  draftFloorTrim === "" ? NaN : Number(draftFloorTrim) / 100;
                const previewMinSafe =
                  Number.isFinite(draftCogsNum) &&
                  Number.isFinite(draftFloorNum) &&
                  draftCogsNum >= 0 &&
                  draftFloorNum >= 0 &&
                  draftFloorNum < 1
                    ? computeMinSafePrice(draftCogsNum, draftFloorNum)
                    : sku.min_safe_price ?? 0;

                const recPrice = sim?.recommended_price ?? sku.price;
                const upside = sim?.projected_30d_upside ?? 0;
                const isSaving = savingId === sku.id;
                const isApproving = approvingId === sku.id;
                const rowError = rowErrors[sku.id];

                return (
                  <tr
                    key={sku.id}
                    data-testid={`sku-row-${sku.sku}`}
                    onClick={() => onSelectSku(sku.id)}
                    className={`transition-colors cursor-pointer ${
                      isSelected
                        ? "bg-emerald-500/10 hover:bg-emerald-500/15"
                        : "hover:bg-slate-900/80"
                    }`}
                  >
                    <td className="py-3 px-4 align-top">
                      <div className="flex items-center gap-2">
                        <span
                          className={`h-2 w-2 rounded-full shrink-0 ${
                            isSelected ? "bg-emerald-400" : "bg-slate-600"
                          }`}
                        />
                        <div>
                          <div className="font-mono font-semibold text-slate-100">
                            {sku.sku}
                          </div>
                          <div className="text-slate-300 font-medium">
                            {sku.title}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {sku.variant_title} · {sku.monthly_baseline_units} units/mo
                          </div>
                          {rowError && (
                            <div className="mt-1 text-[11px] text-rose-400 font-medium">
                              {rowError}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>

                    <td className="py-3 px-3 text-right align-top tabular-nums">
                      <div className="font-semibold text-slate-100">
                        {formatCurrency(sku.price, currency)}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {formatPct(sku.current_gross_margin_pct, 1)} GM
                      </div>
                    </td>

                    <td
                      className="py-3 px-3 align-top"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        data-testid={`cogs-input-${sku.sku}`}
                        aria-label={`COGS for ${sku.sku}`}
                        type="number"
                        step="0.01"
                        min="0"
                        value={draft.cogs}
                        onChange={(e) =>
                          updateDraft(sku.id, "cogs", e.target.value)
                        }
                        className="w-24 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-mono text-slate-100 tabular-nums focus:border-sky-500 focus:outline-none"
                      />
                    </td>

                    <td
                      className="py-3 px-3 align-top"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="flex items-center gap-1">
                        <input
                          data-testid={`floor-input-${sku.sku}`}
                          aria-label={`Minimum margin floor percent for ${sku.sku}`}
                          type="number"
                          step="any"
                          min="0"
                          max="99.9"
                          value={draft.floorPct}
                          onChange={(e) =>
                            updateDraft(sku.id, "floorPct", e.target.value)
                          }
                          className="w-16 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-mono text-slate-100 tabular-nums focus:border-sky-500 focus:outline-none"
                        />
                        <span className="text-slate-400">%</span>
                      </div>
                    </td>

                    <td className="py-3 px-3 text-right align-top tabular-nums font-mono text-emerald-300">
                      {formatCurrency(previewMinSafe, currency)}
                    </td>

                    <td className="py-3 px-3 text-right align-top tabular-nums">
                      <div className="font-bold text-slate-100">
                        {formatCurrency(recPrice, currency)}
                      </div>
                      {sim && (
                        <div className="text-[10px] text-emerald-300/90">
                          {formatStrategyLabel(sim.equilibrium_strategy)}
                        </div>
                      )}
                    </td>

                    <td
                      className={`py-3 px-3 text-right align-top font-semibold tabular-nums ${
                        upside >= 0 ? "text-emerald-400" : "text-rose-400"
                      }`}
                    >
                      {formatSignedCurrency(upside, currency, 0)}
                    </td>

                    <td className="py-3 px-3 align-top">
                      <span
                        data-testid={`sku-status-${sku.sku}`}
                        className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold capitalize ${getApprovalBadgeStyle(
                          sku.approval_status
                        )}`}
                      >
                        {sku.approval_status}
                      </span>
                      {sku.approved_price !== null &&
                        sku.approval_status === "approved" && (
                          <div className="mt-1 text-[10px] font-mono text-slate-400 tabular-nums">
                            @ {formatCurrency(sku.approved_price, currency)}
                          </div>
                        )}
                    </td>

                    <td
                      className="py-3 px-4 text-right align-top"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          data-testid={`save-calibration-${sku.sku}`}
                          onClick={() => handleSave(sku)}
                          disabled={isSaving || isApproving}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 hover:border-slate-600 disabled:opacity-50 transition-colors cursor-pointer"
                        >
                          {isSaving ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : savedNoticeId === sku.id ? (
                            <Check className="h-3.5 w-3.5 text-emerald-400" />
                          ) : (
                            <Save className="h-3.5 w-3.5 text-sky-400" />
                          )}
                          {savedNoticeId === sku.id ? "Saved" : "Save"}
                        </button>

                        <button
                          type="button"
                          data-testid={`approve-sku-${sku.sku}`}
                          onClick={() => handleApprove(sku)}
                          disabled={isApproving || isSaving}
                          className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                            sku.approval_status === "approved"
                              ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                              : "border-emerald-500 bg-emerald-600 text-white hover:bg-emerald-500"
                          }`}
                        >
                          {isApproving ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <CheckCircle2 className="h-3.5 w-3.5" />
                          )}
                          {sku.approval_status === "approved"
                            ? "Approved"
                            : "Approve"}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
