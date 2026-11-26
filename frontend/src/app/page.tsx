"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Download,
  ExternalLink,
  FileUp,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import {
  approveSku,
  downloadPlaybook,
  getWorkspace,
  listWorkspaces,
  runSkuWhatIf,
  simulateWorkspace,
  syncRivals,
  updateSku,
} from "@/lib/api";
import type {
  EquilibriumStrategy,
  RivalSyncDiagnostic,
  SimulationOut,
  SKUImportResponse,
  WorkspaceDetailResponse,
  WorkspaceSummary,
} from "@/lib/types";
import { ConvergenceChart } from "@/components/ConvergenceChart";
import { ImportCatalogModal } from "@/components/ImportCatalogModal";
import { KpiBar } from "@/components/KpiBar";
import { OnboardingModal } from "@/components/OnboardingModal";
import { PayoffMatrix } from "@/components/PayoffMatrix";
import { RivalWatchlist } from "@/components/RivalWatchlist";
import { SkuTable } from "@/components/SkuTable";
import { SyncDiagnosticsBanner } from "@/components/SyncDiagnosticsBanner";
import { WhatIfSimulator } from "@/components/WhatIfSimulator";
import { WhyBehindMove } from "@/components/WhyBehindMove";

export default function WarRoomDashboardPage() {
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [detail, setDetail] = useState<WorkspaceDetailResponse | null>(null);
  const [selectedSkuId, setSelectedSkuId] = useState<number | null>(null);

  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [isSwitchingWorkspace, setIsSwitchingWorkspace] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionBanner, setActionBanner] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  const [isSyncing, setIsSyncing] = useState(false);
  const [isSimulatingAll, setIsSimulatingAll] = useState(false);
  const [isExporting, setIsExporting] = useState<"csv" | "json" | null>(null);
  const [diagnostics, setDiagnostics] = useState<RivalSyncDiagnostic[]>([]);

  const [isOnboardingOpen, setIsOnboardingOpen] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);

  // What-If transient state
  const [whatIfPct, setWhatIfPct] = useState<number>(0);
  const [whatIfStockout, setWhatIfStockout] = useState<boolean>(false);
  const [isWhatIfLoading, setIsWhatIfLoading] = useState<boolean>(false);
  const [whatIfError, setWhatIfError] = useState<string | null>(null);
  const [whatIfSimBySku, setWhatIfSimBySku] = useState<
    Record<number, SimulationOut>
  >({});

  const whatIfTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const whatIfAbortRef = useRef<AbortController | null>(null);
  const whatIfReqSeqRef = useRef<number>(0);
  const workspaceReqSeqRef = useRef<number>(0);
  const activeWorkspaceIdRef = useRef<number | null>(null);
  const activeSelectedSkuIdRef = useRef<number | null>(null);
  const isSwitchingWorkspaceRef = useRef<boolean>(false);

  const cancelPendingWhatIf = useCallback(() => {
    whatIfReqSeqRef.current += 1;
    if (whatIfTimerRef.current) {
      clearTimeout(whatIfTimerRef.current);
      whatIfTimerRef.current = null;
    }
    if (whatIfAbortRef.current) {
      whatIfAbortRef.current.abort();
      whatIfAbortRef.current = null;
    }
    setIsWhatIfLoading(false);
  }, []);

  const applyWorkspaceDetail = useCallback(
    (nextDetail: WorkspaceDetailResponse, preferredSkuId?: number | null) => {
      cancelPendingWhatIf();
      const skus = nextDetail.skus;
      const resolvedSkuId =
        skus.length === 0
          ? null
          : preferredSkuId && skus.some((s) => s.id === preferredSkuId)
            ? preferredSkuId
            : skus[0].id;

      activeWorkspaceIdRef.current = nextDetail.workspace.id;
      activeSelectedSkuIdRef.current = resolvedSkuId;

      setDetail(nextDetail);
      setDiagnostics(nextDetail.sync_diagnostics ?? []);
      setWhatIfPct(0);
      setWhatIfStockout(false);
      setWhatIfError(null);
      setWhatIfSimBySku({});
      setSelectedSkuId(resolvedSkuId);
    },
    [cancelPendingWhatIf]
  );

  const loadInitialData = useCallback(async () => {
    const reqSeq = ++workspaceReqSeqRef.current;
    setIsInitialLoading(true);
    setLoadError(null);
    try {
      const list = await listWorkspaces();
      if (workspaceReqSeqRef.current !== reqSeq) return;
      setWorkspaces(list);
      if (list.length === 0) {
        activeWorkspaceIdRef.current = null;
        activeSelectedSkuIdRef.current = null;
        setDetail(null);
        setSelectedSkuId(null);
        setIsImportOpen(false);
        return;
      }

      const params =
        typeof window !== "undefined"
          ? new URLSearchParams(window.location.search)
          : null;
      const requestedSlug = params?.get("workspace");
      const target =
        list.find((w) => w.slug === requestedSlug) ?? list[0];

      const wsDetail = await getWorkspace(target.slug);
      if (workspaceReqSeqRef.current !== reqSeq) return;
      applyWorkspaceDetail(wsDetail);
    } catch (err) {
      if (workspaceReqSeqRef.current !== reqSeq) return;
      setLoadError(
        err instanceof Error
          ? err.message
          : "Failed to load Equilibra workspaces."
      );
    } finally {
      if (workspaceReqSeqRef.current === reqSeq) {
        setIsInitialLoading(false);
      }
    }
  }, [applyWorkspaceDetail]);

  useEffect(() => {
    void loadInitialData();
    return () => {
      if (whatIfTimerRef.current) clearTimeout(whatIfTimerRef.current);
      if (whatIfAbortRef.current) whatIfAbortRef.current.abort();
    };
  }, [loadInitialData]);

  const selectedSku = useMemo(() => {
    if (!detail || detail.skus.length === 0) return null;
    return (
      detail.skus.find((s) => s.id === selectedSkuId) ?? detail.skus[0]
    );
  }, [detail, selectedSkuId]);

  const isWhatIfRiskActive = Boolean(
    selectedSku &&
      whatIfSimBySku[selectedSku.id] &&
      (whatIfPct !== 0 || whatIfStockout)
  );

  const activeSimulation = useMemo(() => {
    if (!selectedSku) return null;
    return whatIfPct !== 0 || whatIfStockout
      ? (whatIfSimBySku[selectedSku.id] ?? selectedSku.latest_simulation)
      : selectedSku.latest_simulation;
  }, [selectedSku, whatIfSimBySku, whatIfPct, whatIfStockout]);

  const effectiveKpis = useMemo(() => {
    if (!detail) return null;
    if (
      selectedSku &&
      whatIfSimBySku[selectedSku.id] &&
      (whatIfPct !== 0 || whatIfStockout)
    ) {
      return {
        ...detail.kpis,
        price_war_risk_score:
          whatIfSimBySku[selectedSku.id].price_war_risk_score,
      };
    }
    return detail.kpis;
  }, [detail, selectedSku, whatIfSimBySku, whatIfPct, whatIfStockout]);

  const handleWorkspaceChange = async (slug: string) => {
    if (!slug) return;
    cancelPendingWhatIf();
    const reqSeq = ++workspaceReqSeqRef.current;
    isSwitchingWorkspaceRef.current = true;
    setIsSwitchingWorkspace(true);
    setIsImportOpen(false);
    setIsSyncing(false);
    setIsSimulatingAll(false);
    setIsExporting(null);
    setActionBanner(null);
    try {
      const wsDetail = await getWorkspace(slug);
      if (workspaceReqSeqRef.current !== reqSeq) return;
      applyWorkspaceDetail(wsDetail);
    } catch (err) {
      if (workspaceReqSeqRef.current !== reqSeq) return;
      setActionBanner({
        type: "error",
        message:
          err instanceof Error ? err.message : "Failed to switch workspace.",
      });
    } finally {
      if (workspaceReqSeqRef.current === reqSeq) {
        isSwitchingWorkspaceRef.current = false;
        setIsSwitchingWorkspace(false);
      }
    }
  };

  const handleSelectSku = (skuId: number) => {
    cancelPendingWhatIf();
    activeSelectedSkuIdRef.current = skuId;
    setSelectedSkuId(skuId);
    setWhatIfSimBySku({});
    setWhatIfPct(0);
    setWhatIfStockout(false);
    setWhatIfError(null);
  };

  const scheduleWhatIf = (
    skuId: number,
    nextPct: number,
    nextStockout: boolean
  ) => {
    setWhatIfPct(nextPct);
    setWhatIfStockout(nextStockout);
    setWhatIfError(null);

    if (whatIfTimerRef.current) {
      clearTimeout(whatIfTimerRef.current);
    }
    if (whatIfAbortRef.current) {
      whatIfAbortRef.current.abort();
    }

    const reqSeq = workspaceReqSeqRef.current;
    const wiSeq = ++whatIfReqSeqRef.current;
    whatIfTimerRef.current = setTimeout(async () => {
      if (
        workspaceReqSeqRef.current !== reqSeq ||
        whatIfReqSeqRef.current !== wiSeq
      ) {
        return;
      }
      const controller = new AbortController();
      whatIfAbortRef.current = controller;
      setIsWhatIfLoading(true);
      try {
        const sim = await runSkuWhatIf(
          skuId,
          {
            what_if_discount_pct: nextPct,
            rounds: 50,
            simulate_rival_stockout: nextStockout,
            persist: false,
          },
          controller.signal
        );
        if (
          workspaceReqSeqRef.current !== reqSeq ||
          whatIfReqSeqRef.current !== wiSeq
        ) {
          return;
        }
        if (nextPct === 0 && !nextStockout) {
          setDetail((prev) => {
            if (!prev || prev.workspace.id !== sim.workspace_id) return prev;
            return {
              ...prev,
              skus: prev.skus.map((s) =>
                s.id === skuId ? { ...s, latest_simulation: sim } : s
              ),
            };
          });
          setWhatIfSimBySku((prev) => {
            if (!prev[skuId]) return prev;
            const copy = { ...prev };
            delete copy[skuId];
            return copy;
          });
        } else {
          if (activeWorkspaceIdRef.current !== sim.workspace_id) return;
          setWhatIfSimBySku((prev) => ({ ...prev, [skuId]: sim }));
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        if (
          workspaceReqSeqRef.current !== reqSeq ||
          whatIfReqSeqRef.current !== wiSeq
        ) {
          return;
        }
        setWhatIfError(
          err instanceof Error ? err.message : "What-If simulation failed."
        );
      } finally {
        if (whatIfAbortRef.current === controller) {
          whatIfAbortRef.current = null;
          setIsWhatIfLoading(false);
        }
      }
    }, 200);
  };

  const handleSyncRivals = async () => {
    if (!detail) return;
    const reqSeq = workspaceReqSeqRef.current;
    cancelPendingWhatIf();
    setIsSyncing(true);
    setActionBanner(null);
    try {
      const res = await syncRivals(detail.workspace.id, {});
      if (
        workspaceReqSeqRef.current !== reqSeq ||
        activeWorkspaceIdRef.current !== res.workspace.workspace.id
      ) {
        return;
      }
      applyWorkspaceDetail(res.workspace, activeSelectedSkuIdRef.current);
      setDiagnostics(res.sync_diagnostics);
      setActionBanner({
        type: "success",
        message: `Synced ${res.sync_diagnostics.length} rival feeds and re-computed Nash equilibrium.`,
      });
    } catch (err) {
      if (workspaceReqSeqRef.current !== reqSeq) return;
      setActionBanner({
        type: "error",
        message:
          err instanceof Error ? err.message : "Failed to sync rival feeds.",
      });
    } finally {
      if (workspaceReqSeqRef.current === reqSeq) {
        setIsSyncing(false);
      }
    }
  };

  const handleSimulateWorkspace = async () => {
    if (!detail) return;
    const reqSeq = workspaceReqSeqRef.current;
    cancelPendingWhatIf();
    setIsSimulatingAll(true);
    setActionBanner(null);
    try {
      const updated = await simulateWorkspace(detail.workspace.id, {
        what_if_discount_pct: 0,
        rounds: 50,
      });
      if (
        workspaceReqSeqRef.current !== reqSeq ||
        activeWorkspaceIdRef.current !== updated.workspace.id
      ) {
        return;
      }
      applyWorkspaceDetail(updated, activeSelectedSkuIdRef.current);
      setActionBanner({
        type: "success",
        message: "Re-ran 50-round game-theoretic simulation for all SKUs.",
      });
    } catch (err) {
      if (workspaceReqSeqRef.current !== reqSeq) return;
      setActionBanner({
        type: "error",
        message:
          err instanceof Error
            ? err.message
            : "Failed to run workspace simulation.",
      });
    } finally {
      if (workspaceReqSeqRef.current === reqSeq) {
        setIsSimulatingAll(false);
      }
    }
  };

  const handleSaveCalibration = async (
    skuId: number,
    cogs: number,
    minMarginFloorFraction: number
  ) => {
    const reqSeq = workspaceReqSeqRef.current;
    if (activeSelectedSkuIdRef.current === skuId) {
      cancelPendingWhatIf();
    }
    const res = await updateSku(skuId, {
      cogs,
      min_margin_floor: minMarginFloorFraction,
    });
    if (
      workspaceReqSeqRef.current !== reqSeq ||
      activeWorkspaceIdRef.current !== res.sku.workspace_id
    ) {
      return;
    }
    if (activeSelectedSkuIdRef.current === skuId) {
      cancelPendingWhatIf();
      setWhatIfPct(0);
      setWhatIfStockout(false);
      setWhatIfError(null);
    }
    setDetail((prev) => {
      if (!prev || prev.workspace.id !== res.sku.workspace_id) return prev;
      return {
        ...prev,
        kpis: res.kpis,
        skus: prev.skus.map((s) => (s.id === skuId ? res.sku : s)),
      };
    });
    setWhatIfSimBySku((prev) => {
      if (!prev[skuId]) return prev;
      const copy = { ...prev };
      delete copy[skuId];
      return copy;
    });
    setActionBanner({
      type: "success",
      message: `Saved COGS & Profit Guard floor for ${res.sku.sku}.`,
    });
  };

  const handleApproveSku = async (
    skuId: number,
    approvedPrice: number,
    approvedStrategy: EquilibriumStrategy | null
  ) => {
    const reqSeq = workspaceReqSeqRef.current;
    const res = await approveSku(skuId, {
      status: "approved",
      approved_price: approvedPrice,
      approved_strategy: approvedStrategy,
    });
    if (
      workspaceReqSeqRef.current !== reqSeq ||
      activeWorkspaceIdRef.current !== res.sku.workspace_id
    ) {
      return;
    }
    setDetail((prev) => {
      if (!prev || prev.workspace.id !== res.sku.workspace_id) return prev;
      return {
        ...prev,
        kpis: res.kpis,
        skus: prev.skus.map((s) => (s.id === skuId ? res.sku : s)),
      };
    });
    setActionBanner({
      type: "success",
      message: `Approved ${res.sku.sku} at ${res.sku.approved_price?.toFixed(2)}.`,
    });
  };

  const handleExport = async (format: "csv" | "json") => {
    if (!detail) return;
    const reqSeq = workspaceReqSeqRef.current;
    setIsExporting(format);
    setActionBanner(null);
    try {
      const filename = await downloadPlaybook(detail.workspace.id, format, "all");
      if (workspaceReqSeqRef.current !== reqSeq) return;
      setActionBanner({
        type: "success",
        message: `Downloaded ${filename}`,
      });
    } catch (err) {
      if (workspaceReqSeqRef.current !== reqSeq) return;
      setActionBanner({
        type: "error",
        message:
          err instanceof Error ? err.message : `Failed to export ${format}.`,
      });
    } finally {
      if (workspaceReqSeqRef.current === reqSeq) {
        setIsExporting(null);
      }
    }
  };

  const handleWorkspaceCreated = useCallback(
    async (created: WorkspaceDetailResponse) => {
      const reqSeq = ++workspaceReqSeqRef.current;
      isSwitchingWorkspaceRef.current = false;
      setIsInitialLoading(false);
      setIsSwitchingWorkspace(false);
      setLoadError(null);
      setIsOnboardingOpen(false);
      setIsImportOpen(false);
      const createdSummary: WorkspaceSummary = {
        id: created.workspace.id,
        slug: created.workspace.slug,
        name: created.workspace.name,
        vertical: created.workspace.vertical,
        store_url: created.workspace.store_url,
        currency: created.workspace.currency,
        sku_count: created.skus.length,
        rival_count: created.rivals.length,
        kpis: created.kpis,
        created_at: created.workspace.created_at,
        updated_at: created.workspace.updated_at,
      };
      setWorkspaces((prev) =>
        prev.some(
          (w) => w.id === createdSummary.id || w.slug === createdSummary.slug
        )
          ? prev.map((w) => (w.id === createdSummary.id ? createdSummary : w))
          : [...prev, createdSummary]
      );
      applyWorkspaceDetail(created);
      setActionBanner({
        type: "success",
        message: `Created workspace "${created.workspace.name}" and simulated ${created.skus.length} SKUs.`,
      });
      try {
        const refreshedList = await listWorkspaces();
        if (workspaceReqSeqRef.current !== reqSeq) return;
        setWorkspaces(refreshedList);
      } catch {
        // Keep created workspace active even if summary refresh fails
      }
    },
    [applyWorkspaceDetail]
  );

  const handleCatalogImported = useCallback(
    (result: SKUImportResponse) => {
      if (
        isSwitchingWorkspaceRef.current ||
        activeWorkspaceIdRef.current !== result.workspace.workspace.id
      ) {
        return;
      }
      applyWorkspaceDetail(result.workspace, activeSelectedSkuIdRef.current);
      setActionBanner({
        type: "success",
        message: `Catalog import complete: ${result.created_count} created, ${result.updated_count} updated.`,
      });
    },
    [applyWorkspaceDetail]
  );

  return (
    <div className="min-h-screen bg-[#060a13] text-slate-100 overflow-x-hidden">
      {/* Top War-Room Header */}
      <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-[#060a13]/95 backdrop-blur-md">
        <div className="max-w-[1440px] mx-auto px-3 sm:px-6 lg:px-8 py-3.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex items-center justify-between gap-3 min-w-0">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500 to-sky-600 text-white font-black text-base shadow-lg shadow-emerald-950/50">
                E
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h1 className="text-base sm:text-lg font-bold tracking-tight text-slate-100 truncate">
                    Equilibra War-Room
                  </h1>
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-emerald-300">
                    <ShieldCheck className="h-3 w-3" />
                    Agents 1–5 Active
                  </span>
                </div>
                <p className="text-[11px] text-slate-400 truncate">
                  Live Shopify Intel → Bayesian Profiles → 50-Round Nash Equilibrium → Profit Guard
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isInitialLoading ? (
              <div
                aria-label="Loading workspaces"
                className="w-full sm:w-auto min-w-[220px] rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-400 opacity-50"
              >
                Loading workspaces…
              </div>
            ) : (
              <select
                data-testid="workspace-switcher"
                aria-label="Select Workspace"
                value={detail?.workspace.slug ?? ""}
                onChange={(e) => handleWorkspaceChange(e.target.value)}
                disabled={isSwitchingWorkspace || workspaces.length === 0}
                className="w-full sm:w-auto sm:max-w-[320px] min-w-[220px] truncate rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-100 focus:border-emerald-500 focus:outline-none disabled:opacity-50 cursor-pointer"
              >
                {workspaces.length === 0 ? (
                  <option value="">No workspaces loaded</option>
                ) : (
                  workspaces.map((ws) => (
                    <option key={ws.id} value={ws.slug}>
                      {ws.name} ({ws.vertical})
                    </option>
                  ))
                )}
              </select>
            )}

            <button
              type="button"
              data-testid="sync-rivals-btn"
              onClick={handleSyncRivals}
              disabled={!detail || isSyncing || isSwitchingWorkspace}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 hover:border-slate-600 disabled:opacity-50 transition-colors cursor-pointer"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 text-sky-400 ${
                  isSyncing ? "animate-spin" : ""
                }`}
              />
              {isSyncing ? "Syncing…" : "Sync Rivals"}
            </button>

            <button
              type="button"
              data-testid="import-catalog-btn"
              onClick={() => setIsImportOpen(true)}
              disabled={!detail || isSwitchingWorkspace}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 hover:border-slate-600 disabled:opacity-50 transition-colors cursor-pointer"
            >
              <FileUp className="h-3.5 w-3.5 text-indigo-400" />
              Import CSV/JSON
            </button>

            <button
              type="button"
              data-testid="new-workspace-btn"
              onClick={() => setIsOnboardingOpen(true)}
              disabled={isInitialLoading || isSwitchingWorkspace}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              New Workspace
            </button>

            {isSwitchingWorkspace ? (
              <button
                type="button"
                data-testid="client-preview-link"
                disabled
                aria-disabled="true"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-500 opacity-50 cursor-not-allowed"
              >
                Client Preview
                <ExternalLink className="h-3.5 w-3.5" />
              </button>
            ) : detail ? (
              <Link
                data-testid="client-preview-link"
                href={`/preview/${encodeURIComponent(detail.workspace.slug)}`}
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-2 text-xs font-semibold text-sky-300 hover:bg-sky-500/25 transition-colors"
              >
                Client Preview
                <ExternalLink className="h-3.5 w-3.5" />
              </Link>
            ) : (
              <Link
                data-testid="client-preview-link"
                href="/preview/apex-vitality-supplements"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-400 hover:text-slate-200 transition-colors"
              >
                Client Preview
                <ExternalLink className="h-3.5 w-3.5" />
              </Link>
            )}
          </div>
        </div>
      </header>

      <main className="max-w-[1440px] mx-auto px-3 sm:px-6 lg:px-8 py-5 sm:py-6 space-y-6">
        {actionBanner && (
          <div
            className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs ${
              actionBanner.type === "success"
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                : "border-rose-500/30 bg-rose-500/10 text-rose-300"
            }`}
          >
            <span>{actionBanner.message}</span>
            <button
              type="button"
              onClick={() => setActionBanner(null)}
              className="text-current opacity-70 hover:opacity-100 underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        <SyncDiagnosticsBanner
          diagnostics={diagnostics}
          onDismiss={() => setDiagnostics([])}
        />

        {isInitialLoading ? (
          <div className="rounded-2xl border border-slate-800 bg-[#0d1424] p-12 flex flex-col items-center justify-center text-center">
            <Loader2 className="h-8 w-8 animate-spin text-emerald-400 mb-3" />
            <p className="text-sm font-semibold text-slate-200">
              Loading Equilibra War-Room…
            </p>
            <p className="mt-1 text-xs text-slate-400">
              Connecting to FastAPI backend and hydrating pre-seeded D2C workspaces
            </p>
          </div>
        ) : isSwitchingWorkspace ? (
          <div
            data-testid="workspace-switching-state"
            className="rounded-2xl border border-slate-800 bg-[#0d1424] p-12 flex flex-col items-center justify-center text-center"
          >
            <Loader2 className="h-8 w-8 animate-spin text-emerald-400 mb-3" />
            <p className="text-sm font-semibold text-slate-200">
              Switching Workspace…
            </p>
            <p className="mt-1 text-xs text-slate-400">
              Loading SKU catalog, rival intelligence, and 50-round equilibrium
            </p>
          </div>
        ) : loadError ? (
          <div className="rounded-2xl border border-rose-500/30 bg-[#0d1424] p-8 text-center max-w-xl mx-auto">
            <AlertCircle className="h-8 w-8 text-rose-400 mx-auto mb-3" />
            <h2 className="text-base font-semibold text-slate-100">
              Unable to Load War-Room Data
            </h2>
            <p className="mt-1.5 text-xs text-rose-300">{loadError}</p>
            <button
              type="button"
              onClick={() => void loadInitialData()}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry Connection
            </button>
          </div>
        ) : !detail ? (
          <div className="rounded-2xl border border-slate-800 bg-[#0d1424] p-10 text-center max-w-xl mx-auto">
            <Layers className="h-8 w-8 text-emerald-400 mx-auto mb-3" />
            <h2 className="text-base font-semibold text-slate-100">
              No Workspaces Found
            </h2>
            <p className="mt-1.5 text-xs text-slate-400">
              Launch the 60-second onboarding flow to add your brand catalog and rival Shopify stores.
            </p>
            <button
              type="button"
              onClick={() => setIsOnboardingOpen(true)}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Create First Workspace
            </button>
          </div>
        ) : (
          <>
            {/* Workspace Context & Playbook Export Strip */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/80 bg-[#0d1424]/70 px-4 py-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base sm:text-lg font-bold text-slate-100">
                    {detail.workspace.name}
                  </h2>
                  <span className="rounded-full border border-slate-700 bg-slate-900 px-2.5 py-0.5 text-[11px] text-slate-300">
                    {detail.workspace.vertical} · {detail.workspace.currency}
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-0.5">
                  {detail.skus.length} SKUs · {detail.rivals.length} Tracked Rivals · Market Vol:{" "}
                  {detail.workspace.monthly_market_volume.toLocaleString()}/mo
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleSimulateWorkspace}
                  disabled={isSimulatingAll || isSwitchingWorkspace}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                >
                  {isSimulatingAll ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5 text-emerald-400" />
                  )}
                  Re-Run All Simulations
                </button>

                <button
                  type="button"
                  data-testid="export-csv-btn"
                  onClick={() => void handleExport("csv")}
                  disabled={isExporting !== null}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5 text-emerald-400" />
                  {isExporting === "csv" ? "Exporting…" : "Export Playbook CSV"}
                </button>

                <button
                  type="button"
                  data-testid="export-json-btn"
                  onClick={() => void handleExport("json")}
                  disabled={isExporting !== null}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5 text-sky-400" />
                  {isExporting === "json" ? "Exporting…" : "Export Playbook JSON"}
                </button>
              </div>
            </div>

            {/* Executive KPI Bar */}
            <KpiBar
              kpis={effectiveKpis ?? detail.kpis}
              currency={detail.workspace.currency}
              isWhatIfRisk={isWhatIfRiskActive}
            />

            {/* Selected SKU War-Room Analysis */}
            {selectedSku && (
              <div className="space-y-6">
                <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
                  <div className="xl:col-span-7 min-w-0 space-y-5">
                    <WhatIfSimulator
                      skuCode={selectedSku.sku}
                      discountPct={whatIfPct}
                      simulateStockout={whatIfStockout}
                      simulatedRiskScore={
                        activeSimulation?.price_war_risk_score ?? null
                      }
                      isWhatIfActive={isWhatIfRiskActive}
                      isLoading={isWhatIfLoading}
                      error={whatIfError}
                      onChangeDiscount={(pct) =>
                        scheduleWhatIf(selectedSku.id, pct, whatIfStockout)
                      }
                      onToggleStockout={(enabled) =>
                        scheduleWhatIf(selectedSku.id, whatIfPct, enabled)
                      }
                      onReset={() => scheduleWhatIf(selectedSku.id, 0, false)}
                    />
                    <ConvergenceChart
                      simulation={activeSimulation}
                      currency={detail.workspace.currency}
                      skuCode={selectedSku.sku}
                    />
                  </div>

                  <div className="xl:col-span-5 min-w-0">
                    <WhyBehindMove
                      sku={selectedSku}
                      simulation={activeSimulation}
                      currency={detail.workspace.currency}
                    />
                  </div>
                </div>

                {activeSimulation && (
                  <PayoffMatrix
                    payoffMatrix={activeSimulation.payoff_matrix}
                    currency={detail.workspace.currency}
                  />
                )}
              </div>
            )}

            {/* SKU Action & Calibration Table */}
            <SkuTable
              key={detail.workspace.id}
              skus={detail.skus}
              selectedSkuId={selectedSku?.id ?? null}
              currency={detail.workspace.currency}
              onSelectSku={handleSelectSku}
              onSaveCalibration={handleSaveCalibration}
              onApproveSku={handleApproveSku}
            />

            {/* Rival Watchlist */}
            <RivalWatchlist rivals={detail.rivals} />
          </>
        )}
      </main>

      <OnboardingModal
        isOpen={isOnboardingOpen}
        onClose={() => setIsOnboardingOpen(false)}
        onCreated={handleWorkspaceCreated}
      />

      {detail && !isSwitchingWorkspace && (
        <ImportCatalogModal
          key={detail.workspace.id}
          workspaceId={detail.workspace.id}
          workspaceName={detail.workspace.name}
          isOpen={isImportOpen}
          onClose={() => setIsImportOpen(false)}
          onImported={handleCatalogImported}
        />
      )}
    </div>
  );
}
