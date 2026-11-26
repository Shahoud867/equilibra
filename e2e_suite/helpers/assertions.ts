import { expect, Page } from '@playwright/test';
import { BeliefWeights } from './types';

export interface RuntimeErrorCollector {
  pageErrors: string[];
  consoleErrors: string[];
  server5xx: Array<{ url: string; status: number }>;
  failedRequests: Array<{ url: string; status: number }>;
  assertZeroCriticalErrors: (contextLabel?: string) => void;
  reset: () => void;
}

export function attachRuntimeErrorCollector(page: Page): RuntimeErrorCollector {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const server5xx: Array<{ url: string; status: number }> = [];
  const failedRequests: Array<{ url: string; status: number }> = [];

  page.on('pageerror', (err) => {
    pageErrors.push(err.message || String(err));
  });

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });

  page.on('response', (res) => {
    const status = res.status();
    if (status >= 500) {
      server5xx.push({ url: res.url(), status });
    } else if (status >= 400) {
      failedRequests.push({ url: res.url(), status });
    }
  });

  return {
    pageErrors,
    consoleErrors,
    server5xx,
    failedRequests,
    assertZeroCriticalErrors: (contextLabel = 'UI check') => {
      expect(
        pageErrors,
        `[${contextLabel}] Uncaught pageerror(s): ${pageErrors.join(' | ')}`
      ).toEqual([]);
      expect(
        consoleErrors,
        `[${contextLabel}] console.error(s): ${consoleErrors.join(' | ')}`
      ).toEqual([]);
      expect(
        server5xx,
        `[${contextLabel}] HTTP >= 500 response(s): ${JSON.stringify(server5xx)}`
      ).toEqual([]);
    },
    reset: () => {
      pageErrors.length = 0;
      consoleErrors.length = 0;
      server5xx.length = 0;
      failedRequests.length = 0;
    },
  };
}

export async function assertNoHorizontalOverflow(page: Page, label = 'viewport'): Promise<void> {
  const dims = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    dims.scrollWidth,
    `[${label}] Horizontal overflow detected: scrollWidth=${dims.scrollWidth} > clientWidth=${dims.clientWidth} + 2`
  ).toBeLessThanOrEqual(dims.clientWidth + 2);
}

export function computeExpectedMinSafePrice(
  cogs: number,
  minMarginFloor: number,
  incrementalCost = 0.0
): number {
  return (cogs + incrementalCost) / (1.0 - minMarginFloor);
}

export function assertProfitGuardFormula(
  actualMinSafePrice: number,
  cogs: number,
  minMarginFloor: number,
  incrementalCost = 0.0
): void {
  const expected = computeExpectedMinSafePrice(cogs, minMarginFloor, incrementalCost);
  expect(Math.abs(actualMinSafePrice - expected)).toBeLessThanOrEqual(0.05);
}

export function assertSimplexBeliefWeights(weights: BeliefWeights): void {
  const values = [
    weights.aggressive_undercutter,
    weights.tit_for_tat,
    weights.steady_premium,
  ];
  for (const v of values) {
    expect(typeof v).toBe('number');
    expect(Number.isFinite(v)).toBe(true);
    expect(v).toBeGreaterThanOrEqual(0.0);
    expect(v).toBeLessThanOrEqual(1.0);
  }
  const sum = values.reduce((acc, v) => acc + v, 0);
  expect(Math.abs(sum - 1.0)).toBeLessThanOrEqual(1e-3);
}

export function parseCurrencyNumber(text: string): number {
  const cleaned = text.replace(/[^0-9.-]+/g, '');
  const num = Number(cleaned);
  if (Number.isNaN(num)) {
    throw new Error(`Could not parse numeric currency value from "${text}"`);
  }
  return num;
}
