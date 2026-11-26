import * as fs from 'fs';
import * as path from 'path';
import { expect, test } from '@playwright/test';
import {
  buildCaseWhitespaceAndBlankSkuFeed,
  buildLexicalTrapFeed,
  buildNullAndEmptyCompareAtFeed,
  buildPaginatedFeed,
  buildPromoFeed,
  buildStockoutWithoutInventoryQtyFeed,
} from '../fixtures/shopify_feeds';
import {
  createIsolatedWorkspace,
  EquilibraApiClient,
  extractColumnPrice,
  extractColumnProfit,
  getBeliefWeights,
  getPayoffColumn,
  getRivalOffers,
  getSim,
  getStrategyColumn,
  getTrajectoryArray,
  restoreSku,
  SEEDED_SLUGS,
  snapshotSku,
  UI_BASE_URL,
} from '../helpers/api_client';
import { SimulationOut } from '../helpers/types';
import {
  assertNoHorizontalOverflow,
  assertProfitGuardFormula,
  assertSimplexBeliefWeights,
  attachRuntimeErrorCollector,
  parseCurrencyNumber,
} from '../helpers/assertions';
import { findColumnValue, parseCsv } from '../helpers/csv_parser';
import { startMockShopifyServer } from '../helpers/mock_shopify_server';
import {
  approveSkuInUi,
  calibrateSkuCogsInUi,
  fillOnboardingModalAndSubmit,
  getSvgPathSignature,
  gotoClientPreview,
  gotoWarRoom,
  setWhatIfSliderPercent,
  switchWorkspace,
} from '../helpers/ui_helpers';

const FIXTURES_DIR = path.resolve(__dirname, '..', 'fixtures');

