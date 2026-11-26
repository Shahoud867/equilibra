"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Loader2,
  Plus,
  Rocket,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { createWorkspace } from "@/lib/api";
import {
  CURRENCY_OPTIONS,
  getQuickStartTemplate,
  RIVAL_PROFILE_OPTIONS,
  VERTICAL_OPTIONS,
} from "@/lib/templates";
import type {
  ProfileType,
  SKUCreate,
  WorkspaceDetailResponse,
} from "@/lib/types";

interface OnboardingModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated: (detail: WorkspaceDetailResponse) => void;
}

interface SkuDraftRow {
  sku: string;
  title: string;
  variant_title: string;
  price: string;
  compare_at_price: string;
  cogs: string;
  min_margin_floor_pct: string;
  monthly_baseline_units: string;
  bundle_name: string;
  bundle_cost: string;
  bundle_perceived_value: string;
}

interface RivalDraftRow {
  name: string;
  store_url: string;
  profile_type: "" | ProfileType;
}

const BULK_HEADER_ALIASES: Record<string, string> = {
  sku: "sku",
  skucode: "sku",
  variantsku: "sku",
  itemsku: "sku",
  productsku: "sku",
  title: "title",
  name: "title",
  producttitle: "title",
  productname: "title",
  varianttitle: "variant_title",
  variant: "variant_title",
  option: "variant_title",
  price: "price",
  unitprice: "price",
  sellingprice: "price",
  retailprice: "price",
  currentprice: "price",
  compareatprice: "compare_at_price",
  msrp: "compare_at_price",
  listprice: "compare_at_price",
  originalprice: "compare_at_price",
  cogs: "cogs",
  cost: "cogs",
  unitcost: "cogs",
  costofgoods: "cogs",
  minmarginfloor: "min_margin_floor",
  marginfloor: "min_margin_floor",
  minmargin: "min_margin_floor",
  floor: "min_margin_floor",
  monthlybaselineunits: "monthly_baseline_units",
  baselineunits: "monthly_baseline_units",
  monthlyunits: "monthly_baseline_units",
  units: "monthly_baseline_units",
  bundlename: "bundle_name",
  bundle: "bundle_name",
  bundlecost: "bundle_cost",
  bundleperceivedvalue: "bundle_perceived_value",
  bundlevalue: "bundle_perceived_value",
};

function normalizeBulkHeader(header: string): string {
  return header.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

function parseRfc4180Csv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < text.length && text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field.trim() === "") {
      field = "";
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field.trim());
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && i + 1 < text.length && text[i + 1] === "\n") {
        i++;
      }
      row.push(field.trim());
      if (row.some((cell) => cell !== "")) {
        rows.push(row);
      }
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (inQuotes) {
    throw new Error("CSV contains an unclosed quoted field.");
  }

  row.push(field.trim());
  if (row.some((cell) => cell !== "")) {
    rows.push(row);
  }
  return rows;
}

function toSkuDraft(s: SKUCreate): SkuDraftRow {
  const floorPct = Number(((s.min_margin_floor ?? 0.35) * 100).toFixed(2));
  return {
    sku: s.sku,
    title: s.title,
    variant_title: s.variant_title || "Default",
    price: String(s.price),
    compare_at_price:
      s.compare_at_price !== undefined && s.compare_at_price !== null
        ? String(s.compare_at_price)
        : "",
    cogs: String(s.cogs),
    min_margin_floor_pct: String(floorPct),
    monthly_baseline_units: String(s.monthly_baseline_units ?? 180),
    bundle_name: s.bundle_name ?? "",
    bundle_cost: String(s.bundle_cost ?? 0),
    bundle_perceived_value: String(s.bundle_perceived_value ?? 0),
  };
}

function emptySkuRow(idx: number): SkuDraftRow {
  return {
    sku: `SKU-00${idx}`,
    title: "",
    variant_title: "Default",
    price: "49.00",
    compare_at_price: "",
    cogs: "15.00",
    min_margin_floor_pct: "35",
    monthly_baseline_units: "180",
    bundle_name: "",
    bundle_cost: "0",
    bundle_perceived_value: "0",
  };
}

function emptyRivalRow(): RivalDraftRow {
  return {
    name: "",
    store_url: "",
    profile_type: "",
  };
}

