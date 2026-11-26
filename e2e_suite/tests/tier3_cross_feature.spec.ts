import * as fs from 'fs';
import * as path from 'path';
import { expect, test } from '@playwright/test';
import {
  buildCaseWhitespaceAndBlankSkuFeed,
  buildPaginatedFeed,
  buildPromoFeed,
} from '../fixtures/shopify_feeds';
import {
  createIsolatedWorkspace,
  EquilibraApiClient,
  extractColumnProfit,
  getBeliefWeights,
  getPayoffColumn,
  getRivalOffers,
  getSim,
  getTrajectoryArray,
} from '../helpers/api_client';
import {
  assertNoHorizontalOverflow,
  assertProfitGuardFormula,
  assertSimplexBeliefWeights,
  attachRuntimeErrorCollector,
} from '../helpers/assertions';
import { findColumnValue, parseCsv } from '../helpers/csv_parser';
import { startMockShopifyServer } from '../helpers/mock_shopify_server';
import {
  approveSkuInUi,
  calibrateSkuCogsInUi,
  getSvgPathSignature,
  gotoClientPreview,
  gotoWarRoom,
  setWhatIfSliderPercent,
  switchWorkspace,
} from '../helpers/ui_helpers';

const FIXTURES_DIR = path.resolve(__dirname, '..', 'fixtures');

