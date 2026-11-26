"use client";

import { Eye, ExternalLink, Radar } from "lucide-react";
import type { RivalOut } from "@/lib/types";
import {
  formatPct,
  formatProfileLabel,
  getProfileBadgeStyle,
  getSyncStatusBadge,
} from "@/lib/format";

interface RivalWatchlistProps {
  rivals: RivalOut[];
}

export function RivalWatchlist({ rivals }: RivalWatchlistProps) {
  return (
    <section
      aria-label="Rival Watchlist"
      className="rounded-xl border border-slate-800/90 bg-[#0d1424] p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-sky-500/15 text-sky-300 border border-sky-500/30">
            <Radar className="h-4 w-4" />
          </span>
          <div>
            <h3 className="text-sm sm:text-base font-semibold text-slate-100">
              Competitor Bayesian Watchlist
            </h3>
            <p className="text-xs text-slate-400">
              Agent 3 behavioral profiles, Bayesian belief weights, active promos & stockouts
            </p>
          </div>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-300">
          <Eye className="h-3.5 w-3.5 text-sky-400" />
          {rivals.length} Tracked Stores
        </span>
      </div>

      {rivals.length === 0 ? (
        <p className="text-xs text-slate-400">
          No rival Shopify stores configured for this workspace.
        </p>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
          {rivals.map((rival) => {
            const syncBadge = getSyncStatusBadge(rival.last_sync_status);
            const aggPct = rival.belief_weights.aggressive_undercutter * 100;
            const tftPct = rival.belief_weights.tit_for_tat * 100;
            const premPct = rival.belief_weights.steady_premium * 100;

            return (
              <div
                key={rival.id}
                className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 flex flex-col justify-between gap-3"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h4 className="text-sm font-semibold text-slate-100 truncate">
                        {rival.name}
                      </h4>
                      {/^https?:\/\//i.test(rival.store_url) ? (
                        <a
                          href={rival.store_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-sky-300 truncate max-w-full"
                        >
                          <span className="truncate">
                            {rival.store_url.replace(/^https?:\/\//i, "")}
                          </span>
                          <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                        </a>
                      ) : (
                        <span className="mt-0.5 block text-[11px] text-slate-500 truncate max-w-full">
                          {rival.store_url}
                        </span>
                      )}
                    </div>
                    <span
                      className={`shrink-0 inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${syncBadge.classes}`}
                    >
                      {syncBadge.label}
                    </span>
                  </div>

                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${getProfileBadgeStyle(
                        rival.profile_type
                      )}`}
                    >
                      {formatProfileLabel(rival.profile_type)}
                    </span>
                  </div>
                </div>

                {/* Bayesian Belief Bar */}
                <div>
                  <div className="flex justify-between text-[10px] text-slate-400 mb-1">
                    <span>Bayesian Beliefs</span>
                    <span className="font-mono tabular-nums">
                      {formatPct(aggPct, 0)} / {formatPct(tftPct, 0)} /{" "}
                      {formatPct(premPct, 0)}
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full overflow-hidden bg-slate-800 flex">
                    <div
                      title={`Aggressive Undercutter: ${formatPct(aggPct, 1)}`}
                      style={{ width: `${aggPct}%` }}
                      className="bg-rose-500/80 h-full"
                    />
                    <div
                      title={`Tit-for-Tat: ${formatPct(tftPct, 1)}`}
                      style={{ width: `${tftPct}%` }}
                      className="bg-amber-400/80 h-full"
                    />
                    <div
                      title={`Steady Premium: ${formatPct(premPct, 1)}`}
                      style={{ width: `${premPct}%` }}
                      className="bg-sky-400/80 h-full"
                    />
                  </div>
                  <div className="mt-2 flex items-center justify-between text-[11px] text-slate-400 tabular-nums">
                    <span>{rival.matched_snapshot_count} matched</span>
                    <span className="text-rose-300">
                      {rival.active_promo_count} promos
                    </span>
                    <span className="text-amber-300">
                      {rival.stockout_count} OOS
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