export function OnboardingModal({
  isOpen,
  onClose,
  onCreated,
}: OnboardingModalProps) {
  const [brandName, setBrandName] = useState("");
  const [vertical, setVertical] = useState<string>("Supplements");
  const [storeUrl, setStoreUrl] = useState("");
  const [currency, setCurrency] = useState<string>("USD");
  const [skus, setSkus] = useState<SkuDraftRow[]>([emptySkuRow(1)]);
  const [rivals, setRivals] = useState<RivalDraftRow[]>([
    emptyRivalRow(),
    emptyRivalRow(),
    emptyRivalRow(),
  ]);
  const [showBulkPaste, setShowBulkPaste] = useState(false);
  const [bulkInput, setBulkInput] = useState("");
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isMountedRef = useRef(true);
  const isOpenRef = useRef(isOpen);
  const isSubmittingRef = useRef(false);
  const submitSeqRef = useRef(0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const resetForm = useCallback(() => {
    setBrandName("");
    setVertical("Supplements");
    setStoreUrl("");
    setCurrency("USD");
    setSkus([emptySkuRow(1)]);
    setRivals([emptyRivalRow(), emptyRivalRow(), emptyRivalRow()]);
    setShowBulkPaste(false);
    setBulkInput("");
    setBulkError(null);
    setError(null);
  }, []);

  useEffect(() => {
    isOpenRef.current = isOpen;
    submitSeqRef.current += 1;
    isSubmittingRef.current = false;
    setIsSubmitting(false);
    if (isOpen) {
      resetForm();
    }
  }, [isOpen, resetForm]);

  if (!isOpen) return null;

  const handleLoadQuickStart = () => {
    const tpl = getQuickStartTemplate(vertical);
    setBrandName(tpl.brandName);
    setVertical(tpl.vertical);
    setStoreUrl(tpl.storeUrl);
    setCurrency(tpl.currency);
    setSkus(tpl.skus.map(toSkuDraft));
    setRivals(
      tpl.rivals.map((r) => ({
        name: r.name,
        store_url: r.store_url,
        profile_type: r.profile_type ?? "",
      }))
    );
    setError(null);
    setBulkError(null);
  };

  const handleParseBulkIntoRows = () => {
    setBulkError(null);
    const trimmed = bulkInput.replace(/^\uFEFF/, "").trim();
    if (!trimmed) {
      setBulkError("Paste CSV or JSON SKU data first.");
      return;
    }

    const toFloorPctStr = (rawVal: unknown): string => {
      if (rawVal === undefined || rawVal === null || String(rawVal).trim() === "") {
        return "35";
      }
      const num = Number(rawVal);
      if (!Number.isFinite(num)) return "35";
      const pct = num <= 1 ? num * 100 : num;
      return String(Number(pct.toFixed(2)));
    };

    try {
      if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
        const parsed: unknown = JSON.parse(trimmed);
        let list: unknown[];
        if (Array.isArray(parsed)) {
          list = parsed;
        } else if (parsed && typeof parsed === "object") {
          const obj = parsed as Record<string, unknown>;
          if (Array.isArray(obj.items)) {
            list = obj.items;
          } else if (Array.isArray(obj.skus)) {
            list = obj.skus;
          } else {
            list = [obj];
          }
        } else {
          throw new Error("JSON must be an array or object with 'items'/'skus'.");
        }

        const mapped: SkuDraftRow[] = list.map((rawItem, i) => {
          if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
            throw new Error(`JSON row ${i + 1} must be an object.`);
          }
          const canonical: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(rawItem as Record<string, unknown>)) {
            const alias = BULK_HEADER_ALIASES[normalizeBulkHeader(k)];
            if (alias && !(alias in canonical)) {
              canonical[alias] = v;
            }
          }

          return {
            sku: String(canonical.sku ?? `SKU-${i + 1}`),
            title: String(canonical.title ?? ""),
            variant_title: String(canonical.variant_title ?? "Default") || "Default",
            price: String(canonical.price ?? ""),
            compare_at_price:
              canonical.compare_at_price !== undefined &&
              canonical.compare_at_price !== null
                ? String(canonical.compare_at_price)
                : "",
            cogs: String(canonical.cogs ?? ""),
            min_margin_floor_pct: toFloorPctStr(canonical.min_margin_floor),
            monthly_baseline_units: String(
              canonical.monthly_baseline_units ?? 180
            ),
            bundle_name: canonical.bundle_name
              ? String(canonical.bundle_name)
              : "",
            bundle_cost: String(canonical.bundle_cost ?? 0),
            bundle_perceived_value: String(
              canonical.bundle_perceived_value ?? 0
            ),
          };
        });
        if (mapped.length === 0) throw new Error("No SKU objects found in JSON.");
        setSkus(mapped);
        setShowBulkPaste(false);
        return;
      }

      // RFC-4180 CSV parser supporting quoted commas, "" escapes, and aliased headers
      const csvRows = parseRfc4180Csv(trimmed);
      if (csvRows.length < 2) {
        throw new Error("CSV requires a header row and at least one data row.");
      }
      const headers = csvRows[0].map(
        (h) => BULK_HEADER_ALIASES[normalizeBulkHeader(h)] ?? normalizeBulkHeader(h)
      );
      const rows: SkuDraftRow[] = [];
      for (let i = 1; i < csvRows.length; i++) {
        const cols = csvRows[i];
        const getCol = (name: string, fallback = "") => {
          const idx = headers.indexOf(name);
          return idx >= 0 && cols[idx] !== undefined ? cols[idx] : fallback;
        };

        rows.push({
          sku: getCol("sku", `SKU-${i}`) || `SKU-${i}`,
          title: getCol("title"),
          variant_title: getCol("variant_title", "Default") || "Default",
          price: getCol("price", ""),
          compare_at_price: getCol("compare_at_price", ""),
          cogs: getCol("cogs", ""),
          min_margin_floor_pct: toFloorPctStr(getCol("min_margin_floor", "")),
          monthly_baseline_units:
            getCol("monthly_baseline_units", "180") || "180",
          bundle_name: getCol("bundle_name", ""),
          bundle_cost: getCol("bundle_cost", "0") || "0",
          bundle_perceived_value:
            getCol("bundle_perceived_value", "0") || "0",
        });
      }
      setSkus(rows);
      setShowBulkPaste(false);
    } catch (err) {
      setBulkError(
        err instanceof Error ? err.message : "Failed to parse CSV/JSON."
      );
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current) return;
    setError(null);

    if (!brandName.trim()) {
      setError("Brand Name is required.");
      return;
    }

    let parsedSkus: SKUCreate[];
    let validRivals: {
      name: string;
      store_url: string;
      profile_type: ProfileType | null;
    }[];
    try {
      parsedSkus = skus
        .filter((r) => r.sku.trim() || r.title.trim())
        .map((r) => {
          const priceTrim = r.price.trim();
          const cogsTrim = r.cogs.trim();
          const floorTrim = r.min_margin_floor_pct.trim();
          const unitsTrim = r.monthly_baseline_units.trim();
          const compareAtTrim = r.compare_at_price.trim();
          const bundleCostTrim = r.bundle_cost.trim();
          const bundleValTrim = r.bundle_perceived_value.trim();

          if (!r.sku.trim() || !r.title.trim()) {
            throw new Error("Every SKU row requires both SKU code and Product Title.");
          }
          if (priceTrim === "") {
            throw new Error(`SKU ${r.sku}: price is required.`);
          }
          if (cogsTrim === "") {
            throw new Error(`SKU ${r.sku}: COGS is required.`);
          }
          if (floorTrim === "") {
            throw new Error(`SKU ${r.sku}: margin floor % is required.`);
          }

          const price = Number(priceTrim);
          const cogs = Number(cogsTrim);
          const floorPct = Number(floorTrim);
          const units = unitsTrim === "" ? 180 : Number(unitsTrim);
          const compareAt = compareAtTrim === "" ? null : Number(compareAtTrim);
          const bundleCost = bundleCostTrim === "" ? 0 : Number(bundleCostTrim);
          const bundleVal = bundleValTrim === "" ? 0 : Number(bundleValTrim);

          if (!Number.isFinite(price) || price <= 0) {
            throw new Error(`SKU ${r.sku}: price must be greater than 0.`);
          }
          if (
            compareAt !== null &&
            (!Number.isFinite(compareAt) || compareAt <= 0)
          ) {
            throw new Error(
              `SKU ${r.sku}: compare-at price must be greater than 0.`
            );
          }
          if (!Number.isFinite(cogs) || cogs < 0) {
            throw new Error(`SKU ${r.sku}: COGS must be 0 or greater.`);
          }
          if (!Number.isFinite(floorPct) || floorPct < 0 || floorPct >= 100) {
            throw new Error(
              `SKU ${r.sku}: margin floor % must be between 0 and 99.9.`
            );
          }
          if (!Number.isFinite(bundleCost) || bundleCost < 0) {
            throw new Error(`SKU ${r.sku}: bundle cost must be 0 or greater.`);
          }
          if (!Number.isFinite(bundleVal) || bundleVal < 0) {
            throw new Error(
              `SKU ${r.sku}: bundle perceived value must be 0 or greater.`
            );
          }

          const normalizedFloor =
            floorPct > 0 && floorPct < 1 ? floorPct : floorPct / 100;

          return {
            sku: r.sku.trim(),
            title: r.title.trim(),
            variant_title: r.variant_title.trim() || "Default",
            price,
            compare_at_price: compareAt,
            cogs,
            min_margin_floor: normalizedFloor,
            monthly_baseline_units:
              Number.isFinite(units) && units >= 0 ? Math.round(units) : 180,
            bundle_name: r.bundle_name.trim() || null,
            bundle_cost: bundleCost,
            bundle_perceived_value: bundleVal,
          };
        });

      validRivals = rivals
        .filter((r) => r.name.trim() && r.store_url.trim())
        .map((r) => ({
          name: r.name.trim(),
          store_url: r.store_url.trim(),
          profile_type: r.profile_type ? r.profile_type : null,
        }));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to create workspace."
      );
      return;
    }

    const submitSeq = ++submitSeqRef.current;
    isSubmittingRef.current = true;
    setIsSubmitting(true);
    try {
      const created = await createWorkspace({
        name: brandName.trim(),
        vertical,
        store_url: storeUrl.trim() || null,
        currency,
        skus: parsedSkus,
        rivals: validRivals,
      });
      if (
        !isMountedRef.current ||
        !isOpenRef.current ||
        submitSeqRef.current !== submitSeq
      ) {
        return;
      }
      isSubmittingRef.current = false;
      setIsSubmitting(false);
      resetForm();
      onCreated(created);
    } catch (err) {
      if (isMountedRef.current && submitSeqRef.current === submitSeq) {
        setError(
          err instanceof Error ? err.message : "Failed to create workspace."
        );
      }
    } finally {
      if (isMountedRef.current && submitSeqRef.current === submitSeq) {
        isSubmittingRef.current = false;
        setIsSubmitting(false);
      }
    }
  };

  return (
    <div
      data-testid="onboarding-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-title"
    >
      <div className="w-full max-w-4xl max-h-[92vh] overflow-y-auto rounded-2xl border border-slate-800 bg-[#0d1424] p-5 sm:p-6 shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800 pb-4">
          <div className="flex items-center gap-3">
            <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
              <Rocket className="h-5 w-5" />
            </span>
            <div>
              <h2
                id="onboarding-title"
                className="text-base sm:text-lg font-bold text-slate-100"
              >
                60-Second D2C Brand Onboarding
              </h2>
              <p className="text-xs text-slate-400">
                Configure your brand catalog, COGS floors, and 3–5 rival Shopify stores for live game-theoretic simulation.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleLoadQuickStart}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25 transition-colors cursor-pointer"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Load Sample Template
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close modal"
              className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-6">
          {/* Section 1: Brand Identity */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="sm:col-span-2">
              <label
                htmlFor="onboard-brand-name"
                className="block text-xs font-medium text-slate-300 mb-1"
              >
                Brand Name <span className="text-rose-400">*</span>
              </label>
              <input
                id="onboard-brand-name"
                name="brand_name"
                type="text"
                required
                value={brandName}
                onChange={(e) => setBrandName(e.target.value)}
                placeholder="e.g. Veloce Nutrition Lab"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="onboard-vertical"
                className="block text-xs font-medium text-slate-300 mb-1"
              >
                Vertical
              </label>
              <select
                id="onboard-vertical"
                name="vertical"
                value={vertical}
                onChange={(e) => setVertical(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              >
                {VERTICAL_OPTIONS.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="onboard-currency"
                className="block text-xs font-medium text-slate-300 mb-1"
              >
                Currency
              </label>
              <select
                id="onboard-currency"
                name="currency"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              >
                {CURRENCY_OPTIONS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2 lg:col-span-4">
              <label
                htmlFor="onboard-brand-website"
                className="block text-xs font-medium text-slate-300 mb-1"
              >
                Brand Website (Optional)
              </label>
              <input
                id="onboard-brand-website"
                name="brand_website"
                type="text"
                value={storeUrl}
                onChange={(e) => setStoreUrl(e.target.value)}
                placeholder="yourbrand.com"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
              />
            </div>
          </div>

          {/* Section 2: Catalog & COGS */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  Brand Catalog & Profit Guard COGS ({skus.length} SKUs)
                </h3>
                <p className="text-[11px] text-slate-400">
                  Enter SKUs inline or paste CSV/JSON rows directly.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowBulkPaste((v) => !v)}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-sky-300 hover:bg-slate-800 cursor-pointer"
                >
                  {showBulkPaste ? "Hide CSV/JSON Paste" : "Paste CSV / JSON"}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setSkus((prev) => [...prev, emptySkuRow(prev.length + 1)])
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-slate-800 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add SKU
                </button>
              </div>
            </div>

            {showBulkPaste && (
              <div className="rounded-xl border border-slate-700 bg-slate-950 p-3 space-y-2">
                <textarea
                  rows={4}
                  value={bulkInput}
                  onChange={(e) => setBulkInput(e.target.value)}
                  placeholder="Paste CSV (with header: sku,title,price,cogs,min_margin_floor) or JSON array..."
                  className="w-full rounded-lg border border-slate-800 bg-[#070b14] p-2.5 text-xs font-mono text-slate-100 focus:border-sky-500 focus:outline-none"
                />
                {bulkError && (
                  <p className="text-xs text-rose-400">{bulkError}</p>
                )}
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleParseBulkIntoRows}
                    className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 cursor-pointer"
                  >
                    Populate SKU Rows
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
              {skus.map((row, idx) => (
                <div
                  key={idx}
                  className="grid grid-cols-2 sm:grid-cols-12 gap-2 rounded-xl border border-slate-800 bg-slate-950/60 p-2.5 items-end"
                >
                  <div className="col-span-1 sm:col-span-2">
                    <label
                      htmlFor={`onboard-sku-code-${idx}`}
                      className="block text-[10px] text-slate-400 mb-0.5"
                    >
                      SKU Code
                    </label>
                    <input
                      id={`onboard-sku-code-${idx}`}
                      name={`sku_${idx}`}
                      type="text"
                      value={row.sku}
                      onChange={(e) => {
                        const next = [...skus];
                        next[idx] = { ...row, sku: e.target.value };
                        setSkus(next);
                      }}
                      className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs font-mono text-slate-100"
                    />
                  </div>
                  <div className="col-span-1 sm:col-span-3">
                    <label
                      htmlFor={`onboard-sku-title-${idx}`}
                      className="block text-[10px] text-slate-400 mb-0.5"
                    >
                      Product Title
                    </label>
                    <input
                      id={`onboard-sku-title-${idx}`}
                      name={`title_${idx}`}
                      type="text"
                      value={row.title}
                      onChange={(e) => {
                        const next = [...skus];
                        next[idx] = { ...row, title: e.target.value };
                        setSkus(next);
                      }}
                      placeholder="Product name"
                      className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                    />
                  </div>
                  <div className="col-span-1 sm:col-span-2">
                    <label
                      htmlFor={`onboard-sku-price-${idx}`}
                      className="block text-[10px] text-slate-400 mb-0.5"
                    >
                      Price ({currency})
                    </label>
                    <input
                      id={`onboard-sku-price-${idx}`}
                      name={`price_${idx}`}
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={row.price}
                      onChange={(e) => {
                        const next = [...skus];
                        next[idx] = { ...row, price: e.target.value };
                        setSkus(next);
                      }}
                      className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs font-mono text-slate-100"
                    />
                  </div>
                  <div className="col-span-1 sm:col-span-2">
                    <label
                      htmlFor={`onboard-sku-cogs-${idx}`}
                      className="block text-[10px] text-slate-400 mb-0.5"
                    >
                      COGS ({currency})
                    </label>
                    <input
                      id={`onboard-sku-cogs-${idx}`}
                      name={`cogs_${idx}`}
                      type="number"
                      step="0.01"
                      min="0"
                      value={row.cogs}
                      onChange={(e) => {
                        const next = [...skus];
                        next[idx] = { ...row, cogs: e.target.value };
                        setSkus(next);
                      }}
                      className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs font-mono text-slate-100"
                    />
                  </div>
                  <div className="col-span-1 sm:col-span-2">
                    <label
                      htmlFor={`onboard-sku-floor-${idx}`}
                      className="block text-[10px] text-slate-400 mb-0.5"
                    >
                      Floor %
                    </label>
                    <input
                      id={`onboard-sku-floor-${idx}`}
                      name={`min_margin_floor_${idx}`}
                      type="number"
                      step="any"
                      min="0"
                      max="99.9"
                      value={row.min_margin_floor_pct}
                      onChange={(e) => {
                        const next = [...skus];
                        next[idx] = {
                          ...row,
                          min_margin_floor_pct: e.target.value,
                        };
                        setSkus(next);
                      }}
                      className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs font-mono text-slate-100"
                    />
                  </div>
                  <div className="col-span-1 sm:col-span-1 flex justify-end">
                    <button
                      type="button"
                      disabled={skus.length <= 1}
                      onClick={() =>
                        setSkus((prev) => prev.filter((_, i) => i !== idx))
                      }
                      aria-label={`Remove SKU row ${idx + 1}`}
                      className="rounded border border-slate-700 bg-slate-900 p-1.5 text-slate-400 hover:text-rose-400 disabled:opacity-30 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Section 3: 3-5 Rival Shopify Stores */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  Rival Shopify Stores ({rivals.length} of 5)
                </h3>
                <p className="text-[11px] text-slate-400">
                  Public <span className="font-mono">/products.json</span> feeds are synced automatically with graceful fallback if unreachable.
                </p>
              </div>
              <button
                type="button"
                disabled={rivals.length >= 5}
                onClick={() => setRivals((prev) => [...prev, emptyRivalRow()])}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Rival
              </button>
            </div>

            <div className="space-y-2">
              {rivals.map((rival, idx) => (
                <div
                  key={idx}
                  className="grid grid-cols-1 sm:grid-cols-12 gap-2 rounded-xl border border-slate-800 bg-slate-950/60 p-2.5 items-end"
                >
                  <div className="sm:col-span-4">
                    <label
                      htmlFor={`onboard-rival-name-${idx}`}
                      className="block text-[10px] text-slate-400 mb-0.5"
                    >
                      Rival Brand Name
                    </label>
                    <input
                      id={`onboard-rival-name-${idx}`}
                      name={`rival_name_${idx}`}
                      type="text"
                      value={rival.name}
                      onChange={(e) => {
                        const next = [...rivals];
                        next[idx] = { ...rival, name: e.target.value };
                        setRivals(next);
                      }}
                      placeholder={`Competitor ${idx + 1}`}
                      className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                    />
                  </div>
                  <div className="sm:col-span-4">
                    <label
                      htmlFor={`onboard-rival-url-${idx}`}
                      className="block text-[10px] text-slate-400 mb-0.5"
                    >
                      Shopify Store URL
                    </label>
                    <input
                      id={`onboard-rival-url-${idx}`}
                      name={`rival_url_${idx}`}
                      type="text"
                      value={rival.store_url}
                      onChange={(e) => {
                        const next = [...rivals];
                        next[idx] = { ...rival, store_url: e.target.value };
                        setRivals(next);
                      }}
                      placeholder="https://competitor.myshopify.com"
                      className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label
                      htmlFor={`onboard-rival-profile-${idx}`}
                      className="block text-[10px] text-slate-400 mb-0.5"
                    >
                      Strategic Profile
                    </label>
                    <select
                      id={`onboard-rival-profile-${idx}`}
                      name={`rival_profile_${idx}`}
                      value={rival.profile_type}
                      onChange={(e) => {
                        const next = [...rivals];
                        next[idx] = {
                          ...rival,
                          profile_type: e.target.value as "" | ProfileType,
                        };
                        setRivals(next);
                      }}
                      className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100"
                    >
                      {RIVAL_PROFILE_OPTIONS.map((opt) => (
                        <option key={opt.label} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-1 flex justify-end">
                    <button
                      type="button"
                      disabled={rivals.length <= 1}
                      onClick={() =>
                        setRivals((prev) => prev.filter((_, i) => i !== idx))
                      }
                      aria-label={`Remove rival ${idx + 1}`}
                      className="rounded border border-slate-700 bg-slate-900 p-1.5 text-slate-400 hover:text-rose-400 disabled:opacity-30 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-slate-800 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
            >
              {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
              {isSubmitting
                ? "Syncing Rivals & Running Equilibrium…"
                : "Create War-Room & Simulate"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
