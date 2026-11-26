import { expect, Locator, Page } from '@playwright/test';

export async function gotoWarRoom(page: Page): Promise<void> {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('kpi-bar')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('workspace-switcher')).toBeVisible({ timeout: 15_000 });
}

export async function gotoClientPreview(page: Page, slug: string): Promise<void> {
  await page.goto(`/preview/${encodeURIComponent(slug)}`, { waitUntil: 'domcontentloaded' });
}

export async function switchWorkspace(page: Page, slugOrName: string): Promise<void> {
  const switcher = page.getByTestId('workspace-switcher');
  await expect(switcher).toBeVisible();
  const tagName = await switcher.evaluate((el) => el.tagName.toLowerCase());

  if (tagName === 'select') {
    const options = await switcher.locator('option').evaluateAll((opts) =>
      opts.map((o) => ({
        value: (o as HTMLOptionElement).value,
        text: (o.textContent || '').trim(),
      }))
    );
    const match = options.find(
      (o) =>
        o.value === slugOrName ||
        o.value.toLowerCase().includes(slugOrName.toLowerCase()) ||
        o.text.toLowerCase().includes(slugOrName.toLowerCase())
    );
    if (!match) {
      throw new Error(
        `Workspace option "${slugOrName}" not found in select options: ${JSON.stringify(options)}`
      );
    }
    await switcher.selectOption(match.value);
  } else {
    await switcher.click();
    const item = page
      .getByRole('option', { name: new RegExp(slugOrName, 'i') })
      .or(page.getByRole('menuitem', { name: new RegExp(slugOrName, 'i') }))
      .or(page.getByText(new RegExp(slugOrName, 'i')).first());
    await item.first().click();
  }
}

export async function setWhatIfSliderPercent(page: Page, targetPercentAbsOrSigned: number): Promise<void> {
  const slider = page.getByTestId('what-if-slider');
  await expect(slider).toBeVisible();

  const meta = await slider.evaluate((el) => {
    const input = el as HTMLInputElement;
    return {
      tag: el.tagName.toLowerCase(),
      min: Number(input.min ?? el.getAttribute('aria-valuemin') ?? '-40'),
      max: Number(input.max ?? el.getAttribute('aria-valuemax') ?? '0'),
      value: Number(input.value ?? el.getAttribute('aria-valuenow') ?? '0'),
    };
  });

  // Support both signed (-40..0) and positive magnitude (0..40) slider conventions
  const absVal = Math.abs(targetPercentAbsOrSigned);
  const desiredVal = meta.min < 0 ? -absVal : absVal;
  const clamped = Math.max(meta.min, Math.min(meta.max, desiredVal));

  if (meta.tag === 'input') {
    await slider.evaluate((el, val) => {
      const input = el as HTMLInputElement;
      const nativeSetter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value'
      )?.set;
      if (nativeSetter) {
        nativeSetter.call(input, String(val));
      } else {
        input.value = String(val);
      }
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, clamped);
  } else {
    await slider.fill(String(clamped));
  }
}

export async function getSvgPathSignature(container: Locator): Promise<string[]> {
  return container.locator('svg path').evaluateAll((paths) =>
    paths.map((p) => p.getAttribute('d') || '').filter((d) => d.length > 0)
  );
}

export async function calibrateSkuCogsInUi(
  page: Page,
  skuCode: string,
  newCogs: number
): Promise<void> {
  const input = page.getByTestId(`cogs-input-${skuCode}`);
  await expect(input).toBeVisible();
  await input.fill(String(newCogs));
  const saveBtn = page.getByTestId(`save-calibration-${skuCode}`);
  await expect(saveBtn).toBeVisible();
  const patchPromise = page.waitForResponse(
    (res) => res.url().includes('/api/skus/') && res.request().method() === 'PATCH',
    { timeout: 15_000 }
  );
  await saveBtn.click();
  await patchPromise;
}

export async function approveSkuInUi(page: Page, skuCode: string): Promise<void> {
  const btn = page.getByTestId(`approve-sku-${skuCode}`);
  await expect(btn).toBeVisible();
  const approvePromise = page.waitForResponse(
    (res) => res.url().includes('/approve') && res.request().method() === 'POST',
    { timeout: 15_000 }
  );
  await btn.click();
  const res = await approvePromise;
  expect(res.ok()).toBe(true);
}