test.describe('Tier 3 — Cross-Feature Combination Chains (12 Integration Tests)', () => {
  test('T3-01: Full pipeline chain (onboard -> CSV import -> sync -> simulate -> What-If -> calibrate -> approve -> export -> reload -> preview)', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({
        sku: 'EQ-TEST-CRE',
        title: 'Creatine Monohydrate 500g',
        price: '32.30',
        compareAtPrice: '38.00',
        available: true,
      }),
    });
    const collector = attachRuntimeErrorCollector(page);

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T3-01',
        skus: [],
        rivals: [{ name: 'Mock Chain Rival', store_url: server.baseUrl, profile_type: 'aggressive_undercutter' }],
      });

      const csvText = fs.readFileSync(path.join(FIXTURES_DIR, 'catalog_valid.csv'), 'utf-8');
      const impRes = await api.importSkusCsvRaw(ws.workspace.id, 'catalog_valid.csv', csvText);
      expect([200, 201]).toContain(impRes.status());

      await api.syncRivals(ws.workspace.id);
      await api.simulateWorkspace(ws.workspace.id, { rounds: 50 });

      await gotoWarRoom(page);
      await switchWorkspace(page, ws.workspace.slug);
      await expect(page.getByTestId('sku-row-EQ-TEST-CRE')).toBeVisible();

      const wiPromise = page.waitForResponse((r) => r.url().includes('/what-if') && r.request().method() === 'POST');
      await setWhatIfSliderPercent(page, 20);
      await wiPromise;

      await calibrateSkuCogsInUi(page, 'EQ-TEST-CRE', 14.0);
      await approveSkuInUi(page, 'EQ-TEST-CRE');

      const { text: csvExport } = await api.exportPlaybookCsv(ws.workspace.id, 'approved');
      const parsedCsv = parseCsv(csvExport);
      expect(parsedCsv.records.length).toBe(1);
      expect(findColumnValue(parsedCsv.records[0], ['sku'])).toBe('EQ-TEST-CRE');

      const jsonExport = await api.exportPlaybookJson(ws.workspace.id, 'approved');
      const jsonRows = jsonExport.skus ?? jsonExport.items ?? jsonExport.rows ?? [];
      expect(jsonRows.length).toBe(1);

      await page.reload({ waitUntil: 'domcontentloaded' });
      await switchWorkspace(page, 'apex-vitality-supplements');
      await switchWorkspace(page, ws.workspace.slug);
      await expect(page.getByTestId('sku-status-EQ-TEST-CRE')).toContainText(/approved/i);

      await gotoClientPreview(page, ws.workspace.slug);
      await expect(page.getByTestId('kpi-bar')).toBeVisible();
      await expect(page.getByTestId('payoff-matrix')).toBeVisible();
      collector.assertZeroCriticalErrors('T3-01');
    } finally {
      await server.close();
    }
  });

  test('T3-02: Dynamic market lifecycle (in-stock -> -20% promo drop -> stockout) updates beliefs, KPIs, and equilibrium', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'T3-LIFE-02';
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'Lifecycle Electrolytes', price: '45.00', compareAtPrice: null, available: true }),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T3-02',
        skus: [{ sku: skuCode, title: 'Lifecycle Electrolytes', price: 45.0, cogs: 15.0, min_margin_floor: 0.35 }],
        rivals: [{ name: 'Lifecycle Rival', store_url: server.baseUrl, profile_type: 'steady_premium' }],
      });
      await api.syncRivals(ws.workspace.id);
      const step1 = await api.getWorkspace(ws.workspace.id);
      const w1 = getBeliefWeights(step1.rivals[0]).aggressive_undercutter;

      // Stage 2: -20% flash promo
      server.setBehavior({
        type: 'json',
        body: buildPromoFeed({ sku: skuCode, title: 'Lifecycle Electrolytes', price: '36.00', compareAtPrice: '45.00', available: true }),
      });
      await api.syncRivals(ws.workspace.id);
      const step2 = await api.getWorkspace(ws.workspace.id);
      expect(getRivalOffers(step2.skus[0])[0].price_drop_detected).toBe(true);
      expect(getBeliefWeights(step2.rivals[0]).aggressive_undercutter).toBeGreaterThan(w1);
      const profitBeforeOos = getSim(step2.skus[0]).projected_30d_profit;

      // Stage 3: Stockout
      server.setBehavior({
        type: 'json',
        body: buildPromoFeed({ sku: skuCode, title: 'Lifecycle Electrolytes', price: '36.00', compareAtPrice: '45.00', available: false }),
      });
      await api.syncRivals(ws.workspace.id);
      const step3 = await api.getWorkspace(ws.workspace.id);
      expect(step3.kpis.active_stockout_alerts_count).toBeGreaterThanOrEqual(1);
      expect(getSim(step3.skus[0]).projected_30d_profit).toBeGreaterThan(profitBeforeOos);
    } finally {
      await server.close();
    }
  });

  test('T3-03: Calibration upward re-clamps Profit Guard under -40% What-If shock and blocks below-floor approve', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T3-03',
      skus: [{ sku: 'T3-CLAMP-03', title: 'Reclamp Item', price: 50.0, cogs: 15.0, min_margin_floor: 0.3 }],
    });
    const skuId = ws.skus[0].id;

    const beforeShock = await api.whatIfSku(skuId, { what_if_discount_pct: -40.0 });
    expect(beforeShock.recommended_price).toBeGreaterThanOrEqual(21.42);

    const patched = await api.patchSku(skuId, { cogs: 32.0, min_margin_floor: 0.4 });
    assertProfitGuardFormula(patched.min_safe_price, 32.0, 0.4); // 53.33

    const afterShock = await api.whatIfSku(skuId, { what_if_discount_pct: -40.0 });
    expect(afterShock.recommended_price).toBeGreaterThanOrEqual(53.33 - 0.05);

    const badApprove = await api.approveSkuRaw(skuId, { status: 'approved', approved_price: 50.0 });
    expect([400, 422]).toContain(badApprove.status());
  });

  test('T3-04: SKU selection x What-If slider x Convergence Chart x Payoff Matrix stay synchronized', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('apex-vitality-supplements');
    const collector = attachRuntimeErrorCollector(page);

    await gotoWarRoom(page);
    await page.getByTestId(`sku-row-${ws.skus[0].sku}`).click();
    const wi1 = page.waitForResponse((r) => r.url().includes('/what-if') && r.request().method() === 'POST');
    await setWhatIfSliderPercent(page, 15);
    await wi1;
    const chart = page.getByTestId('convergence-chart');
    await expect.poll(async () => (await getSvgPathSignature(chart)).length, { timeout: 10_000 }).toBeGreaterThan(0);
    const chart1 = await getSvgPathSignature(chart);
    const matrix1 = await page.getByTestId('payoff-matrix').innerText();

    await page.getByTestId(`sku-row-${ws.skus[1].sku}`).click();
    await expect(page.getByTestId('payoff-matrix')).not.toHaveText(matrix1);

    const wi2 = page.waitForResponse((r) => r.url().includes('/what-if') && r.request().method() === 'POST');
    await setWhatIfSliderPercent(page, 30);
    await wi2;
    await expect
      .poll(async () => (await getSvgPathSignature(chart)).join('|'), { timeout: 10_000 })
      .not.toBe(chart1.join('|'));
    collector.assertZeroCriticalErrors('T3-04');
  });

  test('T3-05: Bundle economics calibration alters MNL Payoff Matrix and exports rationale to Playbook', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T3-05',
      skus: [
        {
          sku: 'T3-BND-05',
          title: 'Bundle Chain Item',
          price: 52.0,
          cogs: 16.0,
          min_margin_floor: 0.35,
          bundle_name: 'Basic Scoop',
          bundle_cost: 0.5,
          bundle_perceived_value: 2.0,
        },
      ],
    });
    const skuId = ws.skus[0].id;
    const initialSim = getSim(ws.skus[0]);

    const patched = await api.patchSku(skuId, {
      bundle_name: 'Deluxe Stainless Shaker + Travel Pack',
      bundle_cost: 2.5,
      bundle_perceived_value: 16.0,
    });
    const updatedSim = getSim(patched);
    expect(updatedSim.projected_30d_profit).not.toBeCloseTo(initialSim.projected_30d_profit, 1);

    await api.approveSku(skuId, {
      status: 'approved',
      approved_price: updatedSim.recommended_price,
      approved_strategy: updatedSim.equilibrium_strategy,
    });

    const jsonPlaybook = await api.exportPlaybookJson(ws.workspace.id, 'approved');
    const rows = jsonPlaybook.skus ?? jsonPlaybook.items ?? jsonPlaybook.rows ?? [];
    expect(rows.length).toBe(1);
    const { text: csvPlaybook } = await api.exportPlaybookCsv(ws.workspace.id, 'approved');
    expect(csvPlaybook).toContain('T3-BND-05');
  });

  test('T3-06: Partial approval scope=all vs scope=approved parity across CSV and JSON exports', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T3-06',
      skus: [
        { sku: 'T3-SC-1', title: 'Scope Approved', price: 50.0, cogs: 15.0, min_margin_floor: 0.35 },
        { sku: 'T3-SC-2', title: 'Scope Dismissed', price: 50.0, cogs: 15.0, min_margin_floor: 0.35 },
        { sku: 'T3-SC-3', title: 'Scope Pending', price: 50.0, cogs: 15.0, min_margin_floor: 0.35 },
      ],
    });
    const s1 = ws.skus.find((s) => s.sku === 'T3-SC-1')!;
    const s2 = ws.skus.find((s) => s.sku === 'T3-SC-2')!;
    await api.approveSku(s1.id, {
      status: 'approved',
      approved_price: getSim(s1).recommended_price,
      approved_strategy: getSim(s1).equilibrium_strategy,
    });
    await api.approveSku(s2.id, { status: 'dismissed' });

    const allCsv = parseCsv((await api.exportPlaybookCsv(ws.workspace.id, 'all')).text);
    const appCsv = parseCsv((await api.exportPlaybookCsv(ws.workspace.id, 'approved')).text);
    expect(allCsv.records.length).toBe(3);
    expect(appCsv.records.length).toBe(1);
    expect(findColumnValue(appCsv.records[0], ['sku'])).toBe('T3-SC-1');

    const allJson = await api.exportPlaybookJson(ws.workspace.id, 'all');
    const appJson = await api.exportPlaybookJson(ws.workspace.id, 'approved');
    expect((allJson.skus ?? allJson.items ?? allJson.rows ?? []).length).toBe(3);
    expect((appJson.skus ?? appJson.items ?? appJson.rows ?? []).length).toBe(1);
  });

  test('T3-07: Onboarding with paginated blank-SKU title fallback + 429 retry + 403 WAF failure succeeds cleanly', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const pages = buildPaginatedFeed({
      page1Count: 5,
      targetSku: 'T3-PAG-MATCH',
      targetTitle: 'Paginated Title Fallback Item',
      targetPrice: '41.00',
      targetCompareAt: '49.00',
      targetBlankSku: true,
    });

    const sPaginated = await startMockShopifyServer({
      type: 'paginated',
      pages: { 1: pages.page1, 2: pages.page2, 3: pages.page3 },
    });
    const s429 = await startMockShopifyServer({
      type: 'sequence',
      steps: [
        { type: 'raw', status: 429, contentType: 'text/plain', body: 'Slow down', headers: { 'Retry-After': '0' } },
        {
          type: 'json',
          body: buildCaseWhitespaceAndBlankSkuFeed({
            caseSku: 'T3-PAG-MATCH',
            caseTitle: 'Paginated Title Fallback Item',
            casePrice: '43.00',
            blankSkuTitle: 'Other',
            blankSkuPrice: '19.00',
          }),
        },
      ],
    });
    const s403 = await startMockShopifyServer({
      type: 'raw',
      status: 403,
      contentType: 'text/html',
      body: '<html><body>Cloudflare Access Denied</body></html>',
    });

    try {
      const ws = await api.createWorkspace({
        name: `Mixed Sync ${Date.now()}`,
        vertical: 'Supplements',
        skus: [
          { sku: 'T3-PAG-MATCH', title: 'Paginated Title Fallback Item', price: 49.0, cogs: 15.0, min_margin_floor: 0.35 },
        ],
        rivals: [
          { name: 'Paginated Rival', store_url: sPaginated.baseUrl, profile_type: 'steady_premium' },
          { name: 'Retry 429 Rival', store_url: s429.baseUrl, profile_type: 'tit_for_tat' },
          { name: 'WAF 403 Rival', store_url: s403.baseUrl, profile_type: 'aggressive_undercutter' },
        ],
      });

      expect(ws.rivals.length).toBe(3);
      const pagRival = ws.rivals.find((r) => r.name === 'Paginated Rival')!;
      const wafRival = ws.rivals.find((r) => r.name === 'WAF 403 Rival')!;
      expect(pagRival.last_sync_status).toBe('ok');
      expect(['error', 'fallback']).toContain(wafRival.last_sync_status);
      expect(getRivalOffers(ws.skus[0]).length).toBeGreaterThanOrEqual(1);
    } finally {
      await Promise.all([sPaginated.close(), s429.close(), s403.close()]);
    }
  });

  test('T3-08: Workspace isolation prevents cross-brand leakage between custom workspace, RoastCraft, and Client Preview', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const roastBefore = await api.getWorkspace('roastcraft-coffee-co');
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T3-08',
      skus: [{ sku: 'ISO-LEAK-08', title: 'Isolated Serum', price: 68.0, cogs: 18.0, min_margin_floor: 0.4 }],
    });
    const sim = getSim(ws.skus[0]);
    await api.approveSku(ws.skus[0].id, {
      status: 'approved',
      approved_price: sim.recommended_price,
      approved_strategy: sim.equilibrium_strategy,
    });

    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    await switchWorkspace(page, 'roastcraft-coffee-co');
    const roastAfter = await api.getWorkspace('roastcraft-coffee-co');
    expect(roastAfter.kpis.approved_skus_count).toBe(roastBefore.kpis.approved_skus_count);

    await gotoClientPreview(page, ws.workspace.slug);
    const previewBody = await page.locator('body').innerText();
    expect(previewBody).toContain(ws.workspace.name);
    expect(previewBody).not.toContain('RoastCraft');
    collector.assertZeroCriticalErrors('T3-08');
  });

  test('T3-09: Multi-row import (underwater + competitive + stockout) updates KPIs deterministically on calibration and approval', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: 'T3-OOS-3', title: 'Stockout Import', price: '50.00', compareAtPrice: null, available: false }),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T3-09',
        skus: [],
        rivals: [{ name: 'T3 Stockout Rival', store_url: server.baseUrl }],
      });
      await api.importSkusJson(ws.workspace.id, [
        { sku: 'T3-UW-1', title: 'Underwater Import', price: 30.0, cogs: 28.0, min_margin_floor: 0.35 },
        { sku: 'T3-OK-2', title: 'Healthy Import', price: 55.0, cogs: 15.0, min_margin_floor: 0.35 },
        { sku: 'T3-OOS-3', title: 'Stockout Import', price: 50.0, cogs: 16.0, min_margin_floor: 0.35 },
      ]);
      await api.syncRivals(ws.workspace.id);
      const mid = await api.getWorkspace(ws.workspace.id);
      expect(mid.kpis.total_skus_count).toBe(3);
      expect(mid.kpis.active_stockout_alerts_count).toBeGreaterThanOrEqual(1);

      const uwSku = mid.skus.find((s) => s.sku === 'T3-UW-1')!;
      await api.patchSku(uwSku.id, { cogs: 14.0 });

      const afterPatch = await api.getWorkspace(ws.workspace.id);
      for (const s of afterPatch.skus) {
        const sim = getSim(s);
        await api.approveSku(s.id, {
          status: 'approved',
          approved_price: sim.recommended_price,
          approved_strategy: sim.equilibrium_strategy,
        });
      }

      const finalWs = await api.getWorkspace(ws.workspace.id);
      expect(finalWs.kpis.approved_skus_count).toBe(3);
    } finally {
      await server.close();
    }
  });

  test.describe('T3-10 Mobile Responsive Interactive Flow', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test('T3-10: Mobile 390x844 workspace switch -> What-If -20% -> Payoff Matrix -> Client Preview', async ({ page }) => {
      const collector = attachRuntimeErrorCollector(page);
      await gotoWarRoom(page);
      await switchWorkspace(page, 'roastcraft-coffee-co');
      const p = page.waitForResponse((r) => r.url().includes('/what-if') && r.request().method() === 'POST');
      await setWhatIfSliderPercent(page, 20);
      await p;
      await expect(page.getByTestId('payoff-matrix')).toBeVisible();
      await assertNoHorizontalOverflow(page, 'T3-10 War-Room Mobile');

      await page.getByTestId('client-preview-link').click();
      await expect(page).toHaveURL(/\/preview\/roastcraft-coffee-co/);
      await assertNoHorizontalOverflow(page, 'T3-10 Preview Mobile');
      collector.assertZeroCriticalErrors('T3-10');
    });
  });

  test('T3-11: Rival profile contrast matrix proves Blind Match loses to Equilibrium under Aggressive & Tit-for-Tat', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuSpec = {
      sku: 'T3-PROF-11',
      title: 'Contrast Matrix Whey',
      price: 55.0,
      cogs: 20.0,
      min_margin_floor: 0.35,
      monthly_baseline_units: 220,
      bundle_name: 'Travel Scoop',
      bundle_cost: 2.0,
      bundle_perceived_value: 11.0,
    };

    const sAgg = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuSpec.sku, title: skuSpec.title, price: '46.75', compareAtPrice: '55.00' }),
    });
    const sTft = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuSpec.sku, title: skuSpec.title, price: '52.00', compareAtPrice: null }),
    });
    const sStd = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuSpec.sku, title: skuSpec.title, price: '56.00', compareAtPrice: null }),
    });

    try {
      const wsAgg = await createIsolatedWorkspace(api, {
        tag: 'T3-11-AGG',
        skus: [skuSpec],
        rivals: [{ name: 'Agg', store_url: sAgg.baseUrl, profile_type: 'aggressive_undercutter' }],
      });
      const wsTft = await createIsolatedWorkspace(api, {
        tag: 'T3-11-TFT',
        skus: [skuSpec],
        rivals: [{ name: 'TFT', store_url: sTft.baseUrl, profile_type: 'tit_for_tat' }],
      });
      const wsStd = await createIsolatedWorkspace(api, {
        tag: 'T3-11-STD',
        skus: [skuSpec],
        rivals: [{ name: 'Std', store_url: sStd.baseUrl, profile_type: 'steady_premium' }],
      });

      const simAgg = await api.whatIfSku(wsAgg.skus[0].id, { what_if_discount_pct: -15.0, rounds: 50 });
      const simTft = await api.whatIfSku(wsTft.skus[0].id, { what_if_discount_pct: -15.0, rounds: 50 });
      const simStd = await api.whatIfSku(wsStd.skus[0].id, { what_if_discount_pct: -15.0, rounds: 50 });

      for (const sim of [simAgg, simTft]) {
        const eq = extractColumnProfit(getPayoffColumn(sim.payoff_matrix, 'agent_equilibrium'));
        const match = extractColumnProfit(getPayoffColumn(sim.payoff_matrix, 'match_discount'));
        expect(eq).toBeGreaterThan(match);
        expect(getTrajectoryArray(sim).length).toBeGreaterThanOrEqual(50);
      }
      expect(simAgg.price_war_risk_score).toBeGreaterThanOrEqual(simStd.price_war_risk_score);
      assertSimplexBeliefWeights(getBeliefWeights(wsAgg.rivals[0]));
    } finally {
      await Promise.all([sAgg.close(), sTft.close(), sStd.close()]);
    }
  });

  test('T3-12: Fresh API & BrowserContext persistence verification across mutations without resetting seeded workspaces', async ({ browser, request }) => {
    const api = new EquilibraApiClient(request);
    const seedBefore = await api.getWorkspace('pawpure-pet-nutrition');

    const ws = await createIsolatedWorkspace(api, {
      tag: 'T3-12',
      skus: [{ sku: 'T3-PERS-12', title: 'Persistent Joint Chews', price: 42.0, cogs: 14.0, min_margin_floor: 0.35 }],
    });
    const patched = await api.patchSku(ws.skus[0].id, { cogs: 17.25 });
    const sim = getSim(patched);
    await api.approveSku(ws.skus[0].id, {
      status: 'approved',
      approved_price: sim.recommended_price,
      approved_strategy: sim.equilibrium_strategy,
    });

    // Fresh isolated browser context (no shared memory/cookies)
    const freshContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const freshPage = await freshContext.newPage();
    const collector = attachRuntimeErrorCollector(freshPage);
    try {
      await gotoWarRoom(freshPage);
      await switchWorkspace(freshPage, ws.workspace.slug);
      await expect(freshPage.getByTestId('sku-status-T3-PERS-12')).toContainText(/approved/i);
      const cogsVal = await freshPage.getByTestId('cogs-input-T3-PERS-12').inputValue();
      expect(Number(cogsVal)).toBeCloseTo(17.25, 2);

      const { text } = await api.exportPlaybookCsv(ws.workspace.id, 'approved');
      expect(parseCsv(text).records.length).toBe(1);

      const seedAfter = await api.getWorkspace('pawpure-pet-nutrition');
      expect(seedAfter.skus.length).toBe(seedBefore.skus.length);
      expect(seedAfter.kpis.total_skus_count).toBe(seedBefore.kpis.total_skus_count);
      collector.assertZeroCriticalErrors('T3-12');
    } finally {
      await freshContext.close();
    }
  });
});
