export interface ParsedCsv {
  headers: string[];
  normalizedHeaders: string[];
  rows: string[][];
  records: Array<Record<string, string>>;
}

export function normalizeHeader(header: string): string {
  return header.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * RFC-4180 compliant CSV parser handling quoted fields, embedded commas,
 * escaped double quotes (""), and CRLF/LF line endings.
 */
export function parseCsv(text: string): ParsedCsv {
  const clean = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentField += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentField += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        currentRow.push(currentField);
        currentField = '';
      } else if (ch === '\r' && next === '\n') {
        currentRow.push(currentField);
        rows.push(currentRow);
        currentRow = [];
        currentField = '';
        i++;
      } else if (ch === '\n' || ch === '\r') {
        currentRow.push(currentField);
        rows.push(currentRow);
        currentRow = [];
        currentField = '';
      } else {
        currentField += ch;
      }
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  // Filter trailing blank lines
  const nonEmptyRows = rows.filter((r) => !(r.length === 1 && r[0].trim() === ''));
  if (nonEmptyRows.length === 0) {
    return { headers: [], normalizedHeaders: [], rows: [], records: [] };
  }

  const headers = nonEmptyRows[0].map((h) => h.trim());
  const normalizedHeaders = headers.map(normalizeHeader);
  const dataRows = nonEmptyRows.slice(1);

  const records = dataRows.map((row) => {
    const obj: Record<string, string> = {};
    for (let idx = 0; idx < normalizedHeaders.length; idx++) {
      obj[normalizedHeaders[idx]] = (row[idx] ?? '').trim();
    }
    return obj;
  });

  return {
    headers,
    normalizedHeaders,
    rows: dataRows,
    records,
  };
}

export function findColumnValue(
  record: Record<string, string>,
  candidates: string[]
): string | undefined {
  const keys = Object.keys(record);

  // Pass 1: exact normalized key match
  for (const cand of candidates) {
    const norm = normalizeHeader(cand);
    if (!norm) continue;
    if (Object.prototype.hasOwnProperty.call(record, norm) && record[norm] !== undefined) {
      return record[norm];
    }
    const exactKey = keys.find((k) => normalizeHeader(k) === norm && record[k] !== undefined);
    if (exactKey !== undefined) {
      return record[exactKey];
    }
  }

  // Pass 2: suffix / prefix / substring fallback with collision protection
  const wantsCompareAt = candidates.some((c) => normalizeHeader(c).includes('compareat'));
  for (const cand of candidates) {
    const norm = normalizeHeader(cand);
    if (!norm) continue;

    const eligibleKeys = keys.filter((k) => {
      const normKey = normalizeHeader(k);
      if (record[k] === undefined) return false;
      // Never accidentally resolve a "price" query to "compare_at_price" unless explicitly requested
      if (!wantsCompareAt && normKey.includes('compareat')) {
        return false;
      }
      return normKey.includes(norm);
    });

    if (eligibleKeys.length === 0) continue;

    const suffixMatch = eligibleKeys.find((k) => normalizeHeader(k).endsWith(norm));
    if (suffixMatch !== undefined) return record[suffixMatch];

    const prefixMatch = eligibleKeys.find((k) => normalizeHeader(k).startsWith(norm));
    if (prefixMatch !== undefined) return record[prefixMatch];

    return record[eligibleKeys[0]];
  }
  return undefined;
}
