import * as fs from 'fs';
import * as path from 'path';
import { expect, Response, test } from '@playwright/test';
import {
  buildPromoFeed,
  buildShopifyProduct,
} from '../fixtures/shopify_feeds';
import {
  createIsolatedWorkspace,
  EquilibraApiClient,
  extractColumnProfit,
  getBeliefWeights,
  getPayoffColumn,
  getRivalOffers,
  getSim,
  getStrategyColumn,
  getTrajectoryArray,
} from '../helpers/api_client';
import { SimulationOut } from '../helpers/types';
import {
  assertNoHorizontalOverflow,
  assertSimplexBeliefWeights,
  attachRuntimeErrorCollector,
} from '../helpers/assertions';
import { parseCsv } from '../helpers/csv_parser';
import { startMockShopifyServer } from '../helpers/mock_shopify_server';
import {
  gotoClientPreview,
  gotoWarRoom,
  setWhatIfSliderPercent,
  switchWorkspace,
} from '../helpers/ui_helpers';

const FIXTURES_DIR = path.resolve(__dirname, '..', 'fixtures');

test.describe('Tier 2 — Boundary, Negative & Corner Cases (F01–F19 x 5 = 95 Tests)', () => {
  // =========================================================================
  // F01 Boundaries: Market Watcher
  // =========================================================================
  test('T2-F01-01: Unreachable rival domain (.invalid) returns 200 with error/fallback diagnostic', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T2-F01-01',
      rivals: [{ name: 'Dead Domain', store_url: 'https://nonexistent-rival-test.invalid', profile_type: 'tit_for_tat' }],
    });
    const res = await api.syncRivalsRaw(ws.workspace.id);
    expect(res.status()).toBe(200);
    const refreshed = await api.getWorkspace(ws.workspace.id);
    expect(['error', 'fallback']).toContain(refreshed.rivals[0].last_sync_status);
    expect(refreshed.rivals[0].last_sync_error).toBeTruthy();
  });

  test('T2-F01-02: Mock rival returning HTTP 429 twice then 200 recovers via retry or logs rate_limited cleanly', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'T2-429-REC';
    const server = await startMockShopifyServer({
      type: 'sequence',
      steps: [
        { type: 'raw', status: 429, contentType: 'text/plain', body: 'Rate limited', headers: { 'Retry-After': '0' } },
        { type: 'raw', status: 429, contentType: 'text/plain', body: 'Rate limited', headers: { 'Retry-After': '0' } },
        { type: 'json', body: buildPromoFeed({ sku: skuCode, title: '429 Recover Item', price: '44.00', compareAtPrice: null }) },
      ],
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T2-F01-02',
        skus: [{ sku: skuCode, title: '429 Recover Item', price: 48.0, cogs: 15.0, min_margin_floor: 0.35 }],
        rivals: [{ name: 'Retry Rival', store_url: server.baseUrl }],
      });
      const res = await api.syncRivalsRaw(ws.workspace.id);
      expect(res.status()).toBe(200);
      const refreshed = await api.getWorkspace(ws.workspace.id);
      expect(['ok', 'rate_limited', 'fallback']).toContain(refreshed.rivals[0].last_sync_status);
    } finally {
      await server.close();
    }
  });

  test('T2-F01-03: Mock rival returning HTTP 403 Cloudflare HTML WAF page does not crash sync', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const server = await startMockShopifyServer({
      type: 'raw',
      status: 403,
      contentType: 'text/html',
      body: '<html><head><title>Just a moment...</title></head><body>Cloudflare WAF Challenge</body></html>',
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T2-F01-03',
        rivals: [{ name: 'WAF Rival', store_url: server.baseUrl }],
      });
      const res = await api.syncRivalsRaw(ws.workspace.id);
      expect(res.status()).toBe(200);
      const refreshed = await api.getWorkspace(ws.workspace.id);
      expect(['error', 'fallback']).toContain(refreshed.rivals[0].last_sync_status);
      expect(refreshed.rivals[0].last_sync_error).toBeTruthy();
    } finally {
      await server.close();
    }
  });

  test('T2-F01-04: HTTP 404 rival fails gracefully while healthy sibling rival still syncs', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'T2-404-SIB';
    const badServer = await startMockShopifyServer({
      type: 'raw',
      status: 404,
      contentType: 'text/plain',
      body: 'Not Found',
    });
    const goodServer = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'Sibling Good', price: '43.00', compareAtPrice: '50.00' }),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T2-F01-04',
        skus: [{ sku: skuCode, title: 'Sibling Good', price: 50.0, cogs: 16.0, min_margin_floor: 0.35 }],
        rivals: [
          { name: '404 Rival', store_url: badServer.baseUrl },
          { name: 'Healthy Rival', store_url: goodServer.baseUrl },
        ],
      });
      const sync = await api.syncRivals(ws.workspace.id);
      expect(sync.sync_diagnostics.length).toBe(2);
      const refreshed = await api.getWorkspace(ws.workspace.id);
      const healthy = refreshed.rivals.find((r) => r.name === 'Healthy Rival')!;
      const broken = refreshed.rivals.find((r) => r.name === '404 Rival')!;
      expect(healthy.last_sync_status).toBe('ok');
      expect(['error', 'fallback']).toContain(broken.last_sync_status);
    } finally {
      await Promise.all([badServer.close(), goodServer.close()]);
    }
  });

  test('T2-F01-05: Stalled mock rival past timeout surfaces diagnostic in UI without hanging', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const slowServer = await startMockShopifyServer({
      type: 'json',
      delayMs: 13_000,
      body: { products: [] },
    });
    const collector = attachRuntimeErrorCollector(page);

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T2-F01-05',
        rivals: [{ name: 'Slow Timeout Rival', store_url: slowServer.baseUrl }],
      });
      await gotoWarRoom(page);
      await switchWorkspace(page, ws.workspace.slug);
      const syncPromise = page.waitForResponse(
        (res) => res.url().includes('/rivals/sync') && res.request().method() === 'POST',
        { timeout: 25_000 }
      );
      await page.getByTestId('sync-rivals-btn').click();
      const syncRes = await syncPromise;
      expect(syncRes.status()).toBe(200);
      await expect(page.getByTestId('sync-diagnostics')).toBeVisible();
      collector.assertZeroCriticalErrors('T2-F01-05');
    } finally {
      await slowServer.close();
    }
  });

  // =========================================================================
  // F02 Boundaries: Profit Guard
  // =========================================================================
  test('T2-F02-01: PATCH /api/skus/{id} rejects negative COGS (-5.0) and leaves DB unchanged', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T2-F02-01' });
    const sku = ws.skus[0];
    const res = await api.patchSkuRaw(sku.id, { cogs: -5.0 });
    expect([400, 422]).toContain(res.status());
    const after = await api.getWorkspace(ws.workspace.id);
    expect(after.skus[0].cogs).toBeCloseTo(sku.cogs, 2);
  });

  test('T2-F02-02: PATCH /api/skus/{id} rejects min_margin_floor >= 1.0 (1.0 and 1.2)', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T2-F02-02' });
    const sku = ws.skus[0];
    for (const badFloor of [1.0, 1.2]) {
      const res = await api.patchSkuRaw(sku.id, { min_margin_floor: badFloor });
      expect([400, 422]).toContain(res.status());
    }
    const after = await api.getWorkspace(ws.workspace.id);
    expect(after.skus[0].min_margin_floor).toBeCloseTo(sku.min_margin_floor, 3);
  });

  test('T2-F02-03: PATCH /api/skus/{id} rejects negative min_margin_floor (-0.1)', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T2-F02-03' });
    const sku = ws.skus[0];
    const res = await api.patchSkuRaw(sku.id, { min_margin_floor: -0.1 });
    expect([400, 422]).toContain(res.status());
    const after = await api.getWorkspace(ws.workspace.id);
    expect(after.skus[0].min_margin_floor).toBeCloseTo(sku.min_margin_floor, 3);
  });

  test('T2-F02-04: PATCH /api/skus/{id} rejects non-positive price (0 and -10.0)', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T2-F02-04' });
    const sku = ws.skus[0];
    for (const badPrice of [0, -10.0]) {
      const res = await api.patchSkuRaw(sku.id, { price: badPrice });
      expect([400, 422]).toContain(res.status());
    }
    const after = await api.getWorkspace(ws.workspace.id);
    expect(after.skus[0].price).toBeCloseTo(sku.price, 2);
  });

  test('T2-F02-05: POST /api/skus/{id}/approve rejects approved_price below min_safe_price', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T2-F02-05',
      skus: [{ sku: 'PG-BELOW-05', title: 'Below Floor Approve', price: 60.0, cogs: 25.0, min_margin_floor: 0.5 }],
    });
    const sku = ws.skus[0]; // min_safe_price = 50.0
    const res = await api.approveSkuRaw(sku.id, {
      status: 'approved',
      approved_price: sku.min_safe_price - 1.0,
      approved_strategy: 'blind_match_discount',
    });
    expect([400, 422]).toContain(res.status());
    const after = await api.getWorkspace(ws.workspace.id);
    expect(after.skus[0].approval_status).toBe('pending');
  });

  // =========================================================================
  // F03 Boundaries: Rival Predictors
  // =========================================================================
  test('T2-F03-01: Invalid profile_type rejected with 422 or falls back cleanly with valid simplex weights', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const res = await api.createWorkspaceRaw({
      name: `BadProfile ${Date.now()}`,
      vertical: 'Supplements',
      skus: [{ sku: 'BP-1', title: 'Bad Profile Item', price: 45, cogs: 15, min_margin_floor: 0.35 }],
      rivals: [{ name: 'Unknown Bot', store_url: 'https://example.invalid', profile_type: 'unknown_bot' }],
    });
    expect([200, 201, 400, 422]).toContain(res.status());
    if (res.status() === 200 || res.status() === 201) {
      const ws = await res.json();
      assertSimplexBeliefWeights(getBeliefWeights(ws.rivals[0]));
    }
  });

  test('T2-F03-02: Repeated extreme -40% drops keep belief_weights clamped in [0,1] and summing to 1.0', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'RP-EXTREME-02';
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'Extreme Drop', price: '100.00', compareAtPrice: null }),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T2-F03-02',
        skus: [{ sku: skuCode, title: 'Extreme Drop', price: 100.0, cogs: 25.0, min_margin_floor: 0.35 }],
        rivals: [{ name: 'Extreme Rival', store_url: server.baseUrl, profile_type: 'steady_premium' }],
      });

      for (const nextPrice of ['60.00', '36.00', '21.60']) {
        server.setBehavior({
          type: 'json',
          body: buildPromoFeed({ sku: skuCode, title: 'Extreme Drop', price: nextPrice, compareAtPrice: '100.00' }),
        });
        await api.syncRivals(ws.workspace.id);
      }
      const after = await api.getWorkspace(ws.workspace.id);
      assertSimplexBeliefWeights(getBeliefWeights(after.rivals[0]));
    } finally {
      await server.close();
    }
  });

  test('T2-F03-03: Zero-rival workspace simulates cleanly without ZeroDivisionError', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T2-F03-03', rivals: [] });
    const simRes = await api.simulateWorkspace(ws.workspace.id);
    const sim = getSim(simRes.skus[0]);
    expect(sim.price_war_risk_score).toBeGreaterThanOrEqual(0);
    expect(sim.price_war_risk_score).toBeLessThanOrEqual(100);
  });

  test('T2-F03-04: Rival with zero matched snapshots falls back cleanly in simulation', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const server = await startMockShopifyServer({
      type: 'json',
      body: { products: [] },
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T2-F03-04',
        rivals: [{ name: 'Empty Rival', store_url: server.baseUrl, profile_type: 'tit_for_tat' }],
      });
      const simRes = await api.simulateWorkspace(ws.workspace.id);
      expect(getSim(simRes.skus[0]).recommended_price).toBeGreaterThan(0);
    } finally {
      await server.close();
    }
  });

  test('T2-F03-05: price_war_risk_score stays bounded in [0, 100] under -40% shock', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('apex-vitality-supplements');
    const res = await api.whatIfSku(ws.skus[0].id, { what_if_discount_pct: -40.0 });
    expect(res.price_war_risk_score).toBeGreaterThanOrEqual(0);
    expect(res.price_war_risk_score).toBeLessThanOrEqual(100);
  });

  // =========================================================================
  // F04 Boundaries: Shopper Behavior (MNL)
  // =========================================================================
  test('T2-F04-01: All rivals unavailable simultaneously yields finite non-NaN MNL profit', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'MNL-ALL-OOS';
    const s1 = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'All OOS', price: '45.00', compareAtPrice: null, available: false }),
    });
    const s2 = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'All OOS', price: '47.00', compareAtPrice: null, available: false }),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T2-F04-01',
        skus: [{ sku: skuCode, title: 'All OOS', price: 45.0, cogs: 15.0, min_margin_floor: 0.35 }],
        rivals: [
          { name: 'OOS1', store_url: s1.baseUrl },
          { name: 'OOS2', store_url: s2.baseUrl },
        ],
      });
      const sim = getSim(ws.skus[0]);
      expect(Number.isFinite(sim.projected_30d_profit)).toBe(true);
      expect(sim.projected_30d_profit).toBeGreaterThan(0);
    } finally {
      await Promise.all([s1.close(), s2.close()]);
    }
  });

  test('T2-F04-02: Extremely high price SKU ($5000) avoids exp overflow/underflow', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T2-F04-02',
      skus: [{ sku: 'MNL-HIGH-5000', title: 'Ultra Luxury Bundle', price: 5000.0, cogs: 100.0, min_margin_floor: 0.35 }],
    });
    const sim = getSim(ws.skus[0]);
    expect(Number.isFinite(sim.projected_30d_profit)).toBe(true);
    expect(sim.projected_30d_profit).toBeGreaterThanOrEqual(0);
  });

  test('T2-F04-03: price_sensitive_share boundaries 0.0 and 1.0 simulate cleanly', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    for (const share of [0.0, 1.0]) {
      const ws = await createIsolatedWorkspace(api, {
        tag: `T2-F04-03-${share}`,
        price_sensitive_share: share,
      });
      const sim = getSim(ws.skus[0]);
      expect(Number.isFinite(sim.projected_30d_profit)).toBe(true);
    }
  });

  test('T2-F04-04: Zero bundle_perceived_value & bundle_cost does not invent artificial bundle lift', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T2-F04-04',
      skus: [
        {
          sku: 'MNL-NOBND-04',
          title: 'Zero Bundle Item',
          price: 50.0,
          cogs: 15.0,
          min_margin_floor: 0.35,
          bundle_name: '',
          bundle_cost: 0.0,
          bundle_perceived_value: 0.0,
        },
      ],
    });
    const sim = getSim(ws.skus[0]);
    const holdCol = getStrategyColumn(sim.payoff_matrix, 'hold_price');
    const bundleCol = getStrategyColumn(sim.payoff_matrix, 'hold_plus_bundle');
    const holdProfit = extractColumnProfit(holdCol);
    const bundleProfit = extractColumnProfit(bundleCol);
    expect(bundleProfit).toBeLessThanOrEqual(holdProfit + 0.05);
  });

  test('T2-F04-05: Live sync transition available true -> false strictly increases client profit projection', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'MNL-TRANS-05';
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'Transition Item', price: '44.00', compareAtPrice: null, available: true }),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T2-F04-05',
        skus: [{ sku: skuCode, title: 'Transition Item', price: 45.0, cogs: 15.0, min_margin_floor: 0.35 }],
        rivals: [{ name: 'Trans Rival', store_url: server.baseUrl }],
      });
      await api.syncRivals(ws.workspace.id);
      const before = getSim((await api.getWorkspace(ws.workspace.id)).skus[0]).projected_30d_profit;

      server.setBehavior({
        type: 'json',
        body: buildPromoFeed({ sku: skuCode, title: 'Transition Item', price: '44.00', compareAtPrice: null, available: false }),
      });
      await api.syncRivals(ws.workspace.id);
      const after = getSim((await api.getWorkspace(ws.workspace.id)).skus[0]).projected_30d_profit;
      expect(after).toBeGreaterThan(before);
    } finally {
      await server.close();
    }
  });

  // =========================================================================
  // F05 Boundaries: Pricing Strategist
  // =========================================================================
  test('T2-F05-01: -40% shock on low-margin SKU clamps recommended_price >= min_safe_price', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T2-F05-01',
      skus: [{ sku: 'STRAT-CLAMP-01', title: 'Low Margin Clamp', price: 50.0, cogs: 35.0, min_margin_floor: 0.4 }],
    });
    const sku = ws.skus[0]; // min_safe_price = 58.33
    const res = await api.whatIfSku(sku.id, { what_if_discount_pct: -40.0 });
    expect(res.recommended_price).toBeGreaterThanOrEqual(58.33 - 0.05);
  });

  test('T2-F05-02: Extreme -99% liquidation shock either returns 422 or clamps safely >= min_safe_price', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T2-F05-02' });
    const sku = ws.skus[0];
    const res = await api.whatIfSkuRaw(sku.id, { what_if_discount_pct: -99.0 });
    expect([200, 400, 422]).toContain(res.status());
    if (res.status() === 200) {
      const body = await res.json();
      expect(body.recommended_price).toBeGreaterThanOrEqual(sku.min_safe_price - 0.05);
      expect(body.recommended_price).toBeGreaterThan(0);
    }
  });

  test('T2-F05-03: Invalid rounds (0, -5) enforced to >= 50 or rejected cleanly with 422', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T2-F05-03' });
    for (const r of [0, -5]) {
      const res = await api.whatIfSkuRaw(ws.skus[0].id, { what_if_discount_pct: -10.0, rounds: r });
      expect([200, 400, 422]).toContain(res.status());
      if (res.status() === 200) {
        const body = await res.json();
        expect(getTrajectoryArray(body).length).toBeGreaterThanOrEqual(50);
      }
    }
  });

  test('T2-F05-04: Underwater SKU (cogs > price) recommends safe margin recovery >= min_safe_price', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T2-F05-04',
      skus: [{ sku: 'UNDERWATER-04', title: 'Underwater SKU', price: 40.0, cogs: 45.0, min_margin_floor: 0.3 }],
    });
    const sim = getSim(ws.skus[0]);
    expect(sim.recommended_price).toBeGreaterThanOrEqual(64.29 - 0.05);
  });

  test('T2-F05-05: When all rivals are in stock, strategist does not falsely pick stockout_price_uplift', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'NO-OOS-05';
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'In Stock Only', price: '46.00', compareAtPrice: null, available: true }),
    });

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T2-F05-05',
        skus: [{ sku: skuCode, title: 'In Stock Only', price: 45.0, cogs: 15.0, min_margin_floor: 0.35 }],
        rivals: [{ name: 'InStock Rival', store_url: server.baseUrl, profile_type: 'steady_premium' }],
      });
      const sim = getSim(ws.skus[0]);
      expect(sim.equilibrium_strategy).not.toBe('stockout_price_uplift');
    } finally {
      await server.close();
    }
  });

  // =========================================================================
  // F06 Boundaries: Candidate Strategies & Payoff Matrix
  // =========================================================================
  test('T2-F06-01: Payoff Matrix match_discount shows lower profit than agent_equilibrium on underwater SKU', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T2-F06-01',
      skus: [{ sku: 'PM-UW-01', title: 'Underwater Matrix', price: 42.0, cogs: 36.0, min_margin_floor: 0.35 }],
    });
    const sim = getSim(ws.skus[0]);
    const matchProfit = extractColumnProfit(getPayoffColumn(sim.payoff_matrix, 'match_discount'));
    const eqProfit = extractColumnProfit(getPayoffColumn(sim.payoff_matrix, 'agent_equilibrium'));
    expect(eqProfit).toBeGreaterThanOrEqual(matchProfit);
  });

  test('T2-F06-02: Zero-rival workspace renders 3-column Payoff Matrix cleanly without NaN', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T2-F06-02', rivals: [] });
    const collector = attachRuntimeErrorCollector(page);

    await gotoWarRoom(page);
    await switchWorkspace(page, ws.workspace.slug);
    const matrixText = await page.getByTestId('payoff-matrix').innerText();
    expect(matrixText).not.toMatch(/NaN|undefined/);
    collector.assertZeroCriticalErrors('T2-F06-02');
  });

  test('T2-F06-03: why_behind_move distinguishes stockout opportunity from bundle/hold defense', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('apex-vitality-supplements');
    const stockoutSku = ws.skus.find((s) => getSim(s).equilibrium_strategy === 'stockout_price_uplift');
    const holdSku = ws.skus.find((s) => getSim(s).equilibrium_strategy !== 'stockout_price_uplift');
    expect(stockoutSku).toBeDefined();
    expect(holdSku).toBeDefined();
    expect(getSim(stockoutSku!).why_behind_move).not.toBe(getSim(holdSku!).why_behind_move);
  });

  test('T2-F06-04: Long 120-character bundle_name wraps cleanly without viewport overflow', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const longBundle = 'Ultra-Premium Stainless Insulated Shaker Bottle + Travel Funnel + Sample Trio Pack Edition 2026 Deluxe Kit';
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T2-F06-04',
      skus: [
        {
          sku: 'LONG-BND-04',
          title: 'Long Bundle Product',
          price: 55.0,
          cogs: 16.0,
          min_margin_floor: 0.35,
          bundle_name: longBundle,
          bundle_cost: 3.0,
          bundle_perceived_value: 15.0,
        },
      ],
    });
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    await switchWorkspace(page, ws.workspace.slug);
    await assertNoHorizontalOverflow(page, 'T2-F06-04');
    collector.assertZeroCriticalErrors('T2-F06-04');
  });

  test('T2-F06-05: Zero-SKU workspace renders graceful empty state in Payoff Matrix without JS crash', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T2-F06-05', skus: [] });
    const collector = attachRuntimeErrorCollector(page);

    await gotoWarRoom(page);
    await switchWorkspace(page, ws.workspace.slug);
    await expect(page.getByTestId('kpi-bar')).toBeVisible();
    collector.assertZeroCriticalErrors('T2-F06-05');
  });

  // =========================================================================
  // F07 Boundaries: Shopify /products.json Parser
  // =========================================================================
  test('T2-F07-01: Empty store /products.json returning {"products":[]} syncs gracefully', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const server = await startMockShopifyServer({ type: 'json', body: { products: [] } });
    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T2-F07-01',
        rivals: [{ name: 'Empty Shopify', store_url: server.baseUrl }],
      });
      const res = await api.syncRivalsRaw(ws.workspace.id);
      expect(res.status()).toBe(200);
    } finally {
      await server.close();
    }
  });

  test('T2-F07-02: Malformed truncated JSON {invalid returns 200 diagnostic without 500', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const server = await startMockShopifyServer({
      type: 'raw',
      status: 200,
      contentType: 'application/json',
      body: '{"products": [{"id": 123, "title": "Broken',
    });
    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T2-F07-02',
        rivals: [{ name: 'Broken JSON Rival', store_url: server.baseUrl }],
      });
      const res = await api.syncRivalsRaw(ws.workspace.id);
      expect(res.status()).toBe(200);
      const refreshed = await api.getWorkspace(ws.workspace.id);
      expect(['error', 'fallback']).toContain(refreshed.rivals[0].last_sync_status);
    } finally {
      await server.close();
    }
  });

  test('T2-F07-03: compare_at_price "0.00" or < price produces discount_pct == 0.0 (never negative)', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const skuA = 'CMP-ZERO';
    const skuB = 'CMP-LOWER';
    const server = await startMockShopifyServer({
      type: 'json',
      body: {
        products: [
          buildShopifyProduct({ id: 8101, title: 'Zero Compare', sku: skuA, price: '40.00', compare_at_price: '0.00' }),
          buildShopifyProduct({ id: 8102, title: 'Lower Compare', sku: skuB, price: '40.00', compare_at_price: '30.00' }),
        ],
      },
    });
    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T2-F07-03',
        skus: [
          { sku: skuA, title: 'Zero Compare', price: 45.0, cogs: 15.0, min_margin_floor: 0.35 },
          { sku: skuB, title: 'Lower Compare', price: 45.0, cogs: 15.0, min_margin_floor: 0.35 },
        ],
        rivals: [{ name: 'Compare Edge', store_url: server.baseUrl }],
      });
      await api.syncRivals(ws.workspace.id);
      const refreshed = await api.getWorkspace(ws.workspace.id);
      for (const s of refreshed.skus) {
        const offer = getRivalOffers(s)[0];
        expect(offer.discount_pct).toBe(0.0);
      }
    } finally {
      await server.close();
    }
  });

  test('T2-F07-04: Non-numeric variant price "N/A" is skipped safely while valid sibling variant parses', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const server = await startMockShopifyServer({
      type: 'json',
      body: {
        products: [
          buildShopifyProduct({ id: 8201, title: 'Bad Price', sku: 'BAD-NA', price: 'N/A', compare_at_price: null }),
          buildShopifyProduct({ id: 8202, title: 'Good Price', sku: 'GOOD-OK', price: '44.00', compare_at_price: '55.00' }),
        ],
      },
    });
    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T2-F07-04',
        skus: [
          { sku: 'BAD-NA', title: 'Bad Price', price: 45.0, cogs: 15.0, min_margin_floor: 0.35 },
          { sku: 'GOOD-OK', title: 'Good Price', price: 50.0, cogs: 15.0, min_margin_floor: 0.35 },
        ],
        rivals: [{ name: 'Mixed Price Rival', store_url: server.baseUrl }],
      });
      await api.syncRivals(ws.workspace.id);
      const refreshed = await api.getWorkspace(ws.workspace.id);
      const good = refreshed.skus.find((s) => s.sku === 'GOOD-OK')!;
      expect(getRivalOffers(good).length).toBe(1);
      expect(getRivalOffers(good)[0].price).toBeCloseTo(44.0, 2);
    } finally {
      await server.close();
    }
  });

  test('T2-F07-05: Permanent HTTP 429 exhausts bounded retries and reports rate_limited diagnostic', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const server = await startMockShopifyServer({
      type: 'raw',
      status: 429,
      contentType: 'text/plain',
      body: 'Too Many Requests',
      headers: { 'Retry-After': '0' },
    });
    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T2-F07-05',
        rivals: [{ name: 'Perm 429 Rival', store_url: server.baseUrl }],
      });
      const res = await api.syncRivalsRaw(ws.workspace.id);
      expect(res.status()).toBe(200);
      const refreshed = await api.getWorkspace(ws.workspace.id);
      expect(['rate_limited', 'error', 'fallback']).toContain(refreshed.rivals[0].last_sync_status);
    } finally {
      await server.close();
    }
  });

  // =========================================================================
  // F08 Boundaries: SKU Matching Engine
  // =========================================================================
  test('T2-F08-01: Two distinct blank-SKU products do not collapse onto the same empty key', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const server = await startMockShopifyServer({
      type: 'json',
      body: {
        products: [
          buildShopifyProduct({ id: 8301, title: 'Blank SKU Alpha', sku: '', price: '31.00' }),
          buildShopifyProduct({ id: 8302, title: 'Blank SKU Beta', sku: null, price: '47.00' }),
        ],
      },
    });
    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T2-F08-01',
        skus: [
          { sku: 'BLK-A', title: 'Blank SKU Alpha', price: 35.0, cogs: 10.0, min_margin_floor: 0.35 },
          { sku: 'BLK-B', title: 'Blank SKU Beta', price: 50.0, cogs: 15.0, min_margin_floor: 0.35 },
        ],
        rivals: [{ name: 'Blank Key Rival', store_url: server.baseUrl }],
      });
      await api.syncRivals(ws.workspace.id);
      const refreshed = await api.getWorkspace(ws.workspace.id);
      const a = refreshed.skus.find((s) => s.sku === 'BLK-A')!;
      const b = refreshed.skus.find((s) => s.sku === 'BLK-B')!;
      expect(getRivalOffers(a)[0].price).toBeCloseTo(31.0, 2);
      expect(getRivalOffers(b)[0].price).toBeCloseTo(47.0, 2);
    } finally {
      await server.close();
    }
  });

  test('T2-F08-02: SKU code with special characters (SKU/2026-A) imports, matches, and simulates cleanly', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const specialSku = 'SKU/2026-A';
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: specialSku, title: 'Special Char SKU', price: '42.00', compareAtPrice: null }),
    });
    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T2-F08-02',
        skus: [{ sku: specialSku, title: 'Special Char SKU', price: 45.0, cogs: 15.0, min_margin_floor: 0.35 }],
        rivals: [{ name: 'Special Char Rival', store_url: server.baseUrl }],
      });
      await api.syncRivals(ws.workspace.id);
      const refreshed = await api.getWorkspace(ws.workspace.id);
      expect(getRivalOffers(refreshed.skus[0]).length).toBe(1);
    } finally {
      await server.close();
    }
  });

  test('T2-F08-03: Zero overlapping SKUs between client and rival yields matched_count=0 safely', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: 'COMPLETELY-DIFFERENT', title: 'Unmatched Widget', price: '29.00', compareAtPrice: null }),
    });
    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T2-F08-03',
        rivals: [{ name: 'No Overlap Rival', store_url: server.baseUrl }],
      });
      await api.syncRivals(ws.workspace.id);
      const refreshed = await api.getWorkspace(ws.workspace.id);
      expect(getRivalOffers(refreshed.skus[0]).length).toBe(0);
      expect(getSim(refreshed.skus[0]).recommended_price).toBeGreaterThan(0);
    } finally {
      await server.close();
    }
  });

  test('T2-F08-04: Multi-variant product matches the specific SKU variant rather than mixing variants', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const server = await startMockShopifyServer({
      type: 'json',
      body: {
        products: [
          {
            id: 8401,
            title: 'Multi Variant Protein',
            handle: 'multi-variant-protein',
            variants: [
              { id: 840101, title: '1lb', sku: 'MVP-1LB', price: '30.00', compare_at_price: null, available: true },
              { id: 840102, title: '5lb', sku: 'MVP-5LB', price: '79.00', compare_at_price: null, available: false },
            ],
          },
        ],
      },
    });
    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T2-F08-04',
        skus: [{ sku: 'MVP-5LB', title: 'Multi Variant Protein 5lb', price: 82.0, cogs: 30.0, min_margin_floor: 0.35 }],
        rivals: [{ name: 'MultiVar Rival', store_url: server.baseUrl }],
      });
      await api.syncRivals(ws.workspace.id);
      const refreshed = await api.getWorkspace(ws.workspace.id);
      const offer = getRivalOffers(refreshed.skus[0])[0];
      expect(offer.price).toBeCloseTo(79.0, 2);
      expect(offer.available).toBe(false);
    } finally {
      await server.close();
    }
  });

  test('T2-F08-05: Duplicate SKU entries in rival feed update idempotently without crash', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const server = await startMockShopifyServer({
      type: 'json',
      body: {
        products: [
          buildShopifyProduct({ id: 8501, title: 'Dup SKU', sku: 'DUP-01', price: '41.00' }),
          buildShopifyProduct({ id: 8502, title: 'Dup SKU Second', sku: 'DUP-01', price: '43.00' }),
        ],
      },
    });
    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T2-F08-05',
        skus: [{ sku: 'DUP-01', title: 'Dup SKU', price: 45.0, cogs: 15.0, min_margin_floor: 0.35 }],
        rivals: [{ name: 'Dup Rival', store_url: server.baseUrl }],
      });
      const res = await api.syncRivalsRaw(ws.workspace.id);
      expect(res.status()).toBe(200);
    } finally {
      await server.close();
    }
  });

  // =========================================================================
  // F09 Boundaries: Catalog Import & COGS Editing
  // =========================================================================
  test('T2-F09-01: Empty 0-byte CSV upload rejected without corrupting existing SKUs', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T2-F09-01' });
    const res = await api.importSkusCsvRaw(ws.workspace.id, 'empty.csv', '');
    expect([400, 422]).toContain(res.status());
    const after = await api.getWorkspace(ws.workspace.id);
    expect(after.skus.length).toBe(1);
  });

  test('T2-F09-02: CSV missing required columns rejected cleanly with zero partial writes', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T2-F09-02' });
    const badCsv = 'title,notes\nJust A Title,No price or cogs\n';
    const res = await api.importSkusCsvRaw(ws.workspace.id, 'missing_cols.csv', badCsv);
    expect([400, 422]).toContain(res.status());
    const after = await api.getWorkspace(ws.workspace.id);
    expect(after.skus.length).toBe(1);
  });

  test('T2-F09-03: Malformed JSON import body returns 400/422 (never 500)', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T2-F09-03' });
    const res = await api.sendRawRequest(
      'POST',
      `/api/workspaces/${ws.workspace.id}/skus/import`,
      '{"format": "json", "content": "{not_valid_json"'
    );
    expect([400, 422]).toContain(res.status());
  });

  test('T2-F09-04: catalog_invalid.csv surfaces row errors or 422 without inserting negative COGS', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T2-F09-04' });
    const badCsv = fs.readFileSync(path.join(FIXTURES_DIR, 'catalog_invalid.csv'), 'utf-8');
    const res = await api.importSkusCsvRaw(ws.workspace.id, 'catalog_invalid.csv', badCsv);
    expect([200, 207, 400, 422]).toContain(res.status());
    if (res.status() === 200 || res.status() === 207) {
      const body = await res.json();
      expect((body.row_errors ?? body.errors ?? []).length).toBeGreaterThanOrEqual(1);
    }
    const after = await api.getWorkspace(ws.workspace.id);
    expect(after.skus.some((s) => s.cogs < 0 || s.min_margin_floor >= 1)).toBe(false);
  });

  test('T2-F09-05: UI inline COGS edit with negative value refuses save and preserves original DB COGS', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const origCogs = 18.0;
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T2-F09-05',
      skus: [{ sku: 'UI-NEG-05', title: 'Negative COGS UI', price: 50.0, cogs: origCogs, min_margin_floor: 0.35 }],
    });
    const collector = attachRuntimeErrorCollector(page);
    const patchStatuses: number[] = [];
    const onResponse = (res: Response) => {
      if (res.url().includes('/api/skus/') && res.request().method() === 'PATCH') {
        patchStatuses.push(res.status());
      }
    };
    page.on('response', onResponse);

    try {
      await gotoWarRoom(page);
      await switchWorkspace(page, ws.workspace.slug);
      const cogsInput = page.getByTestId('cogs-input-UI-NEG-05');
      await cogsInput.fill('-5');
      await page.getByTestId('save-calibration-UI-NEG-05').click();

      // Deterministically wait for either a rejected PATCH response or client-side validation state
      await expect
        .poll(
          async () => {
            if (patchStatuses.length > 0) return 'network_settled';
            const htmlInvalid = await cogsInput.evaluate((el) => !(el as HTMLInputElement).checkValidity());
            if (htmlInvalid) return 'html_invalid';
            const bodyText = await page.locator('body').innerText();
            if (/negative|invalid|must be|non-negative|>= 0|error/i.test(bodyText)) return 'validation_shown';
            return 'waiting';
          },
          { timeout: 3_000 }
        )
        .not.toBe('waiting')
        .catch(() => {
          // If client silently ignores negative submission without text, verify no 200 PATCH and DB unchanged
        });

      expect(patchStatuses.every((status) => status >= 400)).toBe(true);
      const after = await api.getWorkspace(ws.workspace.id);
      expect(after.skus[0].cogs).toBeCloseTo(origCogs, 2);
      expect(collector.pageErrors).toEqual([]);
      expect(collector.server5xx).toEqual([]);
    } finally {
      page.off('response', onResponse);
    }
  });

  // =========================================================================
  // F10 Boundaries: Executive KPI Bar
  // =========================================================================
  test('T2-F10-01: Zero-SKU workspace renders clean $0 / 0 KPI bar without NaN or undefined', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T2-F10-01', skus: [] });
    const collector = attachRuntimeErrorCollector(page);

    await gotoWarRoom(page);
    await switchWorkspace(page, ws.workspace.slug);
    const barText = await page.getByTestId('kpi-bar').innerText();
    expect(barText).not.toMatch(/NaN|Infinity|undefined/i);
    collector.assertZeroCriticalErrors('T2-F10-01');
  });

  test('T2-F10-02: Zero-stockout workspace reports active_stockout_alerts_count == 0', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T2-F10-02',
      skus: [{ sku: 'NO-ALERT-02', title: 'No Alert SKU', price: 40.0, cogs: 15.0, min_margin_floor: 0.35 }],
      rivals: [],
    });
    expect(ws.kpis.active_stockout_alerts_count).toBe(0);
  });

  test('T2-F10-03: Multiple out-of-stock rival SKUs increment kpi-stockout-alerts accurately', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const server = await startMockShopifyServer({
      type: 'json',
      body: {
        products: [
          buildShopifyProduct({ id: 8601, title: 'OOS One', sku: 'OOS-1', price: '45.00', available: false }),
          buildShopifyProduct({ id: 8602, title: 'OOS Two', sku: 'OOS-2', price: '55.00', available: false }),
        ],
      },
    });
    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T2-F10-03',
        skus: [
          { sku: 'OOS-1', title: 'OOS One', price: 45.0, cogs: 15.0, min_margin_floor: 0.35 },
          { sku: 'OOS-2', title: 'OOS Two', price: 55.0, cogs: 18.0, min_margin_floor: 0.35 },
        ],
        rivals: [{ name: 'Multi OOS Rival', store_url: server.baseUrl }],
      });
      await api.syncRivals(ws.workspace.id);
      const refreshed = await api.getWorkspace(ws.workspace.id);
      expect(refreshed.kpis.active_stockout_alerts_count).toBeGreaterThanOrEqual(2);
    } finally {
      await server.close();
    }
  });

  test.describe('T2-F10-04 Mobile KPI Stack', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test('T2-F10-04: KPI cards wrap cleanly on 390x844 mobile viewport', async ({ page }) => {
      const collector = attachRuntimeErrorCollector(page);
      await gotoWarRoom(page);
      await expect(page.getByTestId('kpi-bar')).toBeVisible();
      await assertNoHorizontalOverflow(page, 'T2-F10-04');
      collector.assertZeroCriticalErrors('T2-F10-04');
    });
  });

  test('T2-F10-05: Approving all SKUs in workspace sets approved_skus_count == total_skus_count', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T2-F10-05',
      skus: [
        { sku: 'ALL-1', title: 'All One', price: 45.0, cogs: 15.0, min_margin_floor: 0.35 },
        { sku: 'ALL-2', title: 'All Two', price: 55.0, cogs: 18.0, min_margin_floor: 0.35 },
      ],
    });
    for (const sku of ws.skus) {
      const sim = getSim(sku);
      await api.approveSku(sku.id, {
        status: 'approved',
        approved_price: sim.recommended_price,
        approved_strategy: sim.equilibrium_strategy,
      });
    }
    const after = await api.getWorkspace(ws.workspace.id);
    expect(after.kpis.approved_skus_count).toBe(after.kpis.total_skus_count);
    expect(after.kpis.total_skus_count).toBe(2);
  });

  // =========================================================================
  // F11 Boundaries: 50-Round Convergence Chart
  // =========================================================================
  test('T2-F11-01: Rapidly switching SKU rows 3 times renders cleanly without stale/JS error', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('apex-vitality-supplements');
    const collector = attachRuntimeErrorCollector(page);

    await gotoWarRoom(page);
    await page.getByTestId(`sku-row-${ws.skus[0].sku}`).click();
    await page.getByTestId(`sku-row-${ws.skus[1].sku}`).click();
    await page.getByTestId(`sku-row-${ws.skus[2].sku}`).click();
    await expect(page.getByTestId('convergence-chart')).toBeVisible();
    collector.assertZeroCriticalErrors('T2-F11-01');
  });

  test('T2-F11-02: Zero-SKU workspace convergence chart renders graceful empty state without crash', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T2-F11-02', skus: [] });
    const collector = attachRuntimeErrorCollector(page);

    await gotoWarRoom(page);
    await switchWorkspace(page, ws.workspace.slug);
    await expect(page.getByTestId('kpi-bar')).toBeVisible();
    collector.assertZeroCriticalErrors('T2-F11-02');
  });

  test.describe('T2-F11-03 Mobile Convergence Chart', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test('T2-F11-03: Convergence chart fits within 390x844 mobile viewport', async ({ page }) => {
      const collector = attachRuntimeErrorCollector(page);
      await gotoWarRoom(page);
      await expect(page.getByTestId('convergence-chart')).toBeVisible();
      await assertNoHorizontalOverflow(page, 'T2-F11-03');
      collector.assertZeroCriticalErrors('T2-F11-03');
    });
  });

  test('T2-F11-04: What-If -40% extreme shock keeps chart SVG rendered without NaN coordinates', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    const p = page.waitForResponse((res) => res.url().includes('/what-if') && res.request().method() === 'POST');
    await setWhatIfSliderPercent(page, 40);
    await p;
    const paths = await page.getByTestId('convergence-chart').locator('svg path').evaluateAll((els) =>
      els.map((el) => el.getAttribute('d') || '')
    );
    expect(paths.some((d) => d.includes('NaN'))).toBe(false);
    collector.assertZeroCriticalErrors('T2-F11-04');
  });

  test('T2-F11-05: Hovering over convergence-chart SVG triggers zero runtime errors', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    const chart = page.getByTestId('convergence-chart');
    const box = await chart.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.move(box!.x + box!.width * 0.75, box!.y + box!.height * 0.4);
    collector.assertZeroCriticalErrors('T2-F11-05');
  });

  // =========================================================================
  // F12 Boundaries: What-If Discount Slider
  // =========================================================================
  test('T2-F12-01: UI slider at -40% respects Profit Guard floor in Payoff Matrix', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T2-F12-01',
      skus: [{ sku: 'SLD-CLAMP-01', title: 'Slider Clamp', price: 50.0, cogs: 32.0, min_margin_floor: 0.4 }],
    });
    const collector = attachRuntimeErrorCollector(page);

    await gotoWarRoom(page);
    await switchWorkspace(page, ws.workspace.slug);
    const p = page.waitForResponse((res) => res.url().includes('/what-if') && res.request().method() === 'POST');
    await setWhatIfSliderPercent(page, 40);
    const res = await p;
    const sim = await res.json();
    expect(sim.recommended_price).toBeGreaterThanOrEqual(ws.skus[0].min_safe_price - 0.05);
    await expect(page.getByTestId('what-if-value')).toContainText('40%');
    collector.assertZeroCriticalErrors('T2-F12-01');
  });

  test('T2-F12-02: Moving UI slider back to 0% baseline recomputes baseline cleanly', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);

    const p1 = page.waitForResponse((res) => res.url().includes('/what-if') && res.request().method() === 'POST');
    await setWhatIfSliderPercent(page, 20);
    await p1;

    const p2 = page.waitForResponse((res) => res.url().includes('/what-if') && res.request().method() === 'POST');
    await setWhatIfSliderPercent(page, 0);
    const res2 = await p2;
    expect(res2.status()).toBe(200);
    await expect(page.getByTestId('what-if-value')).toContainText('0%');
    collector.assertZeroCriticalErrors('T2-F12-02');
  });

  test('T2-F12-03: POST /api/skus/999999/what-if returns 404 Not Found', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const res = await api.whatIfSkuRaw(999999, { what_if_discount_pct: -15.0 });
    expect(res.status()).toBe(404);
  });

  test('T2-F12-04: Out-of-range what_if_discount_pct (+15 or -150) rejected 422 or safely clamped', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T2-F12-04' });
    for (const val of [15.0, -150.0]) {
      const res = await api.whatIfSkuRaw(ws.skus[0].id, { what_if_discount_pct: val });
      expect([200, 400, 422]).toContain(res.status());
      if (res.status() === 200) {
        const body = await res.json();
        expect(body.recommended_price).toBeGreaterThanOrEqual(ws.skus[0].min_safe_price - 0.05);
      }
    }
  });

  test('T2-F12-05: Rapid 3-step slider drag settles on final -40% state without stale revert', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);

    const whatIfPayloads: SimulationOut[] = [];
    const onResponse = async (res: Response) => {
      if (res.url().includes('/what-if') && res.request().method() === 'POST' && res.ok()) {
        try {
          whatIfPayloads.push((await res.json()) as SimulationOut);
        } catch {
          // ignore non-JSON body
        }
      }
    };
    page.on('response', onResponse);

    try {
      await setWhatIfSliderPercent(page, 10);
      await setWhatIfSliderPercent(page, 25);
      await setWhatIfSliderPercent(page, 40);

      await expect
        .poll(
          () => {
            const last = whatIfPayloads[whatIfPayloads.length - 1];
            return last ? Math.abs(last.what_if_discount_pct) : -1;
          },
          { timeout: 15_000 }
        )
        .toBe(40);

      const finalPayload = whatIfPayloads[whatIfPayloads.length - 1];
      expect(Math.abs(finalPayload.what_if_discount_pct)).toBeCloseTo(40, 1);
      await expect(page.getByTestId('what-if-value')).toContainText('40%');
      await expect(page.getByTestId('payoff-equilibrium')).toContainText(/\$\d+/);
      collector.assertZeroCriticalErrors('T2-F12-05');
    } finally {
      page.off('response', onResponse);
    }
  });

  // =========================================================================
  // F13 Boundaries: SKU Equilibrium Action Table & Calibration
  // =========================================================================
  test('T2-F13-01: Approve rejected when approved_price is $0.01 below min_safe_price', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T2-F13-01',
      skus: [{ sku: 'CENT-BELOW-01', title: 'One Cent Below', price: 60.0, cogs: 30.0, min_margin_floor: 0.4 }],
    });
    const sku = ws.skus[0]; // min_safe_price = 50.0
    const res = await api.approveSkuRaw(sku.id, {
      status: 'approved',
      approved_price: Number((sku.min_safe_price - 0.01).toFixed(2)),
    });
    expect([400, 422]).toContain(res.status());
  });

  test('T2-F13-02: POST /api/skus/{id}/approve rejects invalid status "hacked"', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T2-F13-02' });
    const res = await api.approveSkuRaw(ws.skus[0].id, { status: 'hacked' });
    expect([400, 422]).toContain(res.status());
  });

  test('T2-F13-03: PATCH /api/skus/999999 returns 404 Not Found', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const res = await api.patchSkuRaw(999999, { cogs: 20.0 });
    expect(res.status()).toBe(404);
  });

  test.describe('T2-F13-04 Mobile SKU Table Overflow', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test('T2-F13-04: Wide SKU table with long title does not cause page horizontal overflow on mobile', async ({ page, request }) => {
      const api = new EquilibraApiClient(request);
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T2-F13-04',
        skus: [
          {
            sku: 'LONG-TITLE-MOB',
            title: 'Super Long Organic Grass Fed Hydrolyzed Collagen Peptides Powder Unflavored 500g Tub',
            price: 49.0,
            cogs: 16.0,
            min_margin_floor: 0.35,
          },
        ],
      });
      const collector = attachRuntimeErrorCollector(page);
      await gotoWarRoom(page);
      await switchWorkspace(page, ws.workspace.slug);
      await assertNoHorizontalOverflow(page, 'T2-F13-04');
      collector.assertZeroCriticalErrors('T2-F13-04');
    });
  });

  test('T2-F13-05: Raising COGS after approval updates min_safe_price and resets or flags stale approval', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T2-F13-05',
      skus: [{ sku: 'RECAL-05', title: 'Recalibrate After Approve', price: 50.0, cogs: 15.0, min_margin_floor: 0.35 }],
    });
    const sku = ws.skus[0];
    await api.approveSku(sku.id, {
      status: 'approved',
      approved_price: 45.0,
      approved_strategy: 'hold_price',
    });

    const patched = await api.patchSku(sku.id, { cogs: 40.0, min_margin_floor: 0.4 });
    expect(patched.min_safe_price).toBeCloseTo(66.67, 1);
    expect(getSim(patched).recommended_price).toBeGreaterThanOrEqual(66.67 - 0.05);
  });

  // =========================================================================
  // F14 Boundaries: Exportable Pricing Playbook
  // =========================================================================
  test('T2-F14-01: Unsupported playbook format=xml returns 400 or 422 (never 500)', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('apex-vitality-supplements');
    const res = await api.exportPlaybookRaw(ws.workspace.id, 'xml', 'all');
    expect([400, 422]).toContain(res.status());
  });

  test('T2-F14-02: Missing workspace ID on playbook export returns 404 Not Found', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const res = await api.exportPlaybookRaw(999999, 'csv', 'all');
    expect(res.status()).toBe(404);
  });

  test('T2-F14-03: scope=approved with 0 approved SKUs returns clean empty-data response without 500', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T2-F14-03' });
    const resCsv = await api.exportPlaybookRaw(ws.workspace.id, 'csv', 'approved');
    expect([200, 400]).toContain(resCsv.status());
    if (resCsv.status() === 200) {
      const parsed = parseCsv(await resCsv.text());
      expect(parsed.records.length).toBe(0);
    }
  });

  test('T2-F14-04: Playbook CSV escapes commas and double quotes per RFC-4180', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, {
      tag: 'T2-F14-04',
      skus: [
        {
          sku: 'RFC4180-04',
          title: 'Creatine, "Pure" Edition',
          price: 49.0,
          cogs: 15.0,
          min_margin_floor: 0.35,
          bundle_name: 'Scoop, "Mini" Funnel',
          bundle_cost: 1.5,
          bundle_perceived_value: 8.0,
        },
      ],
    });
    const { text } = await api.exportPlaybookCsv(ws.workspace.id, 'all');
    const parsed = parseCsv(text);
    expect(parsed.records.length).toBe(1);
    expect(parsed.rows[0].length).toBe(parsed.headers.length);
  });

  test('T2-F14-05: Invalid playbook scope=invalid returns 400 or 422', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('apex-vitality-supplements');
    const res = await api.exportPlaybookRaw(ws.workspace.id, 'csv', 'invalid_scope');
    expect([400, 422]).toContain(res.status());
  });

  // =========================================================================
  // F15 Boundaries: Pre-Loaded Workspaces & Switcher
  // =========================================================================
  test('T2-F15-01: GET /api/workspaces/nonexistent-slug-999 returns 404', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const res = await api.getWorkspaceRaw('nonexistent-slug-999');
    expect(res.status()).toBe(404);
  });

  test('T2-F15-02: GET /api/workspaces/{numeric_id} and /{slug} return identical workspace', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const bySlug = await api.getWorkspace('roastcraft-coffee-co');
    const byId = await api.getWorkspace(bySlug.workspace.id);
    expect(byId.workspace.slug).toBe(bySlug.workspace.slug);
    expect(byId.skus.length).toBe(bySlug.skus.length);
  });

  test('T2-F15-03: Idempotent seeding never overwrites user mutations on subsequent reads', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T2-F15-03' });
    await api.patchSku(ws.skus[0].id, { cogs: 24.0 });
    await api.listWorkspaces();
    const after = await api.getWorkspace(ws.workspace.id);
    expect(after.skus[0].cogs).toBeCloseTo(24.0, 2);
  });

  test('T2-F15-04: Rapidly switching A -> B -> C in UI leaves only workspace C rendered', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const paw = await api.getWorkspace('pawpure-pet-nutrition');
    const collector = attachRuntimeErrorCollector(page);

    await gotoWarRoom(page);
    await switchWorkspace(page, 'roastcraft-coffee-co');
    await switchWorkspace(page, 'luma-botanicals-skincare');
    await switchWorkspace(page, 'pawpure-pet-nutrition');

    await expect(page.getByTestId(`sku-row-${paw.skus[0].sku}`)).toBeVisible();
    collector.assertZeroCriticalErrors('T2-F15-04');
  });

  test.describe('T2-F15-05 Mobile Workspace Switcher', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test('T2-F15-05: workspace-switcher works cleanly at 390x844 mobile without clipping', async ({ page, request }) => {
      const api = new EquilibraApiClient(request);
      const roast = await api.getWorkspace('roastcraft-coffee-co');
      const collector = attachRuntimeErrorCollector(page);

      await gotoWarRoom(page);
      await switchWorkspace(page, 'roastcraft-coffee-co');
      await expect(page.getByTestId(`sku-row-${roast.skus[0].sku}`)).toBeVisible();
      await assertNoHorizontalOverflow(page, 'T2-F15-05');
      collector.assertZeroCriticalErrors('T2-F15-05');
    });
  });

  // =========================================================================
  // F16 Boundaries: 60-Second Onboarding
  // =========================================================================
  test('T2-F16-01: POST /api/workspaces rejects blank name with 400/422', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const res = await api.createWorkspaceRaw({
      name: '',
      vertical: 'Supplements',
      skus: [],
      rivals: [],
    });
    expect([400, 422]).toContain(res.status());
  });

  test('T2-F16-02: Duplicate brand name auto-disambiguates slug or returns clean 409 without 500', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const brandName = `Dup Brand ${Date.now()}`;
    const res1 = await api.createWorkspaceRaw({
      name: brandName,
      vertical: 'Coffee',
      skus: [{ sku: 'DUP-1', title: 'Roast 1', price: 24, cogs: 8, min_margin_floor: 0.35 }],
      rivals: [],
    });
    expect([200, 201]).toContain(res1.status());

    const res2 = await api.createWorkspaceRaw({
      name: brandName,
      vertical: 'Coffee',
      skus: [{ sku: 'DUP-2', title: 'Roast 2', price: 24, cogs: 8, min_margin_floor: 0.35 }],
      rivals: [],
    });
    expect([200, 201, 409]).toContain(res2.status());
    if (res2.status() === 200 || res2.status() === 201) {
      const ws1 = await res1.json();
      const ws2 = await res2.json();
      expect(ws2.workspace.slug).not.toBe(ws1.workspace.slug);
    }
  });

  test('T2-F16-03: Onboarding with unreachable rival URL still creates workspace (201) and reports diagnostic', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const res = await api.createWorkspaceRaw({
      name: `Unreach Onboard ${Date.now()}`,
      vertical: 'Skincare',
      skus: [{ sku: 'UNR-1', title: 'Serum', price: 65, cogs: 18, min_margin_floor: 0.4 }],
      rivals: [{ name: 'Unreachable Rival', store_url: 'https://no-such-store.invalid' }],
    });
    expect(res.status()).toBe(201);
    const ws = await res.json();
    expect(ws.skus.length).toBe(1);
    expect(['error', 'fallback']).toContain(ws.rivals[0].last_sync_status);
  });

  test('T2-F16-04: Onboarding with invalid SKU (cogs: -1) rejects 422 without leaving orphan workspace', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const badBrand = `OrphanCheck ${Date.now()}`;
    const res = await api.createWorkspaceRaw({
      name: badBrand,
      vertical: 'Pet Care',
      skus: [{ sku: 'BAD-COGS', title: 'Bad SKU', price: 30, cogs: -1, min_margin_floor: 0.35 }],
      rivals: [],
    });
    expect([400, 422]).toContain(res.status());
    const list = await api.listWorkspaces();
    expect(list.some((w) => w.name === badBrand)).toBe(false);
  });

  test('T2-F16-05: Submitting blank onboarding modal shows validation without closing or 500 error', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    await page.getByTestId('new-workspace-btn').click();
    const modal = page.getByTestId('onboarding-modal');
    await expect(modal).toBeVisible();
    await modal.getByRole('button', { name: /create|launch|save|start|submit|onboard/i }).first().click();
    await expect(modal).toBeVisible();
    expect(collector.server5xx).toEqual([]);
    expect(collector.pageErrors).toEqual([]);
  });

  // =========================================================================
  // F17 Boundaries: Shareable Client Preview
  // =========================================================================
  test('T2-F17-01: GET /api/preview/nonexistent returns 404 Not Found', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const res = await api.getPreviewRaw('nonexistent-preview-slug-999');
    expect(res.status()).toBe(404);
  });

  test('T2-F17-02: Browser navigation to /preview/nonexistent renders graceful not-found UI without pageerror', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await gotoClientPreview(page, 'nonexistent-preview-slug-999');
    const bodyText = await page.locator('body').innerText();
    expect(bodyText).toMatch(/not found|404|missing|unavailable/i);
    expect(pageErrors).toEqual([]);
  });

  test.describe('T2-F17-03 Mobile Preview Overflow', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test('T2-F17-03: /preview/apex-vitality-supplements fits 390x844 mobile viewport cleanly', async ({ page }) => {
      const collector = attachRuntimeErrorCollector(page);
      await gotoClientPreview(page, 'apex-vitality-supplements');
      await expect(page.getByTestId('kpi-bar')).toBeVisible();
      await assertNoHorizontalOverflow(page, 'T2-F17-03');
      collector.assertZeroCriticalErrors('T2-F17-03');
    });
  });

  test('T2-F17-04: /preview/apex-vitality-supplements renders on 1440x900 with zero console/page/5xx errors', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoClientPreview(page, 'apex-vitality-supplements');
    await expect(page.getByTestId('kpi-bar')).toBeVisible();
    await expect(page.getByTestId('payoff-matrix')).toBeVisible();
    collector.assertZeroCriticalErrors('T2-F17-04');
  });

  test('T2-F17-05: Cold direct load of /preview/pawpure-pet-nutrition hydrates independently', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const collector = attachRuntimeErrorCollector(page);
    try {
      await gotoClientPreview(page, 'pawpure-pet-nutrition');
      await expect(page.getByTestId('kpi-bar')).toBeVisible();
      const bodyText = await page.locator('body').innerText();
      expect(bodyText).toMatch(/pawpure/i);
      collector.assertZeroCriticalErrors('T2-F17-05');
    } finally {
      await context.close();
    }
  });

  // =========================================================================
  // F18 Boundaries: E2E Persistence & Local Runnability
  // =========================================================================
  test('T2-F18-01: Malformed JSON body sent to PATCH /api/skus/{id} returns 400/422 (never 500)', async ({ request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('apex-vitality-supplements');
    const res = await api.sendRawRequest('PATCH', `/api/skus/${ws.skus[0].id}`, '{malformed_json');
    expect([400, 422]).toContain(res.status());
  });

  test.describe('T2-F18-02 Mobile War-Room Overflow', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test('T2-F18-02: Main War-Room at 390x844 has zero horizontal page overflow', async ({ page }) => {
      const collector = attachRuntimeErrorCollector(page);
      await gotoWarRoom(page);
      await assertNoHorizontalOverflow(page, 'T2-F18-02');
      collector.assertZeroCriticalErrors('T2-F18-02');
    });
  });

  test('T2-F18-03: Main War-Room at 1440x900 has zero horizontal page overflow', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    await assertNoHorizontalOverflow(page, 'T2-F18-03');
    collector.assertZeroCriticalErrors('T2-F18-03');
  });

  test('T2-F18-04: Reloading / twice after mutations preserves identical persisted DB state', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await createIsolatedWorkspace(api, { tag: 'T2-F18-04' });
    await api.patchSku(ws.skus[0].id, { cogs: 22.0 });

    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    await switchWorkspace(page, ws.workspace.slug);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await switchWorkspace(page, ws.workspace.slug);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await switchWorkspace(page, ws.workspace.slug);

    const val = await page.getByTestId(`cogs-input-${ws.skus[0].sku}`).inputValue();
    expect(Number(val)).toBeCloseTo(22.0, 1);
    collector.assertZeroCriticalErrors('T2-F18-04');
  });

  test('T2-F18-05: Backend CORS allows requests from http://127.0.0.1:3000 origin', async ({ request }) => {
    const baseUrl = new EquilibraApiClient(request).baseUrl;
    const res = await request.get(`${baseUrl}/api/health`, {
      headers: { Origin: 'http://127.0.0.1:3000' },
    });
    expect(res.status()).toBe(200);
    const allowOrigin = res.headers()['access-control-allow-origin'];
    expect(allowOrigin).toBeTruthy();
    expect(['*', 'http://127.0.0.1:3000']).toContain(allowOrigin);

    const preflight = await request.fetch(`${baseUrl}/api/health`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://127.0.0.1:3000',
        'Access-Control-Request-Method': 'GET',
      },
    });
    expect([200, 204]).toContain(preflight.status());
    const preflightAllowOrigin = preflight.headers()['access-control-allow-origin'];
    expect(preflightAllowOrigin).toBeTruthy();
    expect(['*', 'http://127.0.0.1:3000']).toContain(preflightAllowOrigin);
  });

  // =========================================================================
  // F19 Boundaries: Explicit MVP Exclusions & Zero Dead UI
  // =========================================================================
  test('T2-F19-01: Deep DOM scan confirms zero fake auth/billing/Shopify-Admin write-back controls', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    for (const url of ['/', '/preview/apex-vitality-supplements']) {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      const excludedControls = page.locator(
        'button, a, input[type="submit"]'
      ).filter({
        hasText: /\b(sign in|log in|forgot password|credit card|stripe|checkout|push to shopify|shopify admin|connect shopify)\b/i,
      });
      await expect(excludedControls).toHaveCount(0);
    }
    collector.assertZeroCriticalErrors('T2-F19-01');
  });

  test('T2-F19-02: Interactive buttons on /preview/[slug] are valid navigation/export controls (no dead UI)', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoClientPreview(page, 'apex-vitality-supplements');
    const btns = page.locator('button:visible');
    const count = await btns.count();
    for (let i = 0; i < count; i++) {
      await expect(btns.nth(i)).not.toHaveText(/coming soon|todo|placeholder/i);
    }
    collector.assertZeroCriticalErrors('T2-F19-02');
  });

  test('T2-F19-03: Zero broken images (naturalWidth === 0) across / and /preview/[slug]', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    for (const url of ['/', '/preview/apex-vitality-supplements']) {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      const brokenImgs = await page.locator('img').evaluateAll((imgs) =>
        imgs.filter((img) => !(img as HTMLImageElement).complete || (img as HTMLImageElement).naturalWidth === 0).length
      );
      expect(brokenImgs).toBe(0);
    }
    collector.assertZeroCriticalErrors('T2-F19-03');
  });

  test('T2-F19-04: Opening and closing onboarding-modal restores page interactivity cleanly', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    await page.getByTestId('new-workspace-btn').click();
    const modal = page.getByTestId('onboarding-modal');
    await expect(modal).toBeVisible();
    await page.keyboard.press('Escape');
    const closeBtn = modal.getByRole('button', { name: /close|cancel|×/i }).first();
    if ((await modal.isVisible()) && (await closeBtn.count()) > 0) {
      await closeBtn.click();
    }
    await expect(modal).toBeHidden();
    await expect(page.getByTestId('workspace-switcher')).toBeEnabled();
    collector.assertZeroCriticalErrors('T2-F19-04');
  });

  test('T2-F19-05: Full navigation round-trip / -> /preview/apex-vitality-supplements -> / has zero console/404 asset errors', async ({ page }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    await page.getByTestId('client-preview-link').click();
    await expect(page).toHaveURL(/\/preview\/apex-vitality-supplements/);
    await expect(page.getByTestId('kpi-bar')).toBeVisible();
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('kpi-bar')).toBeVisible();
    expect(collector.failedRequests.filter((r) => r.status === 404)).toEqual([]);
    collector.assertZeroCriticalErrors('T2-F19-05');
  });
});