export async function fillOnboardingModalAndSubmit(
  page: Page,
  params: {
    brandName: string;
    vertical?: string;
    skuCode: string;
    skuTitle: string;
    price: number;
    cogs: number;
    floor?: number;
    rivalName?: string;
    rivalUrl?: string;
    rivals?: Array<{ name: string; url: string }>;
  }
): Promise<void> {
  const modal = page.getByTestId('onboarding-modal');
  await expect(modal).toBeVisible();

  const nameInput = modal
    .getByLabel(/brand name|workspace name|company/i)
    .or(modal.locator('input[name*="name" i], input[placeholder*="brand" i], input[placeholder*="workspace" i]'))
    .first();
  await nameInput.fill(params.brandName);

  if (params.vertical) {
    const verticalControl = modal
      .getByLabel(/vertical|category|industry/i)
      .or(modal.locator('select[name*="vertical" i], input[name*="vertical" i]'))
      .first();
    if ((await verticalControl.count()) > 0) {
      const tag = await verticalControl.evaluate((el) => el.tagName.toLowerCase());
      if (tag === 'select') {
        await verticalControl.selectOption({ label: params.vertical }).catch(async () => {
          await verticalControl.selectOption(params.vertical!);
        });
      } else {
        await verticalControl.fill(params.vertical);
      }
    }
  }

  // Fill SKU fields if exposed as individual inputs inside onboarding modal
  const skuCodeInput = modal
    .getByLabel(/^sku$|sku code/i)
    .or(modal.locator('input[name*="sku" i], input[placeholder*="sku" i]'))
    .first();
  if ((await skuCodeInput.count()) > 0) {
    await skuCodeInput.fill(params.skuCode);
  }

  const skuTitleInput = modal
    .getByLabel(/product title|sku title|item title/i)
    .or(modal.locator('input[name*="title" i], input[placeholder*="product" i]'))
    .first();
  if ((await skuTitleInput.count()) > 0) {
    await skuTitleInput.fill(params.skuTitle);
  }

  const priceInput = modal
    .getByLabel(/price/i)
    .or(modal.locator('input[name*="price" i]'))
    .first();
  if ((await priceInput.count()) > 0) {
    await priceInput.fill(String(params.price));
  }

  const cogsInput = modal
    .getByLabel(/cogs|cost/i)
    .or(modal.locator('input[name*="cogs" i]'))
    .first();
  if ((await cogsInput.count()) > 0) {
    await cogsInput.fill(String(params.cogs));
  }

  const floorInput = modal
    .getByLabel(/floor|margin/i)
    .or(modal.locator('input[name*="floor" i], input[name*="margin" i]'))
    .first();
  if ((await floorInput.count()) > 0 && params.floor !== undefined) {
    await floorInput.fill(String(params.floor));
  }

  const rivalList =
    params.rivals ??
    (params.rivalUrl
      ? [{ name: params.rivalName ?? 'Rival 1', url: params.rivalUrl }]
      : []);

  if (rivalList.length > 0) {
    const rivalUrlsTextarea = modal.locator('textarea[name*="rival" i], textarea[placeholder*="http" i]').first();
    if ((await rivalUrlsTextarea.count()) > 0) {
      await rivalUrlsTextarea.fill(rivalList.map((r) => r.url).join('\n'));
    } else {
      const addRivalBtn = modal.getByRole('button', { name: /add rival|add competitor|\+ rival/i }).first();
      for (let i = 0; i < rivalList.length; i++) {
        const rival = rivalList[i];
        const urlInputs = modal
          .getByLabel(/rival url|shopify url|store url/i)
          .or(modal.locator('input[name*="url" i], input[placeholder*="http" i], input[placeholder*="shopify" i]'));
        if (i > 0 && (await urlInputs.count()) <= i && (await addRivalBtn.count()) > 0) {
          await addRivalBtn.click();
        }
        const nameInputs = modal
          .getByLabel(/rival name|competitor name/i)
          .or(modal.locator('input[name*="rival" i][name*="name" i], input[placeholder*="rival" i]'));
        if ((await nameInputs.count()) > i) {
          await nameInputs.nth(i).fill(rival.name);
        }
        if ((await urlInputs.count()) > i) {
          await urlInputs.nth(i).fill(rival.url);
        }
      }
    }
  }

  const submitBtn = modal
    .getByRole('button', { name: /create|launch|save|start|submit|onboard/i })
    .first();
  await expect(submitBtn).toBeEnabled();
  await submitBtn.click();
}
