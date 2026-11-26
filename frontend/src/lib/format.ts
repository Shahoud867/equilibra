import type {
  ApprovalStatus,
  EquilibriumStrategy,
  FlattenedTrajectoryRow,
  ProfileType,
  SyncStatus,
  TrajectoriesPayload,
} from "./types";

const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: "$",
  CAD: "CA$",
  AUD: "A$",
  EUR: "€",
  GBP: "£",
};

export function formatCurrency(
  value: number | null | undefined,
  currency = "USD",
  decimals = 2
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  const code = (currency || "USD").toUpperCase();
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: code,
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(value);
  } catch {
    const sym = CURRENCY_SYMBOLS[code] ?? `${code} `;
    const sign = value < 0 ? "-" : "";
    return `${sign}${sym}${Math.abs(value).toFixed(decimals)}`;
  }
}

export function formatSignedCurrency(
  value: number | null | undefined,
  currency = "USD",
  decimals = 2
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  const formatted = formatCurrency(Math.abs(value), currency, decimals);
  if (value > 0) return `+${formatted}`;
  if (value < 0) return `-${formatted}`;
  return formatted;
}

export function formatPct(
  value: number | null | undefined,
  decimals = 1,
  signed = false
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  const prefix = signed && value > 0 ? "+" : "";
  return `${prefix}${value.toFixed(decimals)}%`;
}

export function formatNumber(
  value: number | null | undefined,
  decimals = 0
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value);
}

export function formatStrategyLabel(strategy: EquilibriumStrategy): string {
  switch (strategy) {
    case "blind_match_discount":
      return "Match Discount";
    case "hold_price":
      return "Hold Price";
    case "hold_plus_bundle":
      return "Hold + Bundle (Nash Eq.)";
    case "stockout_price_uplift":
      return "Stockout Price Uplift";
    default:
      return strategy;
  }
}

export function formatProfileLabel(profile: ProfileType | string): string {
  switch (profile) {
    case "aggressive_undercutter":
      return "Aggressive Undercutter";
    case "tit_for_tat":
      return "Tit-for-Tat";
    case "steady_premium":
      return "Steady Premium";
    default:
      return profile;
  }
}

export function getProfileBadgeStyle(profile: ProfileType | string): string {
  switch (profile) {
    case "aggressive_undercutter":
      return "bg-rose-500/15 text-rose-300 border-rose-500/30";
    case "tit_for_tat":
      return "bg-amber-500/15 text-amber-300 border-amber-500/30";
    case "steady_premium":
      return "bg-sky-500/15 text-sky-300 border-sky-500/30";
    default:
      return "bg-slate-800 text-slate-300 border-slate-700";
  }
}

export function getSyncStatusBadge(status: SyncStatus): {
  label: string;
  classes: string;
} {
  switch (status) {
    case "ok":
      return {
        label: "Live OK",
        classes: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
      };
    case "seeded":
      return {
        label: "Seeded",
        classes: "bg-sky-500/15 text-sky-300 border-sky-500/30",
      };
    case "fallback":
      return {
        label: "Fallback",
        classes: "bg-amber-500/15 text-amber-300 border-amber-500/30",
      };
    case "rate_limited":
      return {
        label: "Rate Limited",
        classes: "bg-amber-500/15 text-amber-300 border-amber-500/30",
      };
    case "error":
      return {
        label: "Sync Error",
        classes: "bg-rose-500/15 text-rose-300 border-rose-500/30",
      };
    default:
      return {
        label: status,
        classes: "bg-slate-800 text-slate-300 border-slate-700",
      };
  }
}

export function getApprovalBadgeStyle(status: ApprovalStatus): string {
  switch (status) {
    case "approved":
      return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
    case "dismissed":
      return "bg-slate-700/60 text-slate-300 border-slate-600/60";
    case "pending":
    default:
      return "bg-amber-500/15 text-amber-300 border-amber-500/30";
  }
}

export function getRiskTier(score: number): {
  label: string;
  classes: string;
} {
  if (score >= 70) {
    return {
      label: "High Risk",
      classes: "bg-rose-500/15 text-rose-300 border-rose-500/30",
    };
  }
  if (score >= 40) {
    return {
      label: "Elevated",
      classes: "bg-amber-500/15 text-amber-300 border-amber-500/30",
    };
  }
  return {
    label: "Controlled",
    classes: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  };
}

export function flattenTrajectories(
  trajectories: TrajectoriesPayload | null | undefined
): FlattenedTrajectoryRow[] {
  if (!trajectories || !Array.isArray(trajectories.rounds)) {
    return [];
  }
  return trajectories.rounds.map((pt) => ({
    round: pt.round,
    match_price: pt.blind_match_discount.client_price,
    match_rival_price: pt.blind_match_discount.rival_avg_price,
    match_profit: pt.blind_match_discount.client_30d_profit,
    hold_price: pt.hold_price.client_price,
    hold_rival_price: pt.hold_price.rival_avg_price,
    hold_profit: pt.hold_price.client_30d_profit,
    bundle_price: pt.hold_plus_bundle.client_price,
    bundle_rival_price: pt.hold_plus_bundle.rival_avg_price,
    bundle_profit: pt.hold_plus_bundle.client_30d_profit,
    uplift_price: pt.stockout_price_uplift.client_price,
    uplift_rival_price: pt.stockout_price_uplift.rival_avg_price,
    uplift_profit: pt.stockout_price_uplift.client_30d_profit,
  }));
}

export function computeMinSafePrice(
  cogs: number,
  minMarginFloorFraction: number
): number {
  if (
    !Number.isFinite(cogs) ||
    !Number.isFinite(minMarginFloorFraction) ||
    cogs < 0 ||
    minMarginFloorFraction < 0 ||
    minMarginFloorFraction >= 1
  ) {
    return 0;
  }
  const rawMin = cogs / (1 - minMarginFloorFraction);
  if (rawMin <= 0) return 0;
  let centPrice = Math.max(0.01, Math.ceil(rawMin * 100 - 1e-9) / 100);
  if ((centPrice - cogs) / centPrice + 1e-12 < minMarginFloorFraction) {
    centPrice = Math.round((centPrice + 0.01) * 100) / 100;
  }
  return centPrice;
}
