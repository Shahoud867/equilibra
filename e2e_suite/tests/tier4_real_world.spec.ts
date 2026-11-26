import * as fs from 'fs';
import { expect, test } from '@playwright/test';
import { buildPromoFeed } from '../fixtures/shopify_feeds';
import {
  createIsolatedWorkspace,
  EquilibraApiClient,
  extractColumnProfit,
  getPayoffColumn,
  getRivalOffers,
  getSim,
  restoreSku,
  SEEDED_SLUGS,
  snapshotSku,
  UI_BASE_URL,
} from '../helpers/api_client';
import {
  assertNoHorizontalOverflow,
  attachRuntimeErrorCollector,
  parseCurrencyNumber,
} from '../helpers/assertions';
import { findColumnValue, parseCsv } from '../helpers/csv_parser';
import { startMockShopifyServer } from '../helpers/mock_shopify_server';
import {
  approveSkuInUi,
  calibrateSkuCogsInUi,
  fillOnboardingModalAndSubmit,
  gotoClientPreview,
  gotoWarRoom,
  setWhatIfSliderPercent,
  switchWorkspace,
} from '../helpers/ui_helpers';
import { SimulationOut } from '../helpers/types';

test.describe('Tier 4 — Real-World D2C Commercial Scenarios (10 Workflows)', () => {
  test('T4-01: Supplements War-Room (apex-vitality-supplements) flash promo defense, stockout lift, What-If -20%, approve & CSV export', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('apex-vitality-supplements');
    const targetSku = ws.skus.find((s) => s.approval_status === 'pending') ?? ws.skus[0];
    const snap = snapshotSku(targetSku);
    const collector = attachRuntimeErrorCollector(page);

    try {
      await gotoWarRoom(page);
      expect(ws.kpis.active_stockout_alerts_count).toBeGreaterThanOrEqual(1);

      await page.getByTestId(`sku-row-${targetSku.sku}`).click();
      const matrixBefore = await page.getByTestId('payoff-matrix').innerText();

      const wiPromise = page.waitForResponse((r) => r.url().includes('/what-if') && r.request().method() === 'POST');
      await setWhatIfSliderPercent(page, 20);
      const wiRes = await wiPromise;
      expect(wiRes.status()).toBe(200);
      const wiSim = (await wiRes.json()) as SimulationOut;
      expect(Math.abs(wiSim.what_if_discount_pct)).toBeCloseTo(20, 1);
      expect(wiSim.recommended_price).toBeGreaterThanOrEqual(targetSku.min_safe_price - 0.01);

      await expect(page.getByTestId('what-if-value')).toContainText('20%');
      await expect(page.getByTestId('payoff-matrix')).not.toHaveText(matrixBefore);

      const eqProfit = extractColumnProfit(getPayoffColumn(wiSim.payoff_matrix, 'agent_equilibrium'));
      const matchProfit = extractColumnProfit(getPayoffColumn(wiSim.payoff_matrix, 'match_discount'));
      expect(eqProfit).toBeGreaterThanOrEqual(matchProfit);

      const eqText = await page.getByTestId('payoff-equilibrium').innerText();
      const matchText = await page.getByTestId('payoff-match-discount').innerText();
      expect(eqText).toMatch(/\$\d+/);
      expect(matchText).toMatch(/\$\d+/);

      await approveSkuInUi(page, targetSku.sku);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.getByTestId(`sku-status-${targetSku.sku}`)).toContainText(/approved/i);

      const dlPromise = page.waitForEvent('download');
      await page.getByTestId('export-csv-btn').click();
      const dl = await dlPromise;
      const csvText = fs.readFileSync((await dl.path())!, 'utf-8');
      expect(parseCsv(csvText).records.length).toBeGreaterThanOrEqual(5);
      collector.assertZeroCriticalErrors('T4-01');
    } finally {
      await restoreSku(api, ws.workspace.id, snap);
    }
  });

  test('T4-02: Specialty Coffee (roastcraft-coffee-co) stops margin-killing promo war, calibrates COGS & exports JSON Playbook', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('roastcraft-coffee-co');
    const targetSku = ws.skus[0];
    const snap = snapshotSku(targetSku);
    const collector = attachRuntimeErrorCollector(page);

    try {
      await gotoWarRoom(page);
      await switchWorkspace(page, 'roastcraft-coffee-co');
      await expect(page.getByTestId(`sku-row-${targetSku.sku}`)).toBeVisible();

      const wiPromise = page.waitForResponse((r) => r.url().includes('/what-if') && r.request().method() === 'POST');
      await setWhatIfSliderPercent(page, 15);
      await wiPromise;

      const updatedCogs = Number((targetSku.cogs + 1.5).toFixed(2));
      await calibrateSkuCogsInUi(page, targetSku.sku, updatedCogs);
      await approveSkuInUi(page, targetSku.sku);

      const dlPromise = page.waitForEvent('download');
      await page.getByTestId('export-json-btn').click();
      const dl = await dlPromise;
      const jsonObj = JSON.parse(fs.readFileSync((await dl.path())!, 'utf-8'));
      const rows = jsonObj.skus ?? jsonObj.items ?? jsonObj.rows ?? [];
      expect(rows.length).toBeGreaterThanOrEqual(4);
      collector.assertZeroCriticalErrors('T4-02');
    } finally {
      await restoreSku(api, ws.workspace.id, snap);
    }
  });

  test('T4-03: Clean Skincare (luma-botanicals-skincare) luxury margin preservation and shareable client preview', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('luma-botanicals-skincare');
    const targetSku = ws.skus[0];
    const snap = snapshotSku(targetSku);
    const collector = attachRuntimeErrorCollector(page);

    try {
      for (const sku of ws.skus) {
        expect(getSim(sku).recommended_price).toBeGreaterThanOrEqual(sku.min_safe_price - 0.01);
      }

      await gotoWarRoom(page);
      await switchWorkspace(page, 'luma-botanicals-skincare');
      await approveSkuInUi(page, targetSku.sku);

      await page.getByTestId('client-preview-link').click();
      await expect(page).toHaveURL(/\/preview\/luma-botanicals-skincare/);
      await expect(page.getByTestId('kpi-bar')).toBeVisible();
      await expect(page.getByTestId('payoff-matrix')).toBeVisible();
      await assertNoHorizontalOverflow(page, 'T4-03 Preview');
      collector.assertZeroCriticalErrors('T4-03');
    } finally {
      await restoreSku(api, ws.workspace.id, snap);
    }
  });

  test('T4-04: Pet Care (pawpure-pet-nutrition) Tit-for-Tat equilibrium vs -15%/-30% shocks and approved-only Playbook', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const ws = await api.getWorkspace('pawpure-pet-nutrition');
    const targetSku = ws.skus[0];
    const snap = snapshotSku(targetSku);
    const collector = attachRuntimeErrorCollector(page);

    try {
      for (const shock of [-15, -30]) {
        const res = await api.whatIfSku(targetSku.id, { what_if_discount_pct: shock });
        const eq = extractColumnProfit(getPayoffColumn(res.payoff_matrix, 'agent_equilibrium'));
        const match = extractColumnProfit(getPayoffColumn(res.payoff_matrix, 'match_discount'));
        expect(eq).toBeGreaterThanOrEqual(match);
      }

      await gotoWarRoom(page);
      await switchWorkspace(page, 'pawpure-pet-nutrition');
      await approveSkuInUi(page, targetSku.sku);

      const { text } = await api.exportPlaybookCsv(ws.workspace.id, 'approved');
      const parsed = parseCsv(text);
      expect(parsed.records.some((r) => findColumnValue(r, ['sku']) === targetSku.sku)).toBe(true);
      collector.assertZeroCriticalErrors('T4-04');
    } finally {
      await restoreSku(api, ws.workspace.id, snap);
    }
  });

  test('T4-05: 60-second new agency client onboarding (Veloce Carry Goods - Accessories) end-to-end in < 60s', async ({ page, request }) => {
    const startMs = Date.now();
    const api = new EquilibraApiClient(request);
    const skuCode = `VEL-TOTE-${Date.now().toString().slice(-4)}`;
    const s1 = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'Veloce Commuter Tote', price: '110.00', compareAtPrice: '130.00' }),
    });
    const s2 = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'Veloce Commuter Tote', price: '125.00', compareAtPrice: null }),
    });
    const s3 = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'Veloce Commuter Tote', price: '132.00', compareAtPrice: null, available: false }),
    });
    const collector = attachRuntimeErrorCollector(page);

    try {
      await gotoWarRoom(page);
      await page.getByTestId('new-workspace-btn').click();
      const createPromise = page.waitForResponse(
        (res) => res.url().includes('/api/workspaces') && res.request().method() === 'POST'
      );
      await fillOnboardingModalAndSubmit(page, {
        brandName: `Veloce Carry Goods ${Date.now().toString().slice(-4)}`,
        vertical: 'Accessories',
        skuCode,
        skuTitle: 'Veloce Commuter Tote',
        price: 128,
        cogs: 38,
        floor: 0.45,
        rivals: [
          { name: 'Carry Rival 1', url: s1.baseUrl },
          { name: 'Carry Rival 2', url: s2.baseUrl },
          { name: 'Carry Rival 3', url: s3.baseUrl },
        ],
      });
      const res = await createPromise;
      expect([200, 201]).toContain(res.status());
      const created = await res.json();

      // Add extra SKUs via API to mirror full 3-SKU agency setup
      await api.importSkusJson(created.workspace.id, [
        { sku: `${skuCode}-SLING`, title: 'Veloce Crossbody Sling', price: 85.0, cogs: 26.0, min_margin_floor: 0.42 },
        { sku: `${skuCode}-WALLET`, title: 'Veloce RFID Cardholder', price: 48.0, cogs: 14.0, min_margin_floor: 0.45 },
      ]);

      await expect(page.getByTestId(`sku-row-${skuCode}`)).toBeVisible({ timeout: 15_000 });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await switchWorkspace(page, created.workspace.slug);
      await expect(page.getByTestId(`sku-row-${skuCode}`)).toBeVisible();
      expect(Date.now() - startMs).toBeLessThan(60_000);
      collector.assertZeroCriticalErrors('T4-05');
    } finally {
      await Promise.all([s1.close(), s2.close(), s3.close()]);
    }
  });

  test('T4-06: Pre-sales client showcase /preview/[slug] verified on desktop 1440x900 and mobile 390x844', async ({ browser, request }) => {
    const api = new EquilibraApiClient(request);
    const customWs = await createIsolatedWorkspace(api, { tag: 'T4-06-SHOWCASE' });

    const desktopCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });

    try {
      const dPage = await desktopCtx.newPage();
      const dCollector = attachRuntimeErrorCollector(dPage);
      await gotoClientPreview(dPage, 'apex-vitality-supplements');
      await expect(dPage.getByTestId('kpi-bar')).toBeVisible();
      await expect(dPage.getByTestId('convergence-chart')).toBeVisible();
      await expect(dPage.getByTestId('payoff-matrix')).toBeVisible();
      await assertNoHorizontalOverflow(dPage, 'T4-06 Desktop');
      dCollector.assertZeroCriticalErrors('T4-06 Desktop');

      const mPage = await mobileCtx.newPage();
      const mCollector = attachRuntimeErrorCollector(mPage);
      await gotoClientPreview(mPage, customWs.workspace.slug);
      await expect(mPage.getByTestId('kpi-bar')).toBeVisible();
      await expect(mPage.getByTestId('payoff-matrix')).toBeVisible();
      await assertNoHorizontalOverflow(mPage, 'T4-06 Mobile');
      mCollector.assertZeroCriticalErrors('T4-06 Mobile');
    } finally {
      await desktopCtx.close();
      await mobileCtx.close();
    }
  });

  test('T4-07: Live rival stockout cascade & continuous learning loop across 3 syncs in UI & Playbook', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'CASCADE-OOS-07';
    const server = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'Cascade Hydration', price: '40.00', compareAtPrice: null, available: true }),
    });
    const collector = attachRuntimeErrorCollector(page);

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T4-07',
        skus: [{ sku: skuCode, title: 'Cascade Hydration', price: 40.0, cogs: 12.0, min_margin_floor: 0.35 }],
        rivals: [{ name: 'Cascade Rival', store_url: server.baseUrl, profile_type: 'steady_premium' }],
      });

      await gotoWarRoom(page);
      await switchWorkspace(page, ws.workspace.slug);

      // Sync 1: normal
      await page.getByTestId('sync-rivals-btn').click();
      await expect(page.getByTestId('sync-diagnostics')).toBeVisible();

      // Sync 2: -15% promo cut
      server.setBehavior({
        type: 'json',
        body: buildPromoFeed({ sku: skuCode, title: 'Cascade Hydration', price: '34.00', compareAtPrice: '40.00', available: true }),
      });
      const sync2P = page.waitForResponse((r) => r.url().includes('/rivals/sync') && r.request().method() === 'POST');
      await page.getByTestId('sync-rivals-btn').click();
      await sync2P;

      // Sync 3: stockout
      server.setBehavior({
        type: 'json',
        body: buildPromoFeed({ sku: skuCode, title: 'Cascade Hydration', price: '34.00', compareAtPrice: '40.00', available: false }),
      });
      const sync3P = page.waitForResponse((r) => r.url().includes('/rivals/sync') && r.request().method() === 'POST');
      await page.getByTestId('sync-rivals-btn').click();
      await sync3P;

      const stockoutNum = parseCurrencyNumber(await page.getByTestId('kpi-stockout-alerts').innerText());
      expect(stockoutNum).toBeGreaterThanOrEqual(1);

      await approveSkuInUi(page, skuCode);
      const { text } = await api.exportPlaybookCsv(ws.workspace.id, 'approved');
      expect(text).toContain(skuCode);
      collector.assertZeroCriticalErrors('T4-07');
    } finally {
      await server.close();
    }
  });

  test('T4-08: Resilient live store sync under partial 429 + 403 Cloudflare WAF failures preserves healthy rival & cached UI', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const skuCode = 'RESILIENT-08';
    const healthyServer = await startMockShopifyServer({
      type: 'json',
      body: buildPromoFeed({ sku: skuCode, title: 'Resilient Greens', price: '44.00', compareAtPrice: '50.00' }),
    });
    const rateLimitServer = await startMockShopifyServer({
      type: 'raw',
      status: 429,
      contentType: 'text/plain',
      body: 'Rate Limit Exceeded',
      headers: { 'Retry-After': '0' },
    });
    const wafServer = await startMockShopifyServer({
      type: 'raw',
      status: 403,
      contentType: 'text/html',
      body: '<html><body>Cloudflare Ray ID blocked</body></html>',
    });
    const collector = attachRuntimeErrorCollector(page);

    try {
      const ws = await createIsolatedWorkspace(api, {
        tag: 'T4-08',
        skus: [{ sku: skuCode, title: 'Resilient Greens', price: 50.0, cogs: 15.0, min_margin_floor: 0.35 }],
        rivals: [
          { name: 'Healthy Store', store_url: healthyServer.baseUrl },
          { name: 'Rate Limited Store', store_url: rateLimitServer.baseUrl },
          { name: 'WAF Blocked Store', store_url: wafServer.baseUrl },
        ],
      });

      await gotoWarRoom(page);
      await switchWorkspace(page, ws.workspace.slug);
      const syncP = page.waitForResponse((r) => r.url().includes('/rivals/sync') && r.request().method() === 'POST');
      await page.getByTestId('sync-rivals-btn').click();
      const syncRes = await syncP;
      expect(syncRes.status()).toBe(200);

      await expect(page.getByTestId('sync-diagnostics')).toBeVisible();
      const refreshed = await api.getWorkspace(ws.workspace.id);
      expect(getRivalOffers(refreshed.skus[0]).length).toBeGreaterThanOrEqual(1);
      collector.assertZeroCriticalErrors('T4-08');
    } finally {
      await Promise.all([healthyServer.close(), rateLimitServer.close(), wafServer.close()]);
    }
  });

  test('T4-09: Commercial integrity & zero-dead-UI audit across /, /preview/[slug], and /preview/nonexistent', async ({ page, request }) => {
    const collector = attachRuntimeErrorCollector(page);

    for (const route of ['/', '/preview/apex-vitality-supplements']) {
      await page.goto(route, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('input[type="password"]')).toHaveCount(0);
      expect(await page.locator('script[src*="stripe.com"]').count()).toBe(0);

      const forbiddenButtons = page.locator('button, a').filter({
        hasText: /\b(sign in|log in|stripe|subscribe|add credit card|push to shopify|shopify admin|coming soon)\b/i,
      });
      await expect(forbiddenButtons).toHaveCount(0);

      const links = await page.locator('a[href]').evaluateAll((els) =>
        els.map((e) => e.getAttribute('href') || '')
      );
      for (const href of links) {
        expect(href.trim()).not.toBe('#');
        expect(href.trim()).not.toBe('');
        if (href.startsWith('/')) {
          const resp = await request.get(`${UI_BASE_URL}${href}`);
          expect(resp.status()).toBeLessThan(400);
        }
      }
      await assertNoHorizontalOverflow(page, `T4-09 ${route}`);
    }
    collector.assertZeroCriticalErrors('T4-09');

    await gotoClientPreview(page, 'nonexistent-commercial-audit');
    expect(await page.locator('body').innerText()).toMatch(/not found|404|missing/i);
  });

  test('T4-10: Agency multi-brand portfolio round-trip across all 4 seeded workspaces + new brand + reload persistence', async ({ page, request }) => {
    const api = new EquilibraApiClient(request);
    const collector = attachRuntimeErrorCollector(page);

    await gotoWarRoom(page);
    for (const slug of SEEDED_SLUGS) {
      const ws = await api.getWorkspace(slug);
      await switchWorkspace(page, slug);
      await expect(page.getByTestId(`sku-row-${ws.skus[0].sku}`)).toBeVisible();
    }

    const portfolioBrand = await createIsolatedWorkspace(api, {
      tag: 'T4-10-PORTFOLIO',
      skus: [{ sku: 'PORT-01', title: 'Portfolio Hero SKU', price: 62.0, cogs: 18.0, min_margin_floor: 0.4 }],
    });

    await page.reload({ waitUntil: 'domcontentloaded' });
    await switchWorkspace(page, portfolioBrand.workspace.slug);
    await calibrateSkuCogsInUi(page, 'PORT-01', 21.0);
    await approveSkuInUi(page, 'PORT-01');

    const { text: csvOut } = await api.exportPlaybookCsv(portfolioBrand.workspace.id, 'approved');
    expect(csvOut).toContain('PORT-01');
    const jsonOut = await api.exportPlaybookJson(portfolioBrand.workspace.id, 'approved');
    expect((jsonOut.skus ?? jsonOut.items ?? jsonOut.rows ?? []).length).toBe(1);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await switchWorkspace(page, portfolioBrand.workspace.slug);
    await expect(page.getByTestId('sku-status-PORT-01')).toContainText(/approved/i);
    collector.assertZeroCriticalErrors('T4-10');
  });
});
