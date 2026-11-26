import { expect, test } from '@playwright/test';
import { createIsolatedWorkspace, EquilibraApiClient } from '../helpers/api_client';
import { assertNoHorizontalOverflow, attachRuntimeErrorCollector } from '../helpers/assertions';
import { gotoClientPreview, gotoWarRoom, switchWorkspace } from '../helpers/ui_helpers';

test.describe('Tier 5: Adversarial Regression & Edge-Case Hardening', () => {
  test('T5-GAP02: OnboardingModal Quick-Start Template preserves bundle_cost & bundle_perceived_value', async ({
    page,
    request,
  }) => {
    const collector = attachRuntimeErrorCollector(page);
    const api = new EquilibraApiClient(request);
    await gotoWarRoom(page);

    await page.getByTestId('new-workspace-btn').click();
    const modal = page.getByTestId('onboarding-modal');
    await expect(modal).toBeVisible();

    await modal.getByRole('button', { name: /Load Sample Template/i }).click();
    const uniqueBrand = `T5 Template Brand ${Date.now()}`;
    await modal.locator('#onboard-brand-name').fill(uniqueBrand);

    const createResPromise = page.waitForResponse(
      (res) => res.url().includes('/api/workspaces') && res.request().method() === 'POST',
      { timeout: 30_000 }
    );
    await modal.getByRole('button', { name: /Create War-Room & Simulate/i }).click();
    const createRes = await createResPromise;
    expect(createRes.status()).toBe(201);
    const created = await createRes.json();

    await expect(modal).toBeHidden({ timeout: 10_000 });

    // Verify persisted DB values on VNL-CREA-300
    const detail = await api.getWorkspace(created.workspace.slug);
    const creaSku = detail.skus.find((s) => s.sku === 'VNL-CREA-300');
    expect(creaSku).toBeDefined();
    expect(creaSku!.bundle_cost).toBeCloseTo(2.2, 2);
    expect(creaSku!.bundle_perceived_value).toBeCloseTo(9.5, 2);

    // Verify WhyBehindMove renders actual Cost ($2.20) & Perceived Value ($9.50), not $0.00
    await expect(page.getByText(/Cost:\s*\$2\.20/)).toBeVisible();
    await expect(page.getByText(/Perceived Value:\s*\$9\.50/)).toBeVisible();

    collector.assertZeroCriticalErrors('T5-GAP02 Quick-Start Template bundle preservation');
  });

  test('T5-GAP03: OnboardingModal Bulk Paste parses RFC-4180 quoted CSV (with BOM & aliases) and {"items": [...]} JSON', async ({
    page,
    request,
  }) => {
    const collector = attachRuntimeErrorCollector(page);
    const api = new EquilibraApiClient(request);
    await gotoWarRoom(page);

    await page.getByTestId('new-workspace-btn').click();
    const modal = page.getByTestId('onboarding-modal');
    await expect(modal).toBeVisible();

    // 1) Paste RFC-4180 CSV with UTF-8 BOM, aliased headers, quoted commas, and escaped "" quotes
    await modal.getByRole('button', { name: /Paste CSV \/ JSON/i }).click();
    const csvTextarea = modal.locator('textarea');
    const bomCsv =
      '\uFEFFsku_code,product_title,unit_price,unit_cost,margin_floor,bundle_name,bundle_cost,bundle_value\n' +
      'Q-1,"Creatine, ""Pure"" Edition",42.00,12.00,0.375,"Travel Scoop",2.50,11.00';
    await csvTextarea.fill(bomCsv);
    await modal.getByRole('button', { name: /Populate SKU Rows/i }).click();

    await expect(modal.locator('#onboard-sku-code-0')).toHaveValue('Q-1');
    await expect(modal.locator('#onboard-sku-title-0')).toHaveValue('Creatine, "Pure" Edition');
    await expect(modal.locator('#onboard-sku-price-0')).toHaveValue('42.00');
    await expect(modal.locator('#onboard-sku-cogs-0')).toHaveValue('12.00');
    await expect(modal.locator('#onboard-sku-floor-0')).toHaveValue('37.5');

    // 2) Paste JSON wrapped in {"items": [...]} including bundle_cost & bundle_perceived_value
    await modal.getByRole('button', { name: /Paste CSV \/ JSON/i }).click();
    const wrappedJson = JSON.stringify({
      items: [
        {
          sku: 'OBJ-1',
          title: 'Wrapped Bundle Item',
          price: 55,
          cogs: 18,
          min_margin_floor: 0.4,
          bundle_name: 'Gift Travel Pack',
          bundle_cost: 3.25,
          bundle_perceived_value: 12.5,
        },
      ],
    });
    await modal.locator('textarea').fill(wrappedJson);
    await modal.getByRole('button', { name: /Populate SKU Rows/i }).click();

    await expect(modal.locator('#onboard-sku-code-0')).toHaveValue('OBJ-1');
    await expect(modal.locator('#onboard-sku-title-0')).toHaveValue('Wrapped Bundle Item');
    await expect(modal.locator('#onboard-sku-price-0')).toHaveValue('55');
    await expect(modal.locator('#onboard-sku-cogs-0')).toHaveValue('18');
    await expect(modal.locator('#onboard-sku-floor-0')).toHaveValue('40');

    const uniqueBrand = `T5 Wrapped JSON ${Date.now()}`;
    await modal.locator('#onboard-brand-name').fill(uniqueBrand);

    const createResPromise = page.waitForResponse(
      (res) => res.url().includes('/api/workspaces') && res.request().method() === 'POST',
      { timeout: 30_000 }
    );
    await modal.getByRole('button', { name: /Create War-Room & Simulate/i }).click();
    const createRes = await createResPromise;
    expect(createRes.status()).toBe(201);
    const created = await createRes.json();

    const detail = await api.getWorkspace(created.workspace.slug);
    expect(detail.skus).toHaveLength(1);
    expect(detail.skus[0].sku).toBe('OBJ-1');
    expect(detail.skus[0].bundle_cost).toBeCloseTo(3.25, 2);
    expect(detail.skus[0].bundle_perceived_value).toBeCloseTo(12.5, 2);
    expect(detail.skus[0].min_margin_floor).toBeCloseTo(0.4, 4);

    collector.assertZeroCriticalErrors('T5-GAP03 RFC-4180 CSV & JSON wrapper parsing');
  });

  test('T5-GAP04: Rejects empty COGS/floor/price coercion and preserves fractional 37.5% floor', async ({
    page,
    request,
  }) => {
    const collector = attachRuntimeErrorCollector(page);
    const api = new EquilibraApiClient(request);

    const ws = await createIsolatedWorkspace(api, {
      tag: 'T5-GAP04',
      skus: [
        {
          sku: 'FRAC-1',
          title: 'Fractional Floor Serum',
          price: 50.0,
          cogs: 15.0,
          min_margin_floor: 0.375,
        },
      ],
    });

    await gotoWarRoom(page);
    await switchWorkspace(page, ws.workspace.slug);

    const cogsInput = page.getByTestId('cogs-input-FRAC-1');
    const floorInput = page.getByTestId('floor-input-FRAC-1');
    const saveBtn = page.getByTestId('save-calibration-FRAC-1');

    // Fractional floor 0.375 must display as "37.5", not truncated to "38"
    await expect(floorInput).toHaveValue('37.5');

    // Clearing COGS to "" must show inline validation error and NOT PATCH cogs=0 to DB
    let patchFired = false;
    const onRequest = (req: { url: () => string; method: () => string }) => {
      if (req.url().includes('/api/skus/') && req.method() === 'PATCH') {
        patchFired = true;
      }
    };
    page.on('request', onRequest);
    await cogsInput.fill('');
    await saveBtn.click();
    await expect(page.getByTestId('sku-row-FRAC-1')).toContainText(/COGS cannot be empty/i);
    expect(patchFired).toBe(false);
    page.off('request', onRequest);

    const afterEmptyAttempt = await api.getWorkspace(ws.workspace.slug);
    expect(afterEmptyAttempt.skus[0].cogs).toBeCloseTo(15.0, 2);

    // Editing only COGS to 16.00 and saving must preserve fractional min_margin_floor 0.375
    await cogsInput.fill('16.00');
    const patchPromise = page.waitForResponse(
      (res) => res.url().includes('/api/skus/') && res.request().method() === 'PATCH',
      { timeout: 15_000 }
    );
    await saveBtn.click();
    const patchRes = await patchPromise;
    expect(patchRes.status()).toBe(200);

    const afterSave = await api.getWorkspace(ws.workspace.slug);
    expect(afterSave.skus[0].cogs).toBeCloseTo(16.0, 2);
    expect(afterSave.skus[0].min_margin_floor).toBeCloseTo(0.375, 4);

    // OnboardingModal must also reject empty COGS instead of coercing "" -> 0
    await page.getByTestId('new-workspace-btn').click();
    const modal = page.getByTestId('onboarding-modal');
    await expect(modal).toBeVisible();
    await modal.locator('#onboard-brand-name').fill('T5 Empty Input Guard');
    await modal.locator('#onboard-sku-title-0').fill('Empty Guard SKU');
    await modal.locator('#onboard-sku-cogs-0').fill('');
    await modal.getByRole('button', { name: /Create War-Room & Simulate/i }).click();
    await expect(modal).toContainText(/COGS is required/i);
    await modal.getByRole('button', { name: /Close modal/i }).click();

    collector.assertZeroCriticalErrors('T5-GAP04 empty input & fractional floor');
  });

  test('T5-GAP08: Empty workspace (0 SKUs, 0 rivals) & extreme-length SKU/title render cleanly at 390x844 mobile on / and /preview/[slug]', async ({
    page,
    request,
  }) => {
    const collector = attachRuntimeErrorCollector(page);
    const api = new EquilibraApiClient(request);

    const emptyWs = await createIsolatedWorkspace(api, {
      tag: 'T5-EMPTY',
      skus: [],
      rivals: [],
    });

    const longSkuCode = 'LONG-' + 'X'.repeat(95);
    const longTitle = 'UltraLongContinuousD2CProductTitleWithoutSpaces' + 'Z'.repeat(160);
    const longWs = await createIsolatedWorkspace(api, {
      tag: 'T5-LONG',
      skus: [
        {
          sku: longSkuCode,
          title: longTitle,
          variant_title: 'Mega Pack ' + 'V'.repeat(60),
          price: 89.0,
          cogs: 24.0,
          min_margin_floor: 0.35,
        },
      ],
      rivals: [],
    });

    await page.setViewportSize({ width: 390, height: 844 });

    // 1. Empty workspace on / and /preview/[slug]
    await gotoWarRoom(page);
    await switchWorkspace(page, emptyWs.workspace.slug);
    await expect(page.getByText(/No SKUs in this workspace yet/i)).toBeVisible();
    await assertNoHorizontalOverflow(page, 'mobile-390x844-empty-war-room');

    await gotoClientPreview(page, emptyWs.workspace.slug);
    await expect(page.getByTestId('kpi-bar')).toBeVisible({ timeout: 15_000 });
    await assertNoHorizontalOverflow(page, 'mobile-390x844-empty-preview');

    // 2. Extreme-length SKU/title on / and /preview/[slug]
    await gotoWarRoom(page);
    await switchWorkspace(page, longWs.workspace.slug);
    await expect(page.getByTestId(`sku-row-${longSkuCode}`)).toBeVisible();
    await assertNoHorizontalOverflow(page, 'mobile-390x844-long-war-room');

    await gotoClientPreview(page, longWs.workspace.slug);
    await expect(page.getByTestId('kpi-bar')).toBeVisible({ timeout: 15_000 });
    await assertNoHorizontalOverflow(page, 'mobile-390x844-long-preview');

    collector.assertZeroCriticalErrors('T5-GAP08 mobile empty & extreme-length views');
  });

  test('T5-GAP09: Non-HTTP rival store_url syncs safely (no 500) and renders plain text without unsafe link href', async ({
    page,
    request,
  }) => {
    const collector = attachRuntimeErrorCollector(page);
    const api = new EquilibraApiClient(request);

    const createRes = await api.createWorkspaceRaw({
      name: `T5 SafeLink ${Date.now()}`,
      vertical: 'Accessories',
      skus: [
        {
          sku: 'SAFELINK-1',
          title: 'Safe Link Test Product',
          price: 40.0,
          cogs: 12.0,
          min_margin_floor: 0.35,
        },
      ],
      rivals: [
        {
          name: 'Unsafe Scheme Rival',
          store_url: 'javascript:alert(1)',
          profile_type: 'tit_for_tat',
        },
        {
          name: 'Bad Port Rival',
          store_url: 'shop.com:badport',
          profile_type: 'steady_premium',
        },
      ],
    });
    expect(createRes.status()).toBe(201);
    const created = await createRes.json();

    const syncRes = await api.syncRivalsRaw(created.workspace.id, {});
    expect(syncRes.status()).toBe(200);
    const syncBody = await syncRes.json();
    expect(syncBody.sync_diagnostics).toHaveLength(2);
    for (const d of syncBody.sync_diagnostics) {
      expect(d.status).toBe('error');
    }

    await gotoWarRoom(page);
    await switchWorkspace(page, created.workspace.slug);

    const watchlist = page.getByLabel('Rival Watchlist');
    await expect(watchlist).toContainText('Unsafe Scheme Rival');
    await expect(watchlist).toContainText('javascript:alert(1)');
    await expect(watchlist).toContainText('shop.com:badport');

    // Non-http(s) rival store_url must NOT be rendered as an <a href=...> link
    await expect(watchlist.locator('a[href^="javascript:"]')).toHaveCount(0);
    await expect(watchlist.locator('a', { hasText: 'shop.com:badport' })).toHaveCount(0);

    collector.assertZeroCriticalErrors('T5-GAP09 non-http rival URL safety');
  });

  test('T5-GAP10: Seeded RC-ESPRESSO-2LB displays consistent $26.62 Profit Guard floor across SkuTable and WhyBehindMove', async ({
    page,
  }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);
    await switchWorkspace(page, 'roastcraft-coffee-co');

    const espressoRow = page.getByTestId('sku-row-RC-ESPRESSO-2LB');
    await expect(espressoRow).toBeVisible();
    await espressoRow.click();

    await expect(espressoRow).toContainText('$26.62');
    const whyRegion = page
      .locator('div.rounded-xl', { hasText: 'Clear Why-Behind-Move & Profit Guard' })
      .first();
    await expect(whyRegion).toContainText('$26.62');
    await expect(whyRegion).not.toContainText('$26.61');

    collector.assertZeroCriticalErrors('T5-GAP10 seeded cent-ceiling UI consistency');
  });

  test('T5-GAP11: OnboardingModal close-during-submit and immediate reopen resets cleanly and cannot be hijacked by abandoned request', async ({
    page,
  }) => {
    const collector = attachRuntimeErrorCollector(page);
    await gotoWarRoom(page);

    let resolveDeferredPost!: () => void;
    const deferredPost = new Promise<void>((resolve) => {
      resolveDeferredPost = resolve;
    });
    let interceptedPostCount = 0;

    await page.route('**/api/workspaces', async (route) => {
      if (route.request().method() === 'POST') {
        interceptedPostCount += 1;
        if (interceptedPostCount === 1) {
          await deferredPost;
        }
      }
      await route.continue();
    });

    // 1. Open OnboardingModal, enter a brand name, and submit while POST is held in-flight
    await page.getByTestId('new-workspace-btn').click();
    const modal = page.getByTestId('onboarding-modal');
    await expect(modal).toBeVisible();

    const abandonedBrand = `Abandoned Race Brand ${Date.now()}`;
    await modal.locator('#onboard-brand-name').fill(abandonedBrand);
    await modal.locator('#onboard-sku-title-0').fill('Race Test SKU');
    await modal.getByRole('button', { name: /Create War-Room & Simulate/i }).click();

    // Verify submit entered in-flight state
    const submitBtn = modal.getByRole('button', {
      name: /Syncing Rivals|Create War-Room & Simulate/i,
    });
    await expect(submitBtn).toBeDisabled();

    // 2. Close modal mid-flight and immediately reopen it
    await modal.getByRole('button', { name: /Close modal/i }).click();
    await expect(modal).toBeHidden();

    await page.getByTestId('new-workspace-btn').click();
    await expect(modal).toBeVisible();

    // Reopened modal must have clean empty brand name and enabled submit button
    await expect(modal.locator('#onboard-brand-name')).toHaveValue('');
    await expect(modal.getByRole('button', { name: /Create War-Room & Simulate/i })).toBeEnabled();

    // 3. Release the abandoned POST response and confirm it does NOT close or hijack the reopened modal
    resolveDeferredPost();
    await page.waitForTimeout(400);
    await expect(modal).toBeVisible();
    await expect(modal.locator('#onboard-brand-name')).toHaveValue('');

    await modal.getByRole('button', { name: /Close modal/i }).click();
    await page.unroute('**/api/workspaces');

    collector.assertZeroCriticalErrors('T5-GAP11 OnboardingModal close-during-submit reopen race');
  });
});
