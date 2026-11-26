"use client";

import { useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, FileUp, Loader2, Upload, X } from "lucide-react";
import { importSkus, importSkusFile } from "@/lib/api";
import { SAMPLE_CSV_SNIPPET, SAMPLE_JSON_SNIPPET } from "@/lib/templates";
import type { ImportFormat, SKUImportResponse } from "@/lib/types";

interface ImportCatalogModalProps {
  workspaceId: number;
  workspaceName: string;
  isOpen: boolean;
  onClose: () => void;
  onImported: (result: SKUImportResponse) => void;
}

export function ImportCatalogModal({
  workspaceId,
  workspaceName,
  isOpen,
  onClose,
  onImported,
}: ImportCatalogModalProps) {
  const [format, setFormat] = useState<ImportFormat>("csv");
  const [content, setContent] = useState<string>("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SKUImportResponse | null>(null);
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

  useEffect(() => {
    isOpenRef.current = isOpen;
    submitSeqRef.current += 1;
    isSubmittingRef.current = false;
    setIsSubmitting(false);
    setFormat("csv");
    setSelectedFile(null);
    setContent("");
    setResult(null);
    setError(null);
  }, [isOpen]);

  if (!isOpen) return null;

  const handleFileChange = async (file: File | null) => {
    setSelectedFile(file);
    setError(null);
    setResult(null);
    if (!file) return;
    const text = await file.text();
    if (!isMountedRef.current) return;
    const detectedFormat: ImportFormat =
      file.name.toLowerCase().endsWith(".json") ||
      text.trimStart().startsWith("[") ||
      text.trimStart().startsWith("{")
        ? "json"
        : "csv";
    setFormat(detectedFormat);
    setContent(text);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting || isSubmittingRef.current) return;
    setError(null);
    setResult(null);

    if (!selectedFile && !content.trim()) {
      setError("Upload a CSV/JSON file or paste catalog rows before importing.");
      return;
    }

    const submitSeq = ++submitSeqRef.current;
    isSubmittingRef.current = true;
    setIsSubmitting(true);
    try {
      const resp = selectedFile && !content.trim()
        ? await importSkusFile(workspaceId, selectedFile)
        : await importSkus(workspaceId, {
            format,
            content: content.trim(),
          });
      if (
        !isMountedRef.current ||
        !isOpenRef.current ||
        submitSeqRef.current !== submitSeq
      ) {
        return;
      }
      setResult(resp);
      onImported(resp);
    } catch (err) {
      if (isMountedRef.current && submitSeqRef.current === submitSeq) {
        setError(err instanceof Error ? err.message : "Catalog import failed.");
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-catalog-title"
    >
      <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-800 bg-[#0d1424] p-5 sm:p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-4">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-sky-500/15 text-sky-300 border border-sky-500/30">
              <FileUp className="h-4 w-4" />
            </span>
            <div>
              <h2
                id="import-catalog-title"
                className="text-base sm:text-lg font-semibold text-slate-100"
              >
                Import Brand Catalog & COGS
              </h2>
              <p className="text-xs text-slate-400">
                Upsert SKUs into <span className="text-slate-200">{workspaceName}</span>{" "}
                via CSV or JSON
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close catalog import modal"
            className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-400 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex rounded-lg border border-slate-800 bg-slate-950 p-0.5">
              <button
                type="button"
                onClick={() => setFormat("csv")}
                className={`rounded-md px-3 py-1 text-xs font-medium cursor-pointer ${
                  format === "csv"
                    ? "bg-sky-500/20 text-sky-300 border border-sky-500/30"
                    : "text-slate-400 hover:text-slate-200 border border-transparent"
                }`}
              >
                CSV Format
              </button>
              <button
                type="button"
                onClick={() => setFormat("json")}
                className={`rounded-md px-3 py-1 text-xs font-medium cursor-pointer ${
                  format === "json"
                    ? "bg-sky-500/20 text-sky-300 border border-sky-500/30"
                    : "text-slate-400 hover:text-slate-200 border border-transparent"
                }`}
              >
                JSON Format
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setFormat("csv");
                  setSelectedFile(null);
                  setContent(SAMPLE_CSV_SNIPPET);
                }}
                className="text-xs text-sky-400 hover:text-sky-300 underline cursor-pointer"
              >
                Load Sample CSV
              </button>
              <button
                type="button"
                onClick={() => {
                  setFormat("json");
                  setSelectedFile(null);
                  setContent(SAMPLE_JSON_SNIPPET);
                }}
                className="text-xs text-sky-400 hover:text-sky-300 underline cursor-pointer"
              >
                Load Sample JSON
              </button>
            </div>
          </div>

          <label className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-700 bg-slate-950/60 p-4 text-center cursor-pointer hover:border-sky-500/60 transition-colors">
            <Upload className="h-5 w-5 text-sky-400 mb-1.5" />
            <span className="text-xs font-medium text-slate-200">
              {selectedFile
                ? `Selected: ${selectedFile.name}`
                : "Click to upload .csv or .json catalog file"}
            </span>
            <span className="text-[11px] text-slate-500 mt-0.5">
              Required fields: sku, title, price, cogs (optional: min_margin_floor, bundle_name)
            </span>
            <input
              type="file"
              accept=".csv,.json,text/csv,application/json"
              className="hidden"
              onChange={(e) => handleFileChange(e.target.files?.[0] ?? null)}
            />
          </label>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Or paste raw {format.toUpperCase()} catalog data
            </label>
            <textarea
              rows={7}
              value={content}
              onChange={(e) => {
                setContent(e.target.value);
                setSelectedFile(null);
              }}
              placeholder={
                format === "csv" ? SAMPLE_CSV_SNIPPET : SAMPLE_JSON_SNIPPET
              }
              className="w-full rounded-xl border border-slate-700 bg-slate-950 p-3 text-xs font-mono text-slate-100 placeholder:text-slate-600 focus:border-sky-500 focus:outline-none"
            />
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {result && (
            <div className="rounded-xl border border-slate-700 bg-slate-950/80 p-3.5 space-y-2 text-xs">
              <div className="flex items-center gap-2 text-emerald-300 font-semibold">
                <CheckCircle2 className="h-4 w-4" />
                <span>
                  Imported {result.imported_count} SKUs ({result.created_count} created,{" "}
                  {result.updated_count} updated)
                </span>
              </div>
              {result.errors.length > 0 && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 space-y-1">
                  <div className="font-semibold text-amber-300">
                    Row validation errors ({result.errors.length}):
                  </div>
                  <ul className="list-disc pl-4 space-y-0.5 text-amber-200/90">
                    {result.errors.map((errItem, idx) => (
                      <li key={idx}>
                        Row {errItem.row_index}
                        {errItem.sku ? ` (${errItem.sku})` : ""}: {errItem.message}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
            >
              {isSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {isSubmitting ? "Importing & Simulating…" : "Import Catalog"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