test.describe('Tier 1 — Isolated Feature Coverage (F01–F19 x 5 = 95 Tests)', () => {
  // =========================================================================
  // F01: Agent 1 — Market Watcher
  // =========================================================================
  test('T1-F01-01: Market Watcher syncs live promo price and compare_at_price discount', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'TEST-MW-1';
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({
        sku: skuCode,
        title: 'Market Watcher Whey',
        price: '42.50',
        compareAtPrice: '50.00',
        available: true,
      }),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T1-F01-01',
        skus: [{ sku: skuCode, title: 'Market Watcher Whey', price: 50.0, cogs: 18.0, min_margin_floor: 0.35 }],
        rivals: [{ name: 'Mock Rival One', store_url: server.baseUrl, profile_type: 'aggressive_undercutter' }],
      });

      const sync = await api.syncRivals(ws.workspace.id);
      expect(sync.sync_diagnostics.length).toBeGreaterThanOrEqual(1);

      const refreshed = await api.getWorkspace(ws.workspace.id);
      const rival = refreshed.rivals[0];
      expect(rival.last_sync_status).toBe('ok');

      const offers = getRivalOffers(refreshed.skus[0]);
      expect(offers.length).toBeGreaterThanOrEqual(1);
      expect(offers[0].price).toBeCloseTo(42.5, 2);
      expect(offers[0].discount_pct).toBeCloseTo(15.0, 1);
      expect(offers[0].available).toBe(true);
    } finally {
      await server.close();
    }
  });

  test('T1-F01-02: Market Watcher detects price_drop_detected and tracks previous_price across syncs', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'TEST-MW-DROP';
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({
        sku: skuCode,
        title: 'Drop Watch Creatine',
        price: '42.50',
        compareAtPrice: '50.00',
        available: true,
      }),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T1-F01-02',
        skus: [{ sku: skuCode, title: 'Drop Watch Creatine', price: 50.0, cogs: 16.0, min_margin_floor: 0.35 }],
        rivals: [{ name: 'Drop Rival', store_url: server.baseUrl, profile_type: 'tit_for_tat' }],
      });
      await api.syncRivals(ws.workspace.id);

      server.setBehavior({
        type: 'json',
        body: buildPromoFeed({
          sku: skuCode,
          title: 'Drop Watch Creatine',
          price: '38.00',
          compareAtPrice: '50.00',
          available: true,
        }),
      });
      await api.syncRivals(ws.workspace.id);

      const refreshed = await api.getWorkspace(ws.workspace.id);
      const offers = getRivalOffers(refreshed.skus[0]);
      expect(offers.length).toBeGreaterThanOrEqual(1);
      expect(offers[0].price).toBeCloseTo(38.0, 2);
      expect(offers[0].previous_price).toBeCloseTo(42.5, 2);
      expect(offers[0].price_drop_detected).toBe(true);
    } finally {
      await server.close();
    }
  });

  test('T1-F01-03: Market Watcher detects available=false stockout and increments KPI alert count', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'TEST-MW-OOS';
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({
        sku: skuCode,
        title: 'OOS Watch Greens',
        price: '45.00',
        compareAtPrice: null,
        available: false,
      }),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T1-F01-03',
        skus: [{ sku: skuCode, title: 'OOS Watch Greens', price: 46.0, cogs: 15.0, min_margin_floor: 0.35 }],
        rivals: [{ name: 'OOS Rival', store_url: server.baseUrl, profile_type: 'steady_premium' }],
      });
      await api.syncRivals(ws.workspace.id);

      const refreshed = await api.getWorkspace(ws.workspace.id);
      const offers = getRivalOffers(refreshed.skus[0]);
      expect(offers[0].available).toBe(false);
      expect(refreshed.kpis.active_stockout_alerts_count).toBeGreaterThanOrEqual(1);
    } finally {
      await server.close();
    }
  });

  test('T1-F01-04: Market Watcher syncs 3 distinct rivals and returns per-rival sync_diagnostics', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'TEST-MW-3RIV';
    const s1 = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'Triple Sync Pack', price: '39.00', compareAtPrice: '45.00' }),
    });
    const s2 = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'Triple Sync Pack', price: '44.00', compareAtPrice: null }),
    });
    const s3 = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'Triple Sync Pack', price: '49.00', compareAtPrice: null, available: false }),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T1-F01-04',
        skus: [{ sku: skuCode, title: 'Triple Sync Pack', price: 45.0, cogs: 14.0, min_margin_floor: 0.35 }],
        rivals: [
          { name: 'Rival Alpha', store_url: s1.baseUrl, profile_type: 'aggressive_undercutter' },
          { name: 'Rival Beta', store_url: s2.baseUrl, profile_type: 'tit_for_tat' },
          { name: 'Rival Gamma', store_url: s3.baseUrl, profile_type: 'steady_premium' },
        ],
      });

      const sync = await api.syncRivals(ws.workspace.id);
      expect(sync.sync_diagnostics.length).toBe(3);
      for (const diag of sync.sync_diagnostics) {
        expect(diag.status).toBe('ok');
      }
      const refreshed = await api.getWorkspace(ws.workspace.id);
      expect(getRivalOffers(refreshed.skus[0]).length).toBe(3);
    } finally {
      await Promise.all([s1.close(), s2.close(), s3.close()]);
    }
  });

  test('T1-F01-05: UI sync-rivals-btn triggers sync endpoint and shows sync-diagnostics cleanly', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'TEST-MW-UI';
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'UI Sync Serum', price: '52.00', compareAtPrice: '60.00' }),
    });

    const collector = attachRuntimeErrorCollector(page);
    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T1-F01-05',
        skus: [{ sku: skuCode, title: 'UI Sync Serum', price: 58.0, cogs: 18.0, min_margin_floor: 0.4 }],
        rivals: [{ name: 'UI Mock Rival', store_url: server.baseUrl, profile_type: 'tit_for_tat' }],
      });

      await gotoWarRoom(page);
      await switchWorkspace(page, ws.workspace.slug);
      await expect(page.getByTestId(`sku-row-${skuCode}`)).toBeVisible();

      const syncBtn = page.getByTestId('sync-rivals-btn');
      await expect(syncBtn).toBeVisible();
      const syncPromise = page.waitForResponse(
        (res) => res.url().includes('/rivals/sync') && res.request().method() === 'POST'
      );
      await syncBtn.click();
      const syncRes = await syncPromise;
      expect(syncRes.status()).toBe(200);

      const diagBanner = page.getByTestId('sync-diagnostics');
      await expect(diagBanner).toBeVisible();
      await expect(diagBanner).not.toBeEmpty();
      collector.assertZeroCriticalErrors('T1-F01-05');
    } finally {
      await server.close();
    }
  });

  // =========================================================================
  // F02: Agent 2 — Profit Guard
  // =========================================================================
  test('T1-F02-01: Profit Guard computes exact min_safe_price and current gross margin', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T1-F02-01',
      skus: [
        {
          sku: 'PG-EXACT-01',
          title: 'Profit Guard Exact Formula',
          price: 55.0,
          cogs: 20.0,
          min_margin_floor: 0.5,
        },
      ],
    });

    const sku = ws.skus[0];
    assertProfitGuardFormula(sku.min_safe_price, 20.0, 0.5);
    expect(sku.min_safe_price).toBeCloseTo(40.0, 2);
    expect((sku.price - sku.cogs) / sku.price).toBeCloseTo((55 - 20) / 55, 4);

    const marginPct = sku.current_gross_margin_pct ?? sku.gross_margin_pct;
    expect(typeof marginPct).toBe('number');
    expect(Number.isFinite(marginPct)).toBe(true);
    // Support either percentage (63.64) or ratio (0.6364)
    const normalized = marginPct! > 1 ? marginPct! / 100 : marginPct!;
    expect(normalized).toBeCloseTo((55 - 20) / 55, 2);
  });

  test('T1-F02-02: Profit Guard enforces recommended_price >= min_safe_price under deep rival undercut', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'PG-CLAMP-02';
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'Undercut Target', price: '25.00', compareAtPrice: '50.00' }),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T1-F02-02',
        skus: [{ sku: skuCode, title: 'Undercut Target', price: 55.0, cogs: 20.0, min_margin_floor: 0.5 }],
        rivals: [{ name: 'Deep Discounter', store_url: server.baseUrl, profile_type: 'aggressive_undercutter' }],
      });

      const simRes = await api.simulateWorkspace(ws.workspace.id, { what_if_discount_pct: -20 });
      const sim = getSim(simRes.skus[0]);
      expect(simRes.skus[0].min_safe_price).toBeCloseTo(40.0, 2);
      expect(sim.recommended_price).toBeGreaterThanOrEqual(simRes.skus[0].min_safe_price - 0.01);
    } finally {
      await server.close();
    }
  });

  test('T1-F02-03: Calibrating COGS via PATCH updates min_safe_price and enforces new floor on simulation', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T1-F02-03',
      skus: [{ sku: 'PG-PATCH-03', title: 'Calibrate Floor', price: 55.0, cogs: 20.0, min_margin_floor: 0.4 }],
    });

    const skuId = ws.skus[0].id;
    const patched = await api.patchSku(skuId, { cogs: 30.0, min_margin_floor: 0.4 });
    assertProfitGuardFormula(patched.min_safe_price, 30.0, 0.4);
    expect(getSim(patched).recommended_price).toBeGreaterThanOrEqual(50.0 - 0.01);
  });

  test('T1-F02-04: Approving SKU at exact boundary min_safe_price succeeds', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T1-F02-04',
      skus: [{ sku: 'PG-BOUND-04', title: 'Exact Boundary Approve', price: 60.0, cogs: 24.0, min_margin_floor: 0.4 }],
    });

    const sku = ws.skus[0];
    const approved = await api.approveSku(sku.id, {
      status: 'approved',
      approved_price: Number(sku.min_safe_price.toFixed(2)),
      approved_strategy: 'hold_price',
    });
    expect(approved.approval_status).toBe('approved');
    expect(approved.approved_price).toBeCloseTo(sku.min_safe_price, 2);
  });

  test('T1-F02-05: UI displays Profit Guard floor and safe equilibrium price on Payoff Matrix', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'PG-UI-05';
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'Guardrail UI Item', price: '30.00', compareAtPrice: '50.00' }),
    });

    const collector = attachRuntimeErrorCollector(page);
    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T1-F02-05',
        skus: [{ sku: skuCode, title: 'Guardrail UI Item', price: 52.0, cogs: 22.0, min_margin_floor: 0.45 }],
        rivals: [{ name: 'Flash Rival', store_url: server.baseUrl, profile_type: 'aggressive_undercutter' }],
      });

      await gotoWarRoom(page);
      await switchWorkspace(page, ws.workspace.slug);
      await expect(page.getByTestId(`sku-row-${skuCode}`)).toBeVisible();
      await expect(page.getByTestId('payoff-equilibrium')).toBeVisible();
      await expect(page.getByTestId('payoff-match-discount')).toBeVisible();
      const eqText = await page.getByTestId('payoff-equilibrium').innerText();
      expect(eqText).toMatch(/\$\d+/);
      collector.assertZeroCriticalErrors('T1-F02-05');
    } finally {
      await server.close();
    }
  });

  // =========================================================================
  // F03: Agent 3 — Rival Predictors
  // =========================================================================
  test('T1-F03-01: Seeded apex-vitality-supplements exposes 3 rival profiles with valid simplex belief_weights', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('apex-vitality-supplements');
    expect(ws.rivals.length).toBeGreaterThanOrEqual(4);

    const profiles = new Set(ws.rivals.map((r) => r.profile_type));
    expect(profiles.has('aggressive_undercutter')).toBe(true);
    expect(profiles.has('tit_for_tat')).toBe(true);
    expect(profiles.has('steady_premium')).toBe(true);

    for (const rival of ws.rivals) {
      assertSimplexBeliefWeights(getBeliefWeights(rival));
    }
  });

  test('T1-F03-02: Aggressive Undercutter produces higher price_war_risk_score and lower Blind Match profit than Steady Premium', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuTemplate = {
      sku: 'RP-COMPARE-1',
      title: 'Predictor Contrast SKU',
      price: 50.0,
      cogs: 18.0,
      min_margin_floor: 0.35,
      monthly_baseline_units: 200,
    };

    const aggressiveServer = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuTemplate.sku, title: skuTemplate.title, price: '42.00', compareAtPrice: '50.00' }),
    });
    const steadyServer = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuTemplate.sku, title: skuTemplate.title, price: '50.00', compareAtPrice: null }),
    });

    try {
      const wsAgg = await createIsolatedWorkspace(api, {
        tag: 'T1-F03-02-AGG',
        skus: [skuTemplate],
        rivals: [{ name: 'Agg Rival', store_url: aggressiveServer.baseUrl, profile_type: 'aggressive_undercutter' }],
      });
      const wsSteady = await createIsolatedWorkspace(api, {
        tag: 'T1-F03-02-STD',
        skus: [skuTemplate],
        rivals: [{ name: 'Steady Rival', store_url: steadyServer.baseUrl, profile_type: 'steady_premium' }],
      });

      const simAgg = getSim((await api.simulateWorkspace(wsAgg.workspace.id)).skus[0]);
      const simSteady = getSim((await api.simulateWorkspace(wsSteady.workspace.id)).skus[0]);

      expect(simAgg.price_war_risk_score).toBeGreaterThan(simSteady.price_war_risk_score);
      const aggMatchProfit = extractColumnProfit(getPayoffColumn(simAgg.payoff_matrix, 'match_discount'));
      const steadyMatchProfit = extractColumnProfit(getPayoffColumn(simSteady.payoff_matrix, 'match_discount'));
      expect(aggMatchProfit).toBeLessThan(steadyMatchProfit);
    } finally {
      await Promise.all([aggressiveServer.close(), steadyServer.close()]);
    }
  });

  test('T1-F03-03: Tit-for-Tat rival under -15% What-If recommends Hold or Hold+Bundle over Blind Match', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'RP-TFT-03';
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'TFT Whey', price: '48.00', compareAtPrice: null }),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T1-F03-03',
        skus: [
          {
            sku: skuCode,
            title: 'TFT Whey',
            price: 48.0,
            cogs: 18.0,
            min_margin_floor: 0.35,
            bundle_name: 'Shaker',
            bundle_cost: 2.0,
            bundle_perceived_value: 10.0,
          },
        ],
        rivals: [{ name: 'TFT Rival', store_url: server.baseUrl, profile_type: 'tit_for_tat' }],
      });

      const whatIf = await api.whatIfSku(ws.skus[0].id, { what_if_discount_pct: -15.0 });
      expect(['hold_price', 'hold_plus_bundle']).toContain(whatIf.equilibrium_strategy);
      const matchProfit = extractColumnProfit(getPayoffColumn(whatIf.payoff_matrix, 'match_discount'));
      const eqProfit = extractColumnProfit(getPayoffColumn(whatIf.payoff_matrix, 'agent_equilibrium'));
      expect(eqProfit).toBeGreaterThan(matchProfit);
    } finally {
      await server.close();
    }
  });

  test('T1-F03-04: Bayesian belief_weights update after observing aggressive -25% price drop on sync', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'RP-BAYES-04';
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'Bayes Item', price: '50.00', compareAtPrice: null }),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T1-F03-04',
        skus: [{ sku: skuCode, title: 'Bayes Item', price: 50.0, cogs: 16.0, min_margin_floor: 0.35 }],
        rivals: [{ name: 'Shifting Rival', store_url: server.baseUrl, profile_type: 'steady_premium' }],
      });

      const initialWeights = { ...getBeliefWeights(ws.rivals[0]) };
      assertSimplexBeliefWeights(initialWeights);

      server.setBehavior({
        type: 'json',
        body: buildPromoFeed({ sku: skuCode, title: 'Bayes Item', price: '37.50', compareAtPrice: '50.00' }),
      });
      await api.syncRivals(ws.workspace.id);

      const updated = await api.getWorkspace(ws.workspace.id);
      const afterWeights = getBeliefWeights(updated.rivals[0]);
      assertSimplexBeliefWeights(afterWeights);
      expect(afterWeights.aggressive_undercutter).toBeGreaterThan(initialWeights.aggressive_undercutter);
    } finally {
      await server.close();
    }
  });

  test('T1-F03-05: UI displays rival intelligence profiles and bounded Price-War Risk KPI', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    const riskText = await page.getByTestId('kpi-price-war-risk').innerText();
    const riskNum = parseCurrencyNumber(riskText);
    expect(riskNum).toBeGreaterThanOrEqual(0);
    expect(riskNum).toBeLessThanOrEqual(100);
    const bodyText = await page.locator('body').innerText();
    expect(bodyText).toMatch(/aggressive|tit[-\s]for[-\s]tat|steady|premium/i);
    collector.assertZeroCriticalErrors('T1-F03-05');
  });

  // =========================================================================
  // F04: Agent 4 — Shopper Behavior (MNL)
  // =========================================================================
  test('T1-F04-01: MNL demand produces finite positive baseline and projected 30d profits', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'MNL-BASE-01';
    const s1 = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'MNL Base', price: '45.00', compareAtPrice: null }),
    });
    const s2 = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'MNL Base', price: '47.00', compareAtPrice: null }),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T1-F04-01',
        skus: [{ sku: skuCode, title: 'MNL Base', price: 45.0, cogs: 15.0, min_margin_floor: 0.35 }],
        rivals: [
          { name: 'R1', store_url: s1.baseUrl, profile_type: 'tit_for_tat' },
          { name: 'R2', store_url: s2.baseUrl, profile_type: 'steady_premium' },
        ],
      });

      const res = await api.whatIfSku(ws.skus[0].id, {
        what_if_discount_pct: 0.0,
        simulate_rival_stockout: false,
      });
      expect(Number.isFinite(res.baseline_30d_profit)).toBe(true);
      expect(Number.isFinite(res.projected_30d_profit)).toBe(true);
      expect(res.baseline_30d_profit).toBeGreaterThan(0);
      expect(res.projected_30d_profit).toBeGreaterThan(0);
    } finally {
      await Promise.all([s1.close(), s2.close()]);
    }
  });

  test('T1-F04-02: MNL redistributes demand spillover when rival transitions to stockout', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'MNL-OOS-02';
    const s1 = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'MNL Spillover', price: '44.00', compareAtPrice: null, available: true }),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T1-F04-02',
        skus: [{ sku: skuCode, title: 'MNL Spillover', price: 45.0, cogs: 15.0, min_margin_floor: 0.35 }],
        rivals: [{ name: 'Stockout Rival', store_url: s1.baseUrl, profile_type: 'steady_premium' }],
      });

      const inStockSim = await api.whatIfSku(ws.skus[0].id, {
        what_if_discount_pct: 0.0,
        simulate_rival_stockout: false,
      });
      const stockoutSim = await api.whatIfSku(ws.skus[0].id, {
        what_if_discount_pct: 0.0,
        simulate_rival_stockout: true,
      });
      expect(stockoutSim.projected_30d_profit).toBeGreaterThan(inStockSim.projected_30d_profit);
    } finally {
      await s1.close();
    }
  });

  test('T1-F04-03: Higher bundle_perceived_value boosts hold_plus_bundle payoff over zero-bundle baseline', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T1-F04-03',
      skus: [
        {
          sku: 'MNL-BND-03',
          title: 'Bundle Sensitivity SKU',
          price: 50.0,
          cogs: 16.0,
          min_margin_floor: 0.35,
          bundle_name: 'No Bundle',
          bundle_cost: 0.0,
          bundle_perceived_value: 0.0,
        },
      ],
    });

    const skuId = ws.skus[0].id;
    const before = getSim(ws.skus[0]);
    const beforeBundleProfit = extractColumnProfit(
      getStrategyColumn(before.payoff_matrix, 'hold_plus_bundle')
    );

    const patched = await api.patchSku(skuId, {
      bundle_name: 'Premium Insulated Shaker',
      bundle_cost: 2.0,
      bundle_perceived_value: 14.0,
    });
    const after = getSim(patched);
    const afterBundleProfit = extractColumnProfit(
      getStrategyColumn(after.payoff_matrix, 'hold_plus_bundle')
    );

    expect(afterBundleProfit).toBeGreaterThan(beforeBundleProfit);
  });

  test('T1-F04-04: High price_sensitive_share vs brand-loyal segment alters Payoff Matrix sensitivity', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const sku = {
      sku: 'MNL-SEG-04',
      title: 'Segment Test',
      price: 52.0,
      cogs: 16.0,
      min_margin_floor: 0.35,
      monthly_baseline_units: 200,
    };
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: sku.sku, title: sku.title, price: '44.00', compareAtPrice: '52.00' }),
    });

    try {
      const wsPriceSens = await createIsolatedWorkspace(api, {
        tag: 'T1-F04-04-PS',
        price_sensitive_share: 0.85,
        skus: [sku],
        rivals: [{ name: 'Seg Rival', store_url: server.baseUrl, profile_type: 'aggressive_undercutter' }],
      });
      const wsLoyal = await createIsolatedWorkspace(api, {
        tag: 'T1-F04-04-BL',
        price_sensitive_share: 0.25,
        skus: [sku],
        rivals: [{ name: 'Seg Rival', store_url: server.baseUrl, profile_type: 'aggressive_undercutter' }],
      });

      const holdProfitPS = extractColumnProfit(
        getPayoffColumn(getSim(wsPriceSens.skus[0]).payoff_matrix, 'hold')
      );
      const holdProfitBL = extractColumnProfit(
        getPayoffColumn(getSim(wsLoyal.skus[0]).payoff_matrix, 'hold')
      );
      expect(holdProfitPS).not.toBeCloseTo(holdProfitBL, 1);
    } finally {
      await server.close();
    }
  });

  test('T1-F04-05: UI displays stockout spillover upside and rationale for stockout-affected SKU', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('apex-vitality-supplements');
    const stockoutSku = ws.skus.find((s) =>
      getRivalOffers(s).some((o) => o.available === false)
    );
    expect(
      stockoutSku,
      'Expected apex-vitality-supplements to have at least one SKU with an out-of-stock rival'
    ).toBeDefined();

    const sim = getSim(stockoutSku!);
    expect(sim.why_behind_move.trim().length).toBeGreaterThan(10);

    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    await page.getByTestId(`sku-row-${stockoutSku!.sku}`).click();
    const eqCard = page.getByTestId('payoff-equilibrium');
    await expect(eqCard).toBeVisible();
    const cardText = await eqCard.innerText();
    expect(cardText).toMatch(/\$\d+/);
    const matrixText = await page.getByTestId('payoff-matrix').innerText();
    expect(matrixText.trim().length).toBeGreaterThan(20);
    expect(await page.locator('body').innerText()).toMatch(/stockout|out of stock|spillover|uplift/i);
    collector.assertZeroCriticalErrors('T1-F04-05');
  });

  // =========================================================================
  // F05: Agent 5 — Pricing Strategist (50+ Rounds)
  // =========================================================================
  test('T1-F05-01: Simulation produces >= 50 rounds of Fictitious Play trajectories', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T1-F05-01' });
    const simRes = await api.simulateWorkspace(ws.workspace.id, { rounds: 50 });
    const sim = getSim(simRes.skus[0]);
    const rounds = getTrajectoryArray(sim);
    expect(rounds.length).toBeGreaterThanOrEqual(50);
  });

  test('T1-F05-02: Every trajectory round has finite numbers and respects Profit Guard floor', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('apex-vitality-supplements');
    for (const sku of ws.skus) {
      const sim = getSim(sku);
      expect(sim.recommended_price).toBeGreaterThanOrEqual(sku.min_safe_price - 0.01);
      const rounds = getTrajectoryArray(sim);
      expect(rounds.length).toBeGreaterThanOrEqual(50);

      for (const pt of rounds) {
        expect(Number.isFinite(pt.round)).toBe(true);
        let numericMetricsCount = 0;

        if (pt.prices && typeof pt.prices === 'object') {
          const entries = Object.entries(pt.prices);
          expect(entries.length).toBeGreaterThanOrEqual(1);
          for (const [key, val] of entries) {
            expect(typeof val).toBe('number');
            expect(Number.isFinite(val)).toBe(true);
            numericMetricsCount++;
            if (
              key === sim.equilibrium_strategy ||
              /recommended|equilibrium|hold|bundle|uplift/i.test(key)
            ) {
              expect(val).toBeGreaterThanOrEqual(sku.min_safe_price - 0.01);
            }
          }
        }

        if (pt.profits && typeof pt.profits === 'object') {
          const entries = Object.entries(pt.profits);
          expect(entries.length).toBeGreaterThanOrEqual(1);
          for (const [, val] of entries) {
            expect(typeof val).toBe('number');
            expect(Number.isFinite(val)).toBe(true);
            numericMetricsCount++;
          }
        }

        for (const [key, val] of Object.entries(pt)) {
          if (key === 'round' || key === 'prices' || key === 'profits') continue;
          if (typeof val === 'number') {
            expect(Number.isFinite(val)).toBe(true);
            numericMetricsCount++;
            if (/(recommended|equilibrium).*price|price.*(recommended|equilibrium)/i.test(key)) {
              expect(val).toBeGreaterThanOrEqual(sku.min_safe_price - 0.01);
            }
          }
        }

        expect(numericMetricsCount).toBeGreaterThanOrEqual(1);
      }
    }
  });

  test('T1-F05-03: In Prisoner Dilemma price war (-15% shock), equilibrium beats blind_match_discount', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'STRAT-PD-03';
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'PD Whey', price: '42.50', compareAtPrice: '50.00' }),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T1-F05-03',
        skus: [
          {
            sku: skuCode,
            title: 'PD Whey',
            price: 50.0,
            cogs: 20.0,
            min_margin_floor: 0.35,
            bundle_name: 'Shaker',
            bundle_cost: 2.0,
            bundle_perceived_value: 10.0,
          },
        ],
        rivals: [{ name: 'PD Rival', store_url: server.baseUrl, profile_type: 'aggressive_undercutter' }],
      });

      const res = await api.whatIfSku(ws.skus[0].id, { what_if_discount_pct: -15.0 });
      const eqProfit = extractColumnProfit(getPayoffColumn(res.payoff_matrix, 'agent_equilibrium'));
      const matchProfit = extractColumnProfit(getPayoffColumn(res.payoff_matrix, 'match_discount'));
      expect(eqProfit).toBeGreaterThan(matchProfit);
      expect(res.equilibrium_strategy).not.toBe('blind_match_discount');
    } finally {
      await server.close();
    }
  });

  test('T1-F05-04: Stockout scenario unlocks positive Stockout Price Uplift above current price', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'STRAT-OOS-04';
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'Uplift Target', price: '45.00', compareAtPrice: null, available: false }),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T1-F05-04',
        skus: [{ sku: skuCode, title: 'Uplift Target', price: 45.0, cogs: 15.0, min_margin_floor: 0.35 }],
        rivals: [{ name: 'OOS Rival', store_url: server.baseUrl, profile_type: 'steady_premium' }],
      });

      const res = await api.whatIfSku(ws.skus[0].id, {
        what_if_discount_pct: 0.0,
        simulate_rival_stockout: true,
      });
      expect(res.equilibrium_strategy).toBe('stockout_price_uplift');
      expect(res.projected_30d_upside).toBeGreaterThan(0);
      expect(res.recommended_price).toBeGreaterThan(45.0);
      const upliftCol = getStrategyColumn(res.payoff_matrix, 'stockout_price_uplift');
      expect(extractColumnProfit(upliftCol)).toBeGreaterThan(res.baseline_30d_profit);
    } finally {
      await server.close();
    }
  });

  test('T1-F05-05: Identical What-If simulation inputs produce deterministic identical outputs', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T1-F05-05' });
    const skuId = ws.skus[0].id;
    const run1 = await api.whatIfSku(skuId, { what_if_discount_pct: -15.0, rounds: 50 });
    const run2 = await api.whatIfSku(skuId, { what_if_discount_pct: -15.0, rounds: 50 });
    expect(run1.equilibrium_strategy).toBe(run2.equilibrium_strategy);
    expect(run1.recommended_price).toBeCloseTo(run2.recommended_price, 4);
    expect(run1.projected_30d_profit).toBeCloseTo(run2.projected_30d_profit, 4);
  });

  // =========================================================================
  // F06: Candidate Strategies & Payoff Matrix
  // =========================================================================
  test('T1-F06-01: Payoff Matrix exposes match_discount, hold, agent_equilibrium, and all 4 candidate strategies', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('apex-vitality-supplements');
    const sim = getSim(ws.skus[0]);
    expect(sim.payoff_matrix.match_discount).toBeDefined();
    expect(sim.payoff_matrix.hold).toBeDefined();
    expect(sim.payoff_matrix.agent_equilibrium).toBeDefined();
    expect(sim.payoff_matrix.all_strategies).toBeDefined();
    const allStrats = sim.payoff_matrix.all_strategies!;
    const count = Array.isArray(allStrats) ? allStrats.length : Object.keys(allStrats).length;
    expect(count).toBeGreaterThanOrEqual(4);
  });

  test('T1-F06-02: Each Payoff Matrix column contains numeric price, profit, and explanation', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('apex-vitality-supplements');
    const matrix = getSim(ws.skus[0]).payoff_matrix;
    for (const key of ['match_discount', 'hold', 'agent_equilibrium'] as const) {
      const col = getPayoffColumn(matrix, key);
      expect(Number.isFinite(extractColumnPrice(col))).toBe(true);
      expect(Number.isFinite(extractColumnProfit(col))).toBe(true);
    }
  });

  test('T1-F06-03: Every simulated SKU includes non-empty why_behind_move rationale', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('apex-vitality-supplements');
    for (const sku of ws.skus) {
      const sim = getSim(sku);
      expect(typeof sim.why_behind_move).toBe('string');
      expect(sim.why_behind_move.trim().length).toBeGreaterThan(10);
    }
  });

  test('T1-F06-04: UI renders 3 Payoff Matrix columns with currency metrics', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    await expect(page.getByTestId('payoff-matrix')).toBeVisible();
    for (const tid of ['payoff-match-discount', 'payoff-hold', 'payoff-equilibrium']) {
      const card = page.getByTestId(tid);
      await expect(card).toBeVisible();
      expect(await card.innerText()).toMatch(/\$\d+/);
    }
    collector.assertZeroCriticalErrors('T1-F06-04');
  });

  test('T1-F06-05: Clicking a different SKU row in sku-table updates Payoff Matrix', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('apex-vitality-supplements');
    expect(ws.skus.length).toBeGreaterThanOrEqual(2);

    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    await page.getByTestId(`sku-row-${ws.skus[0].sku}`).click();
    const firstMatrixText = await page.getByTestId('payoff-matrix').innerText();

    await page.getByTestId(`sku-row-${ws.skus[1].sku}`).click();
    await expect(page.getByTestId('payoff-matrix')).not.toHaveText(firstMatrixText);
    collector.assertZeroCriticalErrors('T1-F06-05');
  });

  // =========================================================================
  // F07: Shopify /products.json Live Parser
  // =========================================================================
  test('T1-F07-01: Parser extracts numeric price, compare_at_price, discount_pct, and available from Shopify JSON', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'SHP-PARSE-01';
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({
        sku: skuCode,
        title: 'Shopify Parse Pro',
        price: '49.00',
        compareAtPrice: '60.00',
        available: true,
      }),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T1-F07-01',
        skus: [{ sku: skuCode, title: 'Shopify Parse Pro', price: 60.0, cogs: 20.0, min_margin_floor: 0.35 }],
        rivals: [{ name: 'Parse Rival', store_url: server.baseUrl }],
      });
      await api.syncRivals(ws.workspace.id);
      const refreshed = await api.getWorkspace(ws.workspace.id);
      const offer = getRivalOffers(refreshed.skus[0])[0];
      expect(offer.price).toBeCloseTo(49.0, 2);
      expect(offer.compare_at_price).toBeCloseTo(60.0, 2);
      expect(offer.discount_pct).toBeCloseTo(18.33, 1);
      expect(offer.available).toBe(true);
    } finally {
      await server.close();
    }
  });

  test('T1-F07-02: Parser paginates /products.json?limit=250&page=1,2 and matches SKU on page 2', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'SHP-PAGE2-SKU';
    const pages = buildPaginatedFeed({
      page1Count: 250,
      targetSku: skuCode,
      targetTitle: 'Page 2 Target Supplement',
      targetPrice: '39.00',
      targetCompareAt: '48.00',
    });
    const server = await startMockShopifyServer({
      type: 'paginated',
      pages: { 1: pages.page1, 2: pages.page2, 3: pages.page3 },
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T1-F07-02',
        skus: [{ sku: skuCode, title: 'Page 2 Target Supplement', price: 48.0, cogs: 15.0, min_margin_floor: 0.35 }],
        rivals: [{ name: 'Paginated Rival', store_url: server.baseUrl }],
      });
      await api.syncRivals(ws.workspace.id);
      expect(server.requestLog.some((r) => r.page === 1)).toBe(true);
      expect(server.requestLog.some((r) => r.page === 2)).toBe(true);
      const refreshed = await api.getWorkspace(ws.workspace.id);
      const offers = getRivalOffers(refreshed.skus[0]);
      expect(offers.length).toBeGreaterThanOrEqual(1);
      expect(offers[0].price).toBeCloseTo(39.0, 2);
    } finally {
      await server.close();
    }
  });

  test('T1-F07-03: Parser detects stockout purely from available=false even when inventory_quantity is omitted', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'SHP-NOINV-03';
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildStockoutWithoutInventoryQtyFeed(skuCode, 'No Inventory Qty Product', '45.00'),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T1-F07-03',
        skus: [{ sku: skuCode, title: 'No Inventory Qty Product', price: 45.0, cogs: 14.0, min_margin_floor: 0.35 }],
        rivals: [{ name: 'NoInv Rival', store_url: server.baseUrl }],
      });
      await api.syncRivals(ws.workspace.id);
      const refreshed = await api.getWorkspace(ws.workspace.id);
      expect(getRivalOffers(refreshed.skus[0])[0].available).toBe(false);
    } finally {
      await server.close();
    }
  });

  test('T1-F07-04: Parser compares price vs compare_at_price numerically (98.00 < 135.00 lexical trap)', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'SHP-LEX-04';
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildLexicalTrapFeed(skuCode, 'Lexical Price Test Product'),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T1-F07-04',
        skus: [{ sku: skuCode, title: 'Lexical Price Test Product', price: 135.0, cogs: 40.0, min_margin_floor: 0.35 }],
        rivals: [{ name: 'Lex Rival', store_url: server.baseUrl }],
      });
      await api.syncRivals(ws.workspace.id);
      const refreshed = await api.getWorkspace(ws.workspace.id);
      const offer = getRivalOffers(refreshed.skus[0])[0];
      expect(offer.price).toBeCloseTo(98.0, 2);
      expect(offer.compare_at_price).toBeCloseTo(135.0, 2);
      expect(offer.discount_pct).toBeCloseTo(27.41, 1);
    } finally {
      await server.close();
    }
  });

  test('T1-F07-05: Parser handles compare_at_price null and empty string as 0.0% discount', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuA = 'SHP-NULL-A';
    const skuB = 'SHP-EMPTY-B';
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildNullAndEmptyCompareAtFeed(skuA, skuB),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T1-F07-05',
        skus: [
          { sku: skuA, title: 'Null CompareAt Product', price: 45.0, cogs: 15.0, min_margin_floor: 0.35 },
          { sku: skuB, title: 'Empty CompareAt Product', price: 50.0, cogs: 16.0, min_margin_floor: 0.35 },
        ],
        rivals: [{ name: 'NullCompare Rival', store_url: server.baseUrl }],
      });
      await api.syncRivals(ws.workspace.id);
      const refreshed = await api.getWorkspace(ws.workspace.id);
      for (const s of refreshed.skus) {
        const offer = getRivalOffers(s)[0];
        expect(offer.discount_pct).toBeCloseTo(0.0, 2);
      }
    } finally {
      await server.close();
    }
  });

  // =========================================================================
  // F08: SKU Matching Engine
  // =========================================================================
  test('T1-F08-01: Matching engine normalizes case and surrounding whitespace in SKU codes', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildCaseWhitespaceAndBlankSkuFeed({
        caseSku: 'APX-WHEY-2LB',
        caseTitle: 'Whey Isolate Case Test',
        casePrice: '51.00',
        blankSkuTitle: 'Unrelated Product',
        blankSkuPrice: '19.00',
      }),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T1-F08-01',
        skus: [{ sku: 'APX-WHEY-2LB', title: 'Whey Isolate Case Test', price: 56.0, cogs: 20.0, min_margin_floor: 0.35 }],
        rivals: [{ name: 'Case Rival', store_url: server.baseUrl }],
      });
      await api.syncRivals(ws.workspace.id);
      const refreshed = await api.getWorkspace(ws.workspace.id);
      const offers = getRivalOffers(refreshed.skus[0]);
      expect(offers.length).toBe(1);
      expect(offers[0].price).toBeCloseTo(51.0, 2);
    } finally {
      await server.close();
    }
  });

  test('T1-F08-02: Matching engine falls back to title/handle match when rival variant SKU is blank', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildCaseWhitespaceAndBlankSkuFeed({
        caseSku: 'OTHER-SKU',
        caseTitle: 'Other Product',
        casePrice: '20.00',
        blankSkuTitle: 'Magnesium Glycinate 90 Capsules',
        blankSkuPrice: '29.50',
      }),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T1-F08-02',
        skus: [{ sku: 'APX-MAG-90', title: 'Magnesium Glycinate 90 Capsules', price: 34.0, cogs: 10.0, min_margin_floor: 0.35 }],
        rivals: [{ name: 'BlankSku Rival', store_url: server.baseUrl }],
      });
      await api.syncRivals(ws.workspace.id);
      const refreshed = await api.getWorkspace(ws.workspace.id);
      const offers = getRivalOffers(refreshed.skus[0]);
      expect(offers.length).toBe(1);
      expect(offers[0].price).toBeCloseTo(29.5, 2);
    } finally {
      await server.close();
    }
  });

  test('T1-F08-03: Unrelated rival catalog items are ignored and do not pollute matched SKU offers', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const pages = buildPaginatedFeed({
      page1Count: 5,
      targetSku: 'ONLY-MATCH-1',
      targetTitle: 'Exact Target Product',
      targetPrice: '41.00',
    });
    const server = await startMockShopifyServer({
      type: 'json',
      body: { products: [...pages.page1.products, ...pages.page2.products] },
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T1-F08-03',
        skus: [{ sku: 'ONLY-MATCH-1', title: 'Exact Target Product', price: 45.0, cogs: 15.0, min_margin_floor: 0.35 }],
        rivals: [{ name: 'Noisy Catalog Rival', store_url: server.baseUrl }],
      });
      await api.syncRivals(ws.workspace.id);
      const refreshed = await api.getWorkspace(ws.workspace.id);
      const offers = getRivalOffers(refreshed.skus[0]);
      expect(offers.length).toBe(1);
      expect(offers[0].price).toBeCloseTo(41.0, 2);
    } finally {
      await server.close();
    }
  });

  test('T1-F08-04: Overlapping SKU matched across 3 rivals preserves all 3 distinct price points', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'MULTI-MATCH-04';
    const s1 = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'Multi Rival Item', price: '39.00', compareAtPrice: null }),
    });
    const s2 = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'Multi Rival Item', price: '45.00', compareAtPrice: null }),
    });
    const s3 = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'Multi Rival Item', price: '52.00', compareAtPrice: null }),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T1-F08-04',
        skus: [{ sku: skuCode, title: 'Multi Rival Item', price: 46.0, cogs: 15.0, min_margin_floor: 0.35 }],
        rivals: [
          { name: 'MR1', store_url: s1.baseUrl },
          { name: 'MR2', store_url: s2.baseUrl },
          { name: 'MR3', store_url: s3.baseUrl },
        ],
      });
      await api.syncRivals(ws.workspace.id);
      const refreshed = await api.getWorkspace(ws.workspace.id);
      const prices = getRivalOffers(refreshed.skus[0]).map((o) => o.price).sort((a, b) => a - b);
      expect(prices).toEqual([39, 45, 52]);
    } finally {
      await Promise.all([s1.close(), s2.close(), s3.close()]);
    }
  });

  test('T1-F08-05: UI SKU table displays matched rival context for synced SKU', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'MATCH-UI-05';
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'UI Match Product', price: '36.00', compareAtPrice: '45.00', available: false }),
    });

    const collector = attachRuntimeErrorCollector(page);
    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T1-F08-05',
        skus: [{ sku: skuCode, title: 'UI Match Product', price: 45.0, cogs: 15.0, min_margin_floor: 0.35 }],
        rivals: [{ name: 'UI Match Rival', store_url: server.baseUrl }],
      });
      await api.syncRivals(ws.workspace.id);
      await gotoWarRoom(page);
      await switchWorkspace(page, ws.workspace.slug);
      const row = page.getByTestId(`sku-row-${skuCode}`);
      await expect(row).toBeVisible();
      expect(await page.getByTestId('kpi-stockout-alerts').innerText()).toMatch(/[1-9]/);
      collector.assertZeroCriticalErrors('T1-F08-05');
    } finally {
      await server.close();
    }
  });

  // =========================================================================
  // F09: Catalog & COGS Editing & CSV/JSON Import
  // =========================================================================
  test('T1-F09-01: CSV multipart import persists and simulates new SKUs', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T1-F09-01' });
    const csvData = fs.readFileSync(path.join(FIXTURES_DIR, 'catalog_valid.csv'), 'utf-8');
    const res = await api.importSkusCsvRaw(ws.workspace.id, 'catalog_valid.csv', csvData);
    expect([200, 201]).toContain(res.status());

    const updated = await api.getWorkspace(ws.workspace.id);
    const codes = updated.skus.map((s) => s.sku);
    expect(codes).toContain('EQ-TEST-CRE');
    expect(codes).toContain('EQ-TEST-WHEY');
    expect(getSim(updated.skus.find((s) => s.sku === 'EQ-TEST-CRE')!).recommended_price).toBeGreaterThan(0);
  });

  test('T1-F09-02: JSON catalog import persists SKUs including bundle fields', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T1-F09-02' });
    const items = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, 'catalog_valid.json'), 'utf-8'));
    const body = await api.importSkusJson(ws.workspace.id, items);
    const importedCount = body.imported_count ?? body.imported;
    expect(typeof importedCount).toBe('number');
    expect(importedCount!).toBeGreaterThanOrEqual(2);

    const updated = await api.getWorkspace(ws.workspace.id);
    const importedSku = updated.skus.find((s) => s.sku === 'EQ-JSON-01');
    expect(importedSku).toBeDefined();
    expect(importedSku!.bundle_name).toBe('Insulated Frother + Scoop');
    expect(importedSku!.bundle_perceived_value).toBeCloseTo(14.0, 2);
  });

  test('T1-F09-03: Re-importing an existing SKU upserts without creating duplicate rows', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T1-F09-03',
      skus: [{ sku: 'UPSERT-01', title: 'Upsert Item', price: 40.0, cogs: 14.0, min_margin_floor: 0.35 }],
    });

    await api.importSkusJson(ws.workspace.id, [
      { sku: 'UPSERT-01', title: 'Upsert Item Updated', price: 46.0, cogs: 18.0, min_margin_floor: 0.4 },
    ]);
    const updated = await api.getWorkspace(ws.workspace.id);
    const matches = updated.skus.filter((s) => s.sku === 'UPSERT-01');
    expect(matches.length).toBe(1);
    expect(matches[0].price).toBeCloseTo(46.0, 2);
    expect(matches[0].cogs).toBeCloseTo(18.0, 2);
  });

  test('T1-F09-04: PATCH /api/skus/{id} updates COGS, margin floor, price, and baseline units', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T1-F09-04' });
    const skuId = ws.skus[0].id;
    const patched = await api.patchSku(skuId, {
      cogs: 21.0,
      min_margin_floor: 0.4,
      price: 49.0,
      monthly_baseline_units: 320,
    });
    expect(patched.cogs).toBeCloseTo(21.0, 2);
    expect(patched.price).toBeCloseTo(49.0, 2);
    expect(patched.monthly_baseline_units).toBe(320);
    assertProfitGuardFormula(patched.min_safe_price, 21.0, 0.4);
  });

  test('T1-F09-05: UI import-catalog-btn imports CSV/JSON catalog into isolated workspace', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T1-F09-05' });
    const collector = attachRuntimeErrorCollector(page);

    await gotoWarRoom(page);
    await switchWorkspace(page, ws.workspace.slug);
    await page.getByTestId('import-catalog-btn').click();

    // Scope strictly inside the import modal/dialog/form so we never re-click import-catalog-btn
    const dialogContainer = page
      .locator('[role="dialog"], [data-testid*="import-modal"], [data-testid*="import-dialog"]')
      .first();
    const formScope = page.locator('form:has(input[type="file"], textarea)').first();
    const modalScope =
      (await dialogContainer.count()) > 0
        ? dialogContainer
        : (await formScope.count()) > 0
          ? formScope
          : page
              .locator('div:has(input[type="file"], textarea):has(button:not([data-testid="import-catalog-btn"]))')
              .last();

    const fileInput = modalScope.locator('input[type="file"]').first();
    if ((await fileInput.count()) > 0) {
      const importPromise = page.waitForResponse(
        (res) => res.url().includes('/skus/import') && res.request().method() === 'POST'
      );
      await fileInput.setInputFiles(path.join(FIXTURES_DIR, 'catalog_valid.csv'));
      const submitBtn = modalScope
        .locator('button:not([data-testid="import-catalog-btn"])')
        .filter({ hasText: /upload|import|submit|confirm|apply/i })
        .filter({ hasNotText: /export|cancel|close/i });
      if ((await submitBtn.count()) > 0 && (await submitBtn.first().isVisible())) {
        await submitBtn.first().click();
      }
      const res = await importPromise;
      expect([200, 201]).toContain(res.status());
    } else {
      const textarea = modalScope.locator('textarea').first();
      await expect(textarea).toBeVisible();
      const csvText = fs.readFileSync(path.join(FIXTURES_DIR, 'catalog_valid.csv'), 'utf-8');
      await textarea.fill(csvText);
      const importPromise = page.waitForResponse(
        (res) => res.url().includes('/skus/import') && res.request().method() === 'POST'
      );
      const submitBtn = modalScope
        .locator('button:not([data-testid="import-catalog-btn"])')
        .filter({ hasText: /import|submit|upload|confirm|apply/i })
        .filter({ hasNotText: /export|cancel|close/i })
        .first();
      await expect(submitBtn).toBeVisible();
      await submitBtn.click();
      const res = await importPromise;
      expect([200, 201]).toContain(res.status());
    }

    await expect(page.getByTestId('sku-row-EQ-TEST-CRE')).toBeVisible({ timeout: 15_000 });
    collector.assertZeroCriticalErrors('T1-F09-05');
  });

  // =========================================================================
  // F10: Executive KPI Bar
  // =========================================================================
  test('T1-F10-01: API returns all 6 finite KPI fields for apex-vitality-supplements', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('apex-vitality-supplements');
    const k = ws.kpis;
    expect(Number.isFinite(k.projected_30d_margin_upside)).toBe(true);
    expect(Number.isFinite(k.underpriced_skus_count)).toBe(true);
    expect(Number.isFinite(k.active_stockout_alerts_count)).toBe(true);
    expect(Number.isFinite(k.price_war_risk_score)).toBe(true);
    expect(Number.isFinite(k.approved_skus_count)).toBe(true);
    expect(Number.isFinite(k.total_skus_count)).toBe(true);
    expect(k.total_skus_count).toBe(5);
  });

  test('T1-F10-02: UI renders kpi-bar and all 4 Executive KPI cards cleanly', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    await expect(page.getByTestId('kpi-bar')).toBeVisible();
    for (const tid of [
      'kpi-margin-upside',
      'kpi-underpriced-skus',
      'kpi-stockout-alerts',
      'kpi-price-war-risk',
    ]) {
      const card = page.getByTestId(tid);
      await expect(card).toBeVisible();
      expect((await card.innerText()).trim().length).toBeGreaterThan(0);
    }
    collector.assertZeroCriticalErrors('T1-F10-02');
  });

  test('T1-F10-03: UI KPI values match backend GET /api/workspaces/{slug} KPIs', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('apex-vitality-supplements');
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);

    const stockoutText = await page.getByTestId('kpi-stockout-alerts').innerText();
    const underpricedText = await page.getByTestId('kpi-underpriced-skus').innerText();
    expect(stockoutText).toContain(String(ws.kpis.active_stockout_alerts_count));
    expect(underpricedText).toContain(String(ws.kpis.underpriced_skus_count));
    collector.assertZeroCriticalErrors('T1-F10-03');
  });

  test('T1-F10-04: Calibrating SKU COGS in UI dynamically updates KPI margin upside', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'KPI-CAL-04';
    const rivalServer = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({
        sku: skuCode,
        title: 'KPI Calibration SKU',
        price: '40.00',
        compareAtPrice: '48.00',
      }),
    });
    const collector = attachRuntimeErrorCollector(page);

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T1-F10-04',
        skus: [
          {
            sku: skuCode,
            title: 'KPI Calibration SKU',
            price: 48.0,
            cogs: 12.0,
            min_margin_floor: 0.4,
            monthly_baseline_units: 200,
          },
        ],
        rivals: [
          {
            name: 'KPI Cal Rival',
            store_url: rivalServer.baseUrl,
            profile_type: 'aggressive_undercutter',
          },
        ],
      });

      await gotoWarRoom(page);
      await switchWorkspace(page, ws.workspace.slug);
      await expect(page.getByTestId(`sku-row-${skuCode}`)).toBeVisible();

      const beforeText = await page.getByTestId('kpi-margin-upside').innerText();
      // Calibrate COGS to 36.0 at floor 0.40 => min_safe_price = 60.00 (> current price 48.00)
      await calibrateSkuCogsInUi(page, skuCode, 36.0);
      await expect(page.getByTestId('kpi-margin-upside')).not.toHaveText(beforeText);
      collector.assertZeroCriticalErrors('T1-F10-04');
    } finally {
      await rivalServer.close();
    }
  });

  test('T1-F10-05: Switching workspace via workspace-switcher updates KPI bar', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const roast = await api.getWorkspace('roastcraft-coffee-co');
    const collector = attachRuntimeErrorCollector(page);

    await gotoWarRoom(page);
    await switchWorkspace(page, 'roastcraft-coffee-co');
    await expect(page.getByTestId(`sku-row-${roast.skus[0].sku}`)).toBeVisible();
    const stockoutText = await page.getByTestId('kpi-stockout-alerts').innerText();
    expect(stockoutText).toContain(String(roast.kpis.active_stockout_alerts_count));
    collector.assertZeroCriticalErrors('T1-F10-05');
  });

  // =========================================================================
  // F11: 50-Round Convergence Chart
  // =========================================================================
  test('T1-F11-01: Convergence chart renders visible SVG/Canvas with non-zero dimensions', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    const chart = page.getByTestId('convergence-chart');
    await expect(chart).toBeVisible();
    const box = await chart.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(200);
    expect(box!.height).toBeGreaterThan(150);
    const visualCount = await chart.locator('svg, canvas').count();
    expect(visualCount).toBeGreaterThanOrEqual(1);
    collector.assertZeroCriticalErrors('T1-F11-01');
  });

  test('T1-F11-02: Convergence chart renders multiple strategy series and 50-round axis context', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    const chart = page.getByTestId('convergence-chart');
    const pathCount = await chart.locator('svg path').count();
    expect(pathCount).toBeGreaterThanOrEqual(2);
    const text = await chart.innerText();
    expect(text).toMatch(/50|round/i);
    collector.assertZeroCriticalErrors('T1-F11-02');
  });

  test('T1-F11-03: Selecting a second SKU updates convergence chart cleanly', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('apex-vitality-supplements');
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);

    const chart = page.getByTestId('convergence-chart');
    await page.getByTestId(`sku-row-${ws.skus[0].sku}`).click();
    const sig1 = await getSvgPathSignature(chart);

    await page.getByTestId(`sku-row-${ws.skus[1].sku}`).click();
    await expect.poll(async () => (await getSvgPathSignature(chart)).join('|')).not.toBe(sig1.join('|'));
    collector.assertZeroCriticalErrors('T1-F11-03');
  });

  test('T1-F11-04: Adjusting What-If slider updates convergence chart SVG paths', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    const chart = page.getByTestId('convergence-chart');
    const before = await getSvgPathSignature(chart);

    const whatIfPromise = page.waitForResponse(
      (res) => res.url().includes('/what-if') && res.request().method() === 'POST'
    );
    await setWhatIfSliderPercent(page, 20);
    await whatIfPromise;

    await expect.poll(async () => (await getSvgPathSignature(chart)).join('|')).not.toBe(before.join('|'));
    collector.assertZeroCriticalErrors('T1-F11-04');
  });

  test('T1-F11-05: Convergence chart renders cleanly on /preview/[slug]', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoClientPreview(page, 'apex-vitality-supplements');
    const chart = page.getByTestId('convergence-chart');
    await expect(chart).toBeVisible();
    expect(await chart.locator('svg, canvas').count()).toBeGreaterThanOrEqual(1);
    collector.assertZeroCriticalErrors('T1-F11-05');
  });

  // =========================================================================
  // F12: Interactive What-If Discount Slider
  // =========================================================================
  test('T1-F12-01: API POST /api/skus/{id}/what-if computes -15% shock with 50+ rounds', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T1-F12-01' });
    const res = await api.whatIfSku(ws.skus[0].id, { what_if_discount_pct: -15.0 });
    expect(res.what_if_discount_pct).toBeCloseTo(-15.0, 2);
    expect(getTrajectoryArray(res).length).toBeGreaterThanOrEqual(50);
    expect(Number.isFinite(res.price_war_risk_score)).toBe(true);
  });

  test('T1-F12-02: API What-If -20% vs -5% yields distinct Blind Match payoff and risk score', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T1-F12-02' });
    const skuId = ws.skus[0].id;
    const mild = await api.whatIfSku(skuId, { what_if_discount_pct: -5.0 });
    const severe = await api.whatIfSku(skuId, { what_if_discount_pct: -20.0 });
    const mildMatch = extractColumnProfit(getPayoffColumn(mild.payoff_matrix, 'match_discount'));
    const severeMatch = extractColumnProfit(getPayoffColumn(severe.payoff_matrix, 'match_discount'));
    expect(severeMatch).not.toBeCloseTo(mildMatch, 1);
  });

  test('T1-F12-03: UI displays enabled what-if-slider and numeric what-if-value readout', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    await expect(page.getByTestId('what-if-slider')).toBeVisible();
    await expect(page.getByTestId('what-if-slider')).toBeEnabled();
    await expect(page.getByTestId('what-if-value')).toBeVisible();
    expect(await page.getByTestId('what-if-value').innerText()).toMatch(/\d+%/);
    collector.assertZeroCriticalErrors('T1-F12-03');
  });

  test('T1-F12-04: Setting UI what-if-slider to -15% triggers /what-if and updates readout & Payoff Matrix', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    const matrix = page.getByTestId('payoff-matrix');
    await expect(matrix).toBeVisible();
    const matrixBefore = await matrix.innerText();

    const whatIfPromise = page.waitForResponse(
      (res) => res.url().includes('/what-if') && res.request().method() === 'POST'
    );
    await setWhatIfSliderPercent(page, 15);
    const res = await whatIfPromise;
    expect(res.status()).toBe(200);
    const sim = (await res.json()) as SimulationOut;
    expect(Math.abs(sim.what_if_discount_pct)).toBeCloseTo(15, 1);
    expect(Number.isFinite(sim.projected_30d_profit)).toBe(true);

    await expect(page.getByTestId('what-if-value')).toContainText('15%');
    await expect(matrix).not.toHaveText(matrixBefore);
    await expect(page.getByTestId('payoff-match-discount')).toContainText(/\$\d+/);
    await expect(page.getByTestId('payoff-equilibrium')).toContainText(/\$\d+/);
    collector.assertZeroCriticalErrors('T1-F12-04');
  });

  test('T1-F12-05: Sequential slider changes (-20% then -10%) update readout and Payoff Matrix each step', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);

    const p1 = page.waitForResponse((res) => res.url().includes('/what-if') && res.request().method() === 'POST');
    await setWhatIfSliderPercent(page, 20);
    await p1;
    await expect(page.getByTestId('what-if-value')).toContainText('20%');
    const matrixAt20 = await page.getByTestId('payoff-matrix').innerText();

    const p2 = page.waitForResponse((res) => res.url().includes('/what-if') && res.request().method() === 'POST');
    await setWhatIfSliderPercent(page, 10);
    await p2;
    await expect(page.getByTestId('what-if-value')).toContainText('10%');
    await expect(page.getByTestId('payoff-matrix')).not.toHaveText(matrixAt20);
    collector.assertZeroCriticalErrors('T1-F12-05');
  });

  // =========================================================================
  // F13: SKU Equilibrium Action Table & Calibration
  // =========================================================================
  test('T1-F13-01: UI sku-table renders all workspace SKUs with COGS inputs, approve buttons, and status badges', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('apex-vitality-supplements');
    const collector = attachRuntimeErrorCollector(page);

    await gotoWarRoom(page);
    await expect(page.getByTestId('sku-table')).toBeVisible();
    for (const sku of ws.skus) {
      await expect(page.getByTestId(`sku-row-${sku.sku}`)).toBeVisible();
      await expect(page.getByTestId(`cogs-input-${sku.sku}`)).toBeVisible();
      await expect(page.getByTestId(`approve-sku-${sku.sku}`)).toBeVisible();
      await expect(page.getByTestId(`sku-status-${sku.sku}`)).toBeVisible();
    }
    collector.assertZeroCriticalErrors('T1-F13-01');
  });

  test('T1-F13-02: Inline COGS calibration in UI persists across browser reload', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T1-F13-02',
      skus: [{ sku: 'UI-CAL-02', title: 'UI Calibrate Item', price: 52.0, cogs: 14.0, min_margin_floor: 0.35 }],
    });
    const collector = attachRuntimeErrorCollector(page);

    await gotoWarRoom(page);
    await switchWorkspace(page, ws.workspace.slug);
    await calibrateSkuCogsInUi(page, 'UI-CAL-02', 23.5);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await switchWorkspace(page, ws.workspace.slug);
    const cogsVal = await page.getByTestId('cogs-input-UI-CAL-02').inputValue();
    expect(Number(cogsVal)).toBeCloseTo(23.5, 1);
    collector.assertZeroCriticalErrors('T1-F13-02');
  });

  test('T1-F13-03: 1-click Approve button transitions sku-status to approved', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T1-F13-03',
      skus: [{ sku: 'UI-APP-03', title: 'UI Approve Item', price: 50.0, cogs: 15.0, min_margin_floor: 0.35 }],
    });
    const collector = attachRuntimeErrorCollector(page);

    await gotoWarRoom(page);
    await switchWorkspace(page, ws.workspace.slug);
    await approveSkuInUi(page, 'UI-APP-03');
    await expect(page.getByTestId('sku-status-UI-APP-03')).toContainText(/approved/i);
    collector.assertZeroCriticalErrors('T1-F13-03');
  });

  test('T1-F13-04: API approval status transitions cleanly between approved, dismissed, and pending', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T1-F13-04' });
    const sku = ws.skus[0];
    const sim = getSim(sku);

    const r1 = await api.approveSku(sku.id, {
      status: 'approved',
      approved_price: sim.recommended_price,
      approved_strategy: sim.equilibrium_strategy,
    });
    expect(r1.approval_status).toBe('approved');

    const r2 = await api.approveSku(sku.id, { status: 'dismissed' });
    expect(r2.approval_status).toBe('dismissed');

    const r3 = await api.approveSku(sku.id, { status: 'pending' });
    expect(r3.approval_status).toBe('pending');
  });

  test('T1-F13-05: UI approved status persists across hard page.reload()', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T1-F13-05',
      skus: [{ sku: 'UI-RELOAD-05', title: 'UI Reload Approve', price: 54.0, cogs: 16.0, min_margin_floor: 0.35 }],
    });
    const collector = attachRuntimeErrorCollector(page);

    await gotoWarRoom(page);
    await switchWorkspace(page, ws.workspace.slug);
    await approveSkuInUi(page, 'UI-RELOAD-05');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await switchWorkspace(page, ws.workspace.slug);
    await expect(page.getByTestId('sku-status-UI-RELOAD-05')).toContainText(/approved/i);
    collector.assertZeroCriticalErrors('T1-F13-05');
  });

  // =========================================================================
  // F14: Exportable Pricing Playbook (CSV/JSON)
  // =========================================================================
  test('T1-F14-01: API Playbook CSV export returns attachment with required pricing math columns', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('apex-vitality-supplements');
    const { text, contentDisposition } = await api.exportPlaybookCsv(ws.workspace.id, 'all');
    expect(contentDisposition.toLowerCase()).toContain('attachment');

    const parsed = parseCsv(text);
    expect(parsed.records.length).toBeGreaterThanOrEqual(ws.skus.length);
    const first = parsed.records[0];
    expect(findColumnValue(first, ['sku'])).toBeDefined();
    expect(findColumnValue(first, ['cogs'])).toBeDefined();
    expect(findColumnValue(first, ['recommended_price', 'recommendedprice'])).toBeDefined();
    expect(findColumnValue(first, ['strategy', 'equilibrium_strategy'])).toBeDefined();
  });

  test('T1-F14-02: API Playbook JSON export returns workspace metadata, timestamp, and SKU items', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('apex-vitality-supplements');
    const json = await api.exportPlaybookJson(ws.workspace.id, 'all');
    const rows = json.skus ?? json.items ?? json.rows ?? [];
    expect(rows.length).toBeGreaterThanOrEqual(ws.skus.length);
    expect(json.exported_at ?? json.generated_at ?? json.timestamp).toBeTruthy();
  });

  test('T1-F14-03: API Playbook scope=approved filters strictly to approved SKUs', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T1-F14-03',
      skus: [
        { sku: 'PB-APP-1', title: 'Approved SKU', price: 50.0, cogs: 15.0, min_margin_floor: 0.35 },
        { sku: 'PB-PEND-2', title: 'Pending SKU', price: 50.0, cogs: 15.0, min_margin_floor: 0.35 },
      ],
    });
    const sku1 = ws.skus.find((s) => s.sku === 'PB-APP-1')!;
    await api.approveSku(sku1.id, {
      status: 'approved',
      approved_price: getSim(sku1).recommended_price,
      approved_strategy: getSim(sku1).equilibrium_strategy,
    });

    const { text } = await api.exportPlaybookCsv(ws.workspace.id, 'approved');
    const parsed = parseCsv(text);
    expect(parsed.records.length).toBe(1);
    expect(findColumnValue(parsed.records[0], ['sku'])).toBe('PB-APP-1');
  });

  test('T1-F14-04: UI export-csv-btn triggers valid non-empty CSV file download', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);

    const downloadPromise = page.waitForEvent('download');
    await page.getByTestId('export-csv-btn').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename().toLowerCase()).toContain('.csv');

    const dlPath = await download.path();
    expect(dlPath).toBeTruthy();
    const content = fs.readFileSync(dlPath!, 'utf-8');
    const parsed = parseCsv(content);
    expect(parsed.records.length).toBeGreaterThanOrEqual(1);
    collector.assertZeroCriticalErrors('T1-F14-04');
  });

  test('T1-F14-05: UI export-json-btn triggers valid parseable JSON file download', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);

    const downloadPromise = page.waitForEvent('download');
    await page.getByTestId('export-json-btn').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename().toLowerCase()).toContain('.json');

    const dlPath = await download.path();
    expect(dlPath).toBeTruthy();
    const parsed = JSON.parse(fs.readFileSync(dlPath!, 'utf-8'));
    const rows = parsed.skus ?? parsed.items ?? parsed.rows ?? [];
    expect(rows.length).toBeGreaterThanOrEqual(1);
    collector.assertZeroCriticalErrors('T1-F14-05');
  });

  // =========================================================================
  // F15: Pre-Loaded D2C Workspaces & Switcher
  // =========================================================================
  test('T1-F15-01: GET /api/workspaces returns all 4 pre-loaded seeded slugs', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const list = await api.listWorkspaces();
    const slugs = list.map((w) => w.slug);
    for (const expectedSlug of SEEDED_SLUGS) {
      expect(slugs).toContain(expectedSlug);
    }
  });

  test('T1-F15-02: All 4 seeded workspaces contain expected SKU and rival counts', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const expectedCounts: Record<string, { skus: number; rivals: number }> = {
      'apex-vitality-supplements': { skus: 5, rivals: 4 },
      'roastcraft-coffee-co': { skus: 4, rivals: 3 },
      'luma-botanicals-skincare': { skus: 4, rivals: 4 },
      'pawpure-pet-nutrition': { skus: 4, rivals: 3 },
    };

    for (const [slug, counts] of Object.entries(expectedCounts)) {
      const ws = await api.getWorkspace(slug);
      expect(ws.skus.length).toBe(counts.skus);
      expect(ws.rivals.length).toBe(counts.rivals);
    }
  });

  test('T1-F15-03: UI workspace-switcher loads immediately on / without login gate', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    const switcher = page.getByTestId('workspace-switcher');
    await expect(switcher).toBeVisible();
    await expect(page.locator('input[type="password"]')).toHaveCount(0);
    collector.assertZeroCriticalErrors('T1-F15-03');
  });

  test('T1-F15-04: Switching to luma-botanicals-skincare updates SKU table and KPIs', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const luma = await api.getWorkspace('luma-botanicals-skincare');
    const collector = attachRuntimeErrorCollector(page);

    await gotoWarRoom(page);
    await switchWorkspace(page, 'luma-botanicals-skincare');
    await expect(page.getByTestId(`sku-row-${luma.skus[0].sku}`)).toBeVisible();
    collector.assertZeroCriticalErrors('T1-F15-04');
  });

  test('T1-F15-05: Sequential switching across all 4 seeded workspaces loads each cleanly', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);

    for (const slug of SEEDED_SLUGS) {
      const ws = await api.getWorkspace(slug);
      await switchWorkspace(page, slug);
      await expect(page.getByTestId(`sku-row-${ws.skus[0].sku}`)).toBeVisible();
    }
    collector.assertZeroCriticalErrors('T1-F15-05');
  });

  // =========================================================================
  // F16: 60-Second New Workspace Onboarding
  // =========================================================================
  test('T1-F16-01: POST /api/workspaces creates workspace with 2 SKUs and 3 rivals and runs simulations', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const s1 = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: 'ONB-1', title: 'Onboard Item 1', price: '38.00', compareAtPrice: '45.00' }),
    });
    const s2 = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: 'ONB-2', title: 'Onboard Item 2', price: '54.00', compareAtPrice: null }),
    });
    const s3 = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: 'ONB-2', title: 'Onboard Item 2', price: '56.00', compareAtPrice: null, available: false }),
    });

    try {
      const res = await api.createWorkspaceRaw({
        name: `Onboard API ${Date.now()}`,
        vertical: 'Accessories',
        skus: [
          { sku: 'ONB-1', title: 'Onboard Item 1', price: 45.0, cogs: 15.0, min_margin_floor: 0.35 },
          { sku: 'ONB-2', title: 'Onboard Item 2', price: 55.0, cogs: 18.0, min_margin_floor: 0.4 },
        ],
        rivals: [
          { name: 'R1', store_url: s1.baseUrl, profile_type: 'aggressive_undercutter' },
          { name: 'R2', store_url: s2.baseUrl, profile_type: 'tit_for_tat' },
          { name: 'R3', store_url: s3.baseUrl, profile_type: 'steady_premium' },
        ],
      });
      expect(res.status()).toBe(201);
      const detail = await res.json();
      expect(detail.workspace.slug).toBeTruthy();
      expect(detail.skus.length).toBe(2);
      expect(detail.rivals.length).toBe(3);
      expect(getSim(detail.skus[0]).recommended_price).toBeGreaterThanOrEqual(detail.skus[0].min_safe_price);
    } finally {
      await Promise.all([s1.close(), s2.close(), s3.close()]);
    }
  });

  test('T1-F16-02: Newly created workspace appears in GET /api/workspaces summary list', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const created = await createIsolatedWorkspace(api, { tag: 'T1-F16-02' });
    const list = await api.listWorkspaces();
    const found = list.find((w) => w.slug === created.workspace.slug);
    expect(found).toBeDefined();
    expect(found!.sku_count).toBe(1);
  });

  test('T1-F16-03: UI new-workspace-btn opens onboarding-modal with setup inputs', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    await page.getByTestId('new-workspace-btn').click();
    const modal = page.getByTestId('onboarding-modal');
    await expect(modal).toBeVisible();
    expect(await modal.locator('input, select, textarea').count()).toBeGreaterThanOrEqual(2);
    collector.assertZeroCriticalErrors('T1-F16-03');
  });

  test('T1-F16-04: Completing UI 60-second onboarding creates workspace and auto-selects it in War-Room', async ({ page }) => {
    const skuCode = `ONB-UI-${Date.now().toString().slice(-4)}`;
    const brandName = `Veloce Test ${Date.now().toString().slice(-5)}`;
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'Onboard Wallet', price: '58.00', compareAtPrice: '68.00' }),
    });
    const collector = attachRuntimeErrorCollector(page);

    try {
      await gotoWarRoom(page);
      await page.getByTestId('new-workspace-btn').click();
      const createPromise = page.waitForResponse(
        (res) => res.url().includes('/api/workspaces') && res.request().method() === 'POST'
      );
      await fillOnboardingModalAndSubmit(page, {
        brandName,
        vertical: 'Accessories',
        skuCode,
        skuTitle: 'Onboard Wallet',
        price: 65,
        cogs: 20,
        floor: 0.4,
        rivalName: 'Mock Rival',
        rivalUrl: server.baseUrl,
      });
      const createRes = await createPromise;
      expect([200, 201]).toContain(createRes.status());

      await expect(page.getByTestId('onboarding-modal')).toBeHidden({ timeout: 15_000 });
      await expect(page.getByTestId(`sku-row-${skuCode}`)).toBeVisible({ timeout: 15_000 });
      collector.assertZeroCriticalErrors('T1-F16-04');
    } finally {
      await server.close();
    }
  });

  test('T1-F16-05: Newly onboarded workspace remains selectable after browser reload', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const created = await createIsolatedWorkspace(api, { tag: 'T1-F16-05' });
    const collector = attachRuntimeErrorCollector(page);

    await gotoWarRoom(page);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await switchWorkspace(page, created.workspace.slug);
    await expect(page.getByTestId(`sku-row-${created.skus[0].sku}`)).toBeVisible();
    collector.assertZeroCriticalErrors('T1-F16-05');
  });

  // =========================================================================
  // F17: Shareable Client-Preview URL Route
  // =========================================================================
  test('T1-F17-01: GET /api/preview/{slug} returns clean client-preview payload', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const preview = await api.getPreview('apex-vitality-supplements');
    expect(preview.workspace.slug).toBe('apex-vitality-supplements');
    expect(preview.skus.length).toBe(5);
    expect(Number.isFinite(preview.kpis.projected_30d_margin_upside)).toBe(true);
  });

  test('T1-F17-02: Clicking client-preview-link navigates to /preview/[slug]', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    const link = page.getByTestId('client-preview-link');
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(/\/preview\/[a-z0-9-]+/i);
    await expect(page.getByTestId('kpi-bar')).toBeVisible();
    collector.assertZeroCriticalErrors('T1-F17-02');
  });

  test('T1-F17-03: Direct load of /preview/roastcraft-coffee-co at 1440x900 renders KPIs, chart, and Payoff Matrix', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoClientPreview(page, 'roastcraft-coffee-co');
    await expect(page.getByTestId('kpi-bar')).toBeVisible();
    await expect(page.getByTestId('convergence-chart')).toBeVisible();
    await expect(page.getByTestId('payoff-matrix')).toBeVisible();
    await assertNoHorizontalOverflow(page, 'T1-F17-03');
    collector.assertZeroCriticalErrors('T1-F17-03');
  });

  test.describe('T1-F17-04 Mobile Preview', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test('T1-F17-04: Direct load of /preview/luma-botanicals-skincare at 390x844 has zero overflow', async ({ page }) => {
      const collector = attachRuntimeErrorCollector(page);
      await gotoClientPreview(page, 'luma-botanicals-skincare');
      await expect(page.getByTestId('kpi-bar')).toBeVisible();
      await assertNoHorizontalOverflow(page, 'T1-F17-04');
      collector.assertZeroCriticalErrors('T1-F17-04');
    });
  });

  test('T1-F17-05: Client preview route omits onboarding/setup clutter', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoClientPreview(page, 'apex-vitality-supplements');
    await expect(page.getByTestId('new-workspace-btn')).toHaveCount(0);
    await expect(page.getByTestId('onboarding-modal')).toHaveCount(0);
    await expect(page.getByTestId('import-catalog-btn')).toHaveCount(0);
    collector.assertZeroCriticalErrors('T1-F17-05');
  });

  // =========================================================================
  // F18: E2E Persistence & Local Runnability
  // =========================================================================
  test('T1-F18-01: GET /api/health confirms backend and SQLite database OK', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const health = await api.health();
    expect(health.status).toBe('ok');
    expect(health.database).toBe('ok');
  });

  test('T1-F18-02: Workspace creation + calibration + approval persists identically in fresh GET', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const created = await createIsolatedWorkspace(api, { tag: 'T1-F18-02' });
    const sku = created.skus[0];
    const patched = await api.patchSku(sku.id, { cogs: 19.5, min_margin_floor: 0.42 });
    const sim = getSim(patched);
    await api.approveSku(sku.id, {
      status: 'approved',
      approved_price: sim.recommended_price,
      approved_strategy: sim.equilibrium_strategy,
    });

    const fetched = await api.getWorkspace(created.workspace.id);
    expect(fetched.skus[0].cogs).toBeCloseTo(19.5, 2);
    expect(fetched.skus[0].approval_status).toBe('approved');
    expect(fetched.skus[0].approved_price).toBeCloseTo(sim.recommended_price, 2);
  });

  test('T1-F18-03: Desktop 1440x900 War-Room layout renders without horizontal overflow', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    await assertNoHorizontalOverflow(page, 'T1-F18-03');
    collector.assertZeroCriticalErrors('T1-F18-03');
  });

  test.describe('T1-F18-04 Mobile War-Room Layout', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test('T1-F18-04: Mobile 390x844 War-Room renders core panels without horizontal page overflow', async ({ page }) => {
      const collector = attachRuntimeErrorCollector(page);
      await gotoWarRoom(page);
      await expect(page.getByTestId('kpi-bar')).toBeVisible();
      await expect(page.getByTestId('what-if-slider')).toBeVisible();
      await expect(page.getByTestId('payoff-matrix')).toBeVisible();
      await assertNoHorizontalOverflow(page, 'T1-F18-04');
      collector.assertZeroCriticalErrors('T1-F18-04');
    });
  });

  test('T1-F18-05: Next.js /api/health rewrite proxy on :3000 returns backend health JSON', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    const proxyRes = await page.evaluate(async () => {
      const r = await fetch('/api/health');
      return { status: r.status, body: await r.json() };
    });
    expect(proxyRes.status).toBe(200);
    expect(proxyRes.body).toEqual({ status: 'ok', database: 'ok' });
    collector.assertZeroCriticalErrors('T1-F18-05');
  });

  // =========================================================================
  // F19: Explicit MVP Exclusions & Zero Dead UI
  // =========================================================================
  test('T1-F19-01: War-Room has zero fake login/auth screens or password gates', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    await expect(page.locator('input[type="password"]')).toHaveCount(0);
    const authButtons = page.getByRole('button', { name: /^(sign in|log in|login|forgot password|sign up)$/i });
    await expect(authButtons).toHaveCount(0);
    collector.assertZeroCriticalErrors('T1-F19-01');
  });

  test('T1-F19-02: War-Room and Preview have zero Stripe billing scripts or checkout paywalls', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    for (const url of ['/', '/preview/apex-vitality-supplements']) {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      const stripeScripts = await page.locator('script[src*="stripe.com"]').count();
      expect(stripeScripts).toBe(0);
      const billingBtns = page.getByRole('button', { name: /subscribe|upgrade plan|checkout|add credit card/i });
      await expect(billingBtns).toHaveCount(0);
    }
    collector.assertZeroCriticalErrors('T1-F19-02');
  });

  test('T1-F19-03: War-Room and Preview have zero Shopify Admin write-back or OAuth controls', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    for (const url of ['/', '/preview/apex-vitality-supplements']) {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      const writeBackControls = page.getByRole('button', {
        name: /push to shopify|publish to shopify|shopify admin|connect shopify oauth/i,
      });
      await expect(writeBackControls).toHaveCount(0);
    }
    collector.assertZeroCriticalErrors('T1-F19-03');
  });

  test('T1-F19-04: All anchor links across / and /preview/[slug] are valid non-dead hrefs', async ({ page, request }) => {
    const collector = attachRuntimeErrorCollector(page);
    for (const url of ['/', '/preview/apex-vitality-supplements']) {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      const hrefs = await page.locator('a[href]').evaluateAll((els) =>
        els.map((el) => el.getAttribute('href') || '')
      );
      for (const href of hrefs) {
        expect(href.trim()).not.toBe('');
        expect(href.trim()).not.toBe('#');
        expect(href.toLowerCase()).not.toContain('javascript:void');
        if (href.startsWith('/')) {
          const r = await request.get(`${UI_BASE_URL}${href}`);
          expect(r.status()).toBeLessThan(400);
        }
      }
    }
    collector.assertZeroCriticalErrors('T1-F19-04');
  });

  test('T1-F19-05: Visible interactive controls on / trigger real state/DOM/network actions (no dead buttons)', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('apex-vitality-supplements');
    const snap = snapshotSku(ws.skus[0]);
    const collector = attachRuntimeErrorCollector(page);

    try {
      await gotoWarRoom(page);
      // Verify core toolbar buttons actually open modals, trigger downloads, or call API
      await page.getByTestId('new-workspace-btn').click();
      await expect(page.getByTestId('onboarding-modal')).toBeVisible();
      await page.keyboard.press('Escape');
      const closeBtn = page.getByTestId('onboarding-modal').getByRole('button', { name: /close|cancel|×/i }).first();
      if (await page.getByTestId('onboarding-modal').isVisible() && (await closeBtn.count()) > 0) {
        await closeBtn.click();
      }
      await expect(page.getByTestId('onboarding-modal')).toBeHidden();

      const dlPromise = page.waitForEvent('download');
      await page.getByTestId('export-csv-btn').click();
      await dlPromise;

      collector.assertZeroCriticalErrors('T1-F19-05');
    } finally {
      await restoreSku(api, ws.workspace.id, snap);
    }
  });
});
