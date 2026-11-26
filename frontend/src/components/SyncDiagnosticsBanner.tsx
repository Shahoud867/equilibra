"use client";

import { Activity, X } from "lucide-react";
import type { RivalSyncDiagnostic } from "@/lib/types";
import { getSyncStatusBadge } from "@/lib/format";

interface SyncDiagnosticsBannerProps {
  diagnostics: RivalSyncDiagnostic[];
  onDismiss: () => void;
}

export function SyncDiagnosticsBanner({
  diagnostics,
  onDismiss,
}: SyncDiagnosticsBannerProps) {
  if (!diagnostics || diagnostics.length === 0) {
    return null;
  }

  return (
    <section
      data-testid="sync-diagnostics"
      aria-label="Rival Sync Diagnostics"
      className="rounded-xl border border-sky-500/30 bg-[#0b1526] p-4 shadow-lg shadow-black/20"
    >
      <div className="flex items-center justify-between gap-3 mb-3">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-sky-400" />
          <h3 className="text-sm font-semibold text-slate-100">
            Live Rival Feed Sync Diagnostics ({diagnostics.length} stores)
          </h3>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss sync diagnostics"
          className="inline-flex items-center justify-center rounded-lg border border-slate-700/80 bg-slate-900 p-1 text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
        {diagnostics.map((diag) => {
          const badge = getSyncStatusBadge(diag.status);
          return (
            <div
              key={`${diag.rival_id}-${diag.rival_name}`}
              className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-100 truncate">
                  {diag.rival_name}
                </span>
                <span
                  className={`shrink-0 inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${badge.classes}`}
                >
                  {badge.label}
                </span>
              </div>
              <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-400 tabular-nums">
                <span>Fetched: {diag.products_fetched}</span>
                <span>Matched: {diag.snapshots_matched}</span>
                <span className="text-rose-300">
                  Promos: {diag.promos_detected}
                </span>
                <span className="text-amber-300">
                  OOS: {diag.stockouts_detected}
                </span>
              </div>
              {diag.error && (
                <p className="mt-1.5 text-[11px] text-amber-300/90 break-words">
                  Note: {diag.error}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
