"use client";

import { BrainCircuit, PackageCheck, ShieldCheck, Tag } from "lucide-react";
import type { SimulationOut, SKUOut } from "@/lib/types";
import {
  formatCurrency,
  formatPct,
  formatProfileLabel,
  formatStrategyLabel,
  getProfileBadgeStyle,
} from "@/lib/format";

interface WhyBehindMoveProps {
  sku: SKUOut;
  simulation: SimulationOut | null;
  currency: string;
}

export function WhyBehindMove({
  sku,
  simulation,
  currency,
}: WhyBehindMoveProps) {
  const minSafePrice = simulation?.min_safe_price ?? sku.min_safe_price ?? 0;

  return (
    <div className="rounded-xl border border-slate-800/90 bg-[#0d1424] p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
            <BrainCircuit className="h-4 w-4" />
          </span>
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              Clear Why-Behind-Move & Profit Guard
            </h3>
            <p className="text-xs text-slate-400">
              {sku.title} ({sku.variant_title})
            </p>
          </div>
        </div>
        {simulation && (
          <span className="inline-flex items-center rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-300">
            {formatStrategyLabel(simulation.equilibrium_strategy)}
          </span>
        )}
      </div>

      {/* Agent 2 Profit Guard Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs">
        <div>
          <span className="text-slate-400 block">Current Price</span>
          <span className="font-semibold text-slate-100 tabular-nums">
            {formatCurrency(sku.price, currency)}
          </span>
        </div>
        <div>
          <span className="text-slate-400 block">Unit COGS</span>
          <span className="font-semibold text-slate-100 tabular-nums">
            {formatCurrency(sku.cogs, currency)}
          </span>
        </div>
        <div>
          <span className="text-slate-400 flex items-center gap-1">
            <ShieldCheck className="h-3 w-3 text-emerald-400" />
            Min Safe Floor
          </span>
          <span className="font-semibold text-emerald-300 tabular-nums">
            {formatCurrency(minSafePrice, currency)} (
            {formatPct(sku.min_margin_floor * 100, 0)})
          </span>
        </div>
        <div>
          <span className="text-slate-400 block">Current Margin</span>
          <span className="font-semibold text-slate-100 tabular-nums">
            {formatPct(sku.current_gross_margin_pct, 1)}
          </span>
        </div>
      </div>

      {sku.bundle_name && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-indigo-500/25 bg-indigo-500/10 px-3 py-2 text-xs text-indigo-200">
          <PackageCheck className="h-4 w-4 text-indigo-300 shrink-0" />
          <span>
            <strong className="font-semibold">Value-Add Bundle Lever:</strong>{" "}
            {sku.bundle_name} (Cost: {formatCurrency(sku.bundle_cost, currency)} ·
            Perceived Value: {formatCurrency(sku.bundle_perceived_value, currency)})
          </span>
        </div>
      )}

      <div className="rounded-lg border border-slate-800/80 bg-slate-950/70 p-3.5 text-sm leading-relaxed text-slate-200">
        {simulation?.why_behind_move ||
          "Run a simulation to generate an executive rationale for this SKU."}
      </div>

      {/* Matched Rival Offers for Selected SKU */}
      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
          Matched Competitor Offers ({sku.rival_offers.length})
        </h4>
        {sku.rival_offers.length === 0 ? (
          <p className="text-xs text-slate-500">
            No competitor offers matched for this SKU yet. Sync live rival feeds to check matches.
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {sku.rival_offers.map((offer) => (
              <div
                key={offer.id}
                className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 flex items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-semibold text-slate-100 truncate">
                      {offer.rival_name || `Rival #${offer.rival_store_id}`}
                    </span>
                    {offer.rival_profile_type && (
                      <span
                        className={`inline-flex items-center rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${getProfileBadgeStyle(
                          offer.rival_profile_type
                        )}`}
                      >
                        {formatProfileLabel(offer.rival_profile_type)}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-400">
                    <span className="truncate">{offer.title}</span>
                  </div>
                </div>

                <div className="text-right shrink-0">
                  <div className="font-bold text-slate-100 tabular-nums">
                    {formatCurrency(offer.price, currency)}
                  </div>
                  <div className="mt-0.5 flex items-center justify-end gap-1">
                    {!offer.available ? (
                      <span className="inline-flex items-center rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                        OUT OF STOCK
                      </span>
                    ) : offer.price_drop_detected || offer.discount_pct > 0 ? (
                      <span className="inline-flex items-center gap-0.5 rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
                        <Tag className="h-2.5 w-2.5" />
                        -{offer.discount_pct.toFixed(0)}% Promo
                      </span>
                    ) : (
                      <span className="text-[10px] text-emerald-400">
                        In Stock · Full Price
                      </span>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
