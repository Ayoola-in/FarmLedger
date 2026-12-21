import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PAGES = ['/app', '/app/flocks', '/app/eggs', '/app/feed', '/app/health', '/app/finance', '/app/analytics', '/app/reports', '/app/assistant', '/app/calculator', '/app/settings'];

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  return errors;
}

// The first-visit tour would cover the screens these tests drive, so it is
// marked as seen up front; the tour has its own test below.
test.beforeEach(async ({ page }, info) => {
  if (!info.title.startsWith('first visit')) {
    await page.addInitScript(() => localStorage.setItem('farmledger-tour-done', '1'));
  }
});

test('first visit: the tour walks through every screen and can be replayed from Settings', async ({ page }) => {
  test.setTimeout(90_000); // fourteen screens, each scrolled into view
  const errors = watchErrors(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the demo farm' }).click();
  const tour = page.getByRole('dialog', { name: 'Welcome to Pullet' });
  await expect(tour).toBeVisible();
  await tour.getByRole('button', { name: 'Show me around' }).click();
  const titles: string[] = [];
  for (let i = 0; i < 20; i++) {
    const card = page.locator('.tour-card.in');
    await expect(card).toBeVisible();
    titles.push((await card.locator('h2').textContent()) ?? '');
    const next = card.getByRole('button', { name: /^(Next|Finish)$/ });
    const label = await next.textContent();
    await next.click();
    if (label === 'Finish') break;
  }
  expect(titles).toEqual(expect.arrayContaining(['Flocks', 'Egg records', 'Feed stock', 'Money in and out', 'Reports', 'You’re ready']));
  await expect(page.locator('.tour')).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.locator('.tour')).toHaveCount(0);
  await page.goto('/app/settings');
  await page.getByRole('button', { name: 'Take the tour' }).last().click();
  await expect(page.getByRole('dialog', { name: 'Welcome to Pullet' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.tour')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('first visit on a new farm: the tour fits an empty farm and never stalls', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = watchErrors(page);
  await page.goto('/onboarding');
  await page.getByLabel('Farm name').fill('Test Farm');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('dialog', { name: 'Welcome to Pullet' })).toBeVisible();
  const titles: string[] = [];
  for (let i = 0; i < 20; i++) {
    // Each step should be on screen promptly, not after waiting for content that doesn't exist.
    const card = page.locator('.tour-card.in');
    await expect(card).toBeVisible({ timeout: 1500 });
    const title = (await card.locator('h2').textContent()) ?? '';
    titles.push(title);
    if (title === 'Add your first flock') await expect(page.locator('.tour-spot')).not.toHaveClass(/none/);
    if (title === 'You’re ready') await expect(card).toContainText('first flock');
    const next = card.getByRole('button', { name: /^(Next|Finish|Show me around)$/ });
    const label = await next.textContent();
    await next.click();
    if (label === 'Finish') break;
  }
  expect(titles).toContain('Add your first flock');
  expect(titles).not.toContain('Log the daily work');
  expect(titles).not.toContain('Needs attention');
  await expect(page.locator('.tour')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('Back during a replayed tour ends it and stays where Back went', async ({ page }) => {
  await openDemo(page);
  await page.goto('/app/settings');
  await page.getByRole('button', { name: 'Take the tour' }).last().click();
  await page.getByRole('dialog', { name: 'Welcome to Pullet' }).getByRole('button', { name: 'Show me around' }).click();
  for (let i = 0; i < 12; i++) {
    const card = page.locator('.tour-card.in');
    if ((await card.locator('h2').textContent()) === 'Flocks') break;
    await card.getByRole('button', { name: 'Next' }).click();
  }
  await expect(page).toHaveURL(/\/app\/flocks$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/app\/settings$/);
  await expect(page.locator('.tour')).toHaveCount(0);
  await page.waitForTimeout(800);
  await expect(page).toHaveURL(/\/app\/settings$/);
  await expect(page.locator('.tour')).toHaveCount(0);
});

async function openDemo(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the demo farm' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /Good (morning|afternoon|evening)/ })).toBeVisible();
}

async function newFarm(page: Page, name = 'Test Farm') {
  await page.goto('/onboarding');
  await page.getByLabel('Farm name').fill(name);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Add your first flock' })).toBeVisible();
}

async function addFlock(page: Page, name: string, birds: string, cost: string) {
  await page.goto('/app/flocks');
  await page.getByRole('button', { name: 'Add flock' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Flock name').fill(name);
  await dialog.getByLabel('Birds received').fill(birds);
  await dialog.getByLabel('Total purchase cost').fill(cost);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
}

test('demo opens and every screen renders without errors', async ({ page }) => {
  const errors = watchErrors(page);
  await openDemo(page);
  for (const path of PAGES) {
    await page.goto(path);
    await expect(page.locator('h1').first()).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test('landing and every screen pass accessibility checks in both themes', async ({ page }) => {
  test.setTimeout(420_000);
  await page.goto('/');
  await expect(page.locator('h1').first()).toBeVisible();
  const landing = await new AxeBuilder({ page }).analyze();
  expect(landing.violations.map((v) => `landing: ${v.id}: ${v.nodes[0]?.target}`)).toEqual([]);
  await openDemo(page);
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => localStorage.setItem('farmledger-theme', t), theme);
    for (const path of PAGES) {
      await page.goto(path);
      await expect(page.locator('h1').first()).toBeVisible();
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.map((v) => `${theme} ${path}: ${v.id}: ${v.nodes[0]?.target} ${v.nodes[0]?.any[0]?.message ?? ''}`)).toEqual([]);
    }
  }
});

test('no screen scrolls sideways', async ({ page }) => {
  test.setTimeout(60_000);
  await openDemo(page);
  for (const path of PAGES) {
    await page.goto(path);
    await expect(page.locator('h1').first()).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, path).toBeLessThanOrEqual(0);
  }
});

test('new farm: costs, sales and credit add up correctly, and survive a reload', async ({ page }) => {
  await newFarm(page);
  await addFlock(page, 'Batch One', '100', '200,000');

  // Bird sale: the full amount is revenue and the bird count falls.
  await page.goto('/app/finance');
  await page.getByRole('button', { name: 'Record sale' }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('What was sold').selectOption('birds');
  await dialog.getByLabel('Flock').selectOption({ label: 'Batch One' });
  await dialog.getByLabel('Birds', { exact: true }).fill('10');
  await dialog.getByLabel('Total charged').fill('50000');
  await dialog.getByLabel('Payment').selectOption('part');
  await dialog.getByLabel('Amount paid now').fill('20000');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();

  const tile = (label: string) => page.locator('.tile', { hasText: label });
  await expect(tile('Total sales')).toContainText('50,000');
  await expect(tile('Total expenses')).toContainText('200,000');
  await expect(tile('Overall loss')).toContainText('150,000');
  await expect(tile('Owed by customers')).toContainText('30,000');

  // Can't sell more birds than remain.
  await page.getByRole('button', { name: 'Record sale' }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('What was sold').selectOption('birds');
  await dialog.getByLabel('Flock').selectOption({ label: 'Batch One' });
  await dialog.getByLabel('Birds', { exact: true }).fill('91');
  await dialog.getByLabel('Total charged').fill('1000');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText('Only 90 birds are alive')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();

  // A credit payment clears the balance.
  await page.getByRole('tab', { name: /Owed/ }).click();
  await page.getByRole('button', { name: 'Record payment' }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect(tile('Owed by customers')).toContainText('₦0');

  // Editing the flock's cost updates its one linked expense.
  await page.goto('/app/flocks');
  await page.getByRole('link', { name: /Batch One/ }).click();
  await expect(page.locator('.tile', { hasText: 'Birds alive' })).toContainText('90');
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Total purchase cost')).toHaveValue('200000');
  await dialog.getByLabel('Total purchase cost').fill('300000');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();

  await page.reload();
  await page.goto('/app/finance');
  await expect(tile('Total expenses')).toContainText('300,000');
  await expect(tile('Overall loss')).toContainText('250,000');
});

test('impossible egg counts are blocked, and valid ones update Today', async ({ page }) => {
  await newFarm(page);
  await addFlock(page, 'Batch One', '100', '');
  await page.goto('/app');
  await page.getByRole('button', { name: 'Log eggs' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Eggs collected').fill('5');
  await dialog.getByLabel('Broken').fill('9');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toContainText('can’t be more than');
  await dialog.getByLabel('Broken').fill('1');
  await dialog.getByLabel('Eggs collected').fill('64');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.tile', { hasText: 'Eggs today' })).toContainText('64');
  await expect(page.locator('.tile', { hasText: 'Eggs today' })).toContainText('2 crates, 4 eggs');

  // Every day so far adds up on the Eggs page.
  await page.goto('/app/eggs');
  await page.getByRole('button', { name: 'Log eggs' }).click();
  const date = dialog.getByLabel('Date');
  const yesterday = await date.evaluate((el: HTMLInputElement) => { const d = new Date(`${el.value}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); });
  await date.fill(yesterday);
  await dialog.getByLabel('Eggs collected').fill('40');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  const total = page.locator('.tile', { hasText: 'Collected so far' });
  await expect(total).toContainText('104');
  await expect(total).toContainText('3 crates, 14 eggs');
});

test('typed text can never run as code', async ({ page }) => {
  let ran = false;
  await page.exposeFunction('xssFired', () => { ran = true; });
  const payload = '<img src=x onerror="window.xssFired()"><script>window.xssFired()</script>';
  await newFarm(page, payload);
  await addFlock(page, payload, '10', '');
  await page.goto('/app/flocks');
  await expect(page.getByRole('main').getByText(payload).filter({ visible: true }).first()).toBeVisible();
  await page.goto('/app');
  await page.waitForTimeout(300);
  expect(ran).toBe(false);
});

test('delete offers undo, and undo restores the record', async ({ page }) => {
  await newFarm(page);
  await addFlock(page, 'Batch One', '100', '');
  await page.goto('/app/eggs');
  await page.getByRole('button', { name: 'Log eggs' }).click();
  await page.getByRole('dialog').getByLabel('Eggs collected').fill('42');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  const row = page.getByRole('row', { name: /Batch One/ });
  await expect(row).toBeVisible();
  await page.getByRole('button', { name: /Delete eggs/ }).click();
  await expect(row).toBeHidden();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(row).toBeVisible();
});

test('the whole app keeps working offline, including saving and reloading', async ({ page, context }) => {
  await openDemo(page);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve) => {
        navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true });
        setTimeout(resolve, 3000);
      });
    }
  });
  await page.reload();
  await expect(page.locator('h1').first()).toBeVisible();
  await context.setOffline(true);
  for (const path of PAGES) {
    await page.goto(path);
    await expect(page.locator('h1').first()).toBeVisible();
  }
  await page.goto('/app/eggs');
  await page.getByRole('button', { name: 'Log eggs' }).click();
  await page.getByRole('dialog').getByLabel('Eggs collected').fill('123');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.reload();
  await expect(page.getByRole('cell', { name: /^123( eggs)?$/ }).first()).toBeVisible();
  await context.setOffline(false);
});

test('a backup round-trips, and an old-app backup imports with corrected figures', async ({ page }) => {
  await newFarm(page);
  await addFlock(page, 'Kept Flock', '50', '10000');
  await page.goto('/app/settings');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download backup' }).click()]);
  const backup = JSON.parse(readFileSync(await download.path(), 'utf8'));
  expect(backup.format).toBe('farmledger-backup');
  expect(backup.records.flocks).toHaveLength(1);
  expect(backup.records.expenses[0].amount_kobo).toBe(1_000_000);

  const legacy = join(tmpdir(), `legacy-${Date.now()}-${Math.random()}.json`);
  writeFileSync(legacy, JSON.stringify({
    flocks: [{ id: 1, name: 'Old Flock', breed: 'Isa', purchaseDate: '2026-01-01', quantityPurchased: 90, cost: 90000, status: 'Active', birdsAlive: 90 }],
    sales: [{ id: 1, date: '2026-03-01', category: 'Bird Sales', product: 'Hens', quantity: 10, total: 10000, customer: 'Ada', flockId: 1 }],
    expenses: [], daily_records: [], mortality: [], feed_inventory: [], vaccines: [],
  }));
  await page.getByLabel('Backup file').setInputFiles(legacy);
  await expect(page.getByRole('dialog')).toContainText('old FarmLedger app');
  await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
  await expect(page.getByText('Import complete')).toBeVisible();
  await page.goto('/app/reports');
  await page.getByRole('button', { name: 'This year' }).click();
  // ₦20,000 charged for the birds. ₦100,000 old flock + ₦10,000 kept flock.
  await expect(page.locator('.tile', { hasText: /^Revenue/ })).toContainText('20,000');
  await expect(page.locator('.tile', { hasText: /^Expenses/ })).toContainText('110,000');
});

test('a damaged backup is refused and changes nothing', async ({ page }) => {
  await newFarm(page);
  await page.goto('/app/settings');
  const bad = join(tmpdir(), `bad-${Date.now()}-${Math.random()}.json`);
  writeFileSync(bad, '{not json');
  await page.getByLabel('Backup file').setInputFiles(bad);
  await expect(page.getByText('isn’t a valid backup')).toBeVisible();
});

test('a cleared or future date is refused instead of breaking the app', async ({ page }) => {
  const errors = watchErrors(page);
  await newFarm(page);
  await addFlock(page, 'Batch One', '100', '');
  await page.goto('/app/eggs');
  await page.getByRole('button', { name: 'Log eggs' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Eggs collected').fill('10');
  await dialog.getByLabel('Date').fill('');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toContainText('choose a date');
  await dialog.getByLabel('Date').fill('2099-01-01');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toContainText('future');
  expect(errors).toEqual([]);
});

test('a bird sale asks for a flock instead of implying one', async ({ page }) => {
  await newFarm(page);
  await addFlock(page, 'Batch One', '100', '');
  await page.goto('/app/finance');
  await page.getByRole('button', { name: 'Record sale' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('What was sold').selectOption('birds');
  await expect(dialog.getByLabel('Flock')).toHaveValue('');
  await expect(dialog.getByLabel('Flock').locator('option:checked')).toHaveText('Choose a flock');
});

test('a worker sees correct bird counts but no money or management tools', async ({ page }) => {
  await newFarm(page);
  await addFlock(page, 'Batch One', '100', '50000');
  // Becomes a worker whose phone has received a sale of 10 birds from the server.
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('farmledger');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(['meta', 'flocks', 'expenses', 'bird_sales'], 'readwrite');
      const meta = tx.objectStore('meta');
      const get = meta.get('workspace');
      get.onsuccess = () => {
        const workspace = get.result.value;
        workspace.member.role = 'worker';
        meta.put({ key: 'workspace', value: workspace });
        const flocks = tx.objectStore('flocks').getAll();
        flocks.onsuccess = () => {
          tx.objectStore('bird_sales').put({
            id: crypto.randomUUID(), farm_id: workspace.farm.id, date: flocks.result[0].acquired_on, flock_id: flocks.result[0].id,
            quantity: 10, created_by: null, created_at: '', updated_at: '', deleted_at: null,
          });
          tx.objectStore('expenses').clear();
        };
      };
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }));

  await page.goto('/app');
  await expect(page.locator('.tile', { hasText: 'Birds alive' })).toContainText('90');
  await expect(page.getByRole('main')).not.toContainText('₦');
  await expect(page.getByRole('link', { name: 'Finance' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Reports' })).toHaveCount(0);

  for (const blocked of ['/app/finance', '/app/reports']) {
    await page.goto(blocked);
    await expect(page).toHaveURL(/\/app$/);
  }

  await page.goto('/app/flocks');
  await expect(page.getByRole('button', { name: 'Add flock' })).toHaveCount(0);
  await page.getByRole('link', { name: /Batch One/ }).click();
  await expect(page.getByRole('heading', { name: 'Batch One' })).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText('₦');
  await expect(page.getByRole('button', { name: 'Edit' })).toHaveCount(0);
  await expect(page.getByText('10 birds sold')).toBeVisible();

  for (const path of ['/app/feed', '/app/health']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('main')).not.toContainText('₦');
  }
  await page.goto('/app/flocks');
  await page.getByRole('link', { name: /Batch One/ }).click();
  await page.getByRole('button', { name: 'Treatment' }).click();
  await expect(page.getByRole('dialog').getByLabel('Cost')).toHaveCount(0);

  // Without sales, a worker's device can't know what's in store, so it doesn't guess.
  await page.goto('/app/eggs');
  await expect(page.locator('.tile', { hasText: 'Eggs in store' })).toHaveCount(0);
});

test('the demo shows eggs in store, a rise in deaths and what a crate costs', async ({ page }) => {
  await openDemo(page);
  await expect(page.getByRole('link', { name: /Deaths are up in Batch A/ })).toBeVisible();
  await page.getByRole('link', { name: /Deaths are up in Batch A/ }).click();
  await expect(page).toHaveURL(/\/app\/flocks\/.+/);
  await page.goto('/app/eggs');
  await expect(page.locator('.tile', { hasText: 'Eggs in store' })).toContainText(/\d+ crates/);
  await page.goto('/app/reports');
  const crates = page.getByRole('region', { name: 'What a crate costs you' });
  await expect(crates.locator('.tile', { hasText: 'Cost to produce a crate' })).toContainText('₦');
  await expect(crates.locator('.tile', { hasText: 'Average selling price' })).toContainText('₦4,800');
});

const ANALYTICS_TABS = ['Profit', 'Production', 'Sales', 'Forecast', 'What if'];

test('analytics explains the demo farm, and every tab is accessible and fits the screen', async ({ page }, info) => {
  test.setTimeout(180_000);
  const errors = watchErrors(page);
  await openDemo(page);
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => localStorage.setItem('farmledger-theme', t), theme);
    await page.goto('/app/analytics');
    await expect(page.locator('.tile', { hasText: 'Operating profit' })).toContainText('₦');
    for (const name of ANALYTICS_TABS) {
      await page.getByRole('tab', { name, exact: true }).click();
      await expect(page.getByRole('tabpanel', { name })).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, name).toBeLessThanOrEqual(0);
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.map((v) => `${theme} ${name}: ${v.id}: ${v.nodes[0]?.target}`)).toEqual([]);
      await page.screenshot({ path: `e2e-shots/${info.project.name}-analytics-${theme}-${name.toLowerCase().replace(' ', '-')}.png`, fullPage: true });
    }
  }
  expect(errors).toEqual([]);
});

test('analytics filters by flock, and what-if changes the profit', async ({ page }) => {
  await openDemo(page);
  await page.goto('/app/analytics');
  await page.getByRole('tab', { name: 'What if' }).click();
  const result = page.locator('.what-if-result');
  await expect(result).toContainText('The same as it was');
  await page.getByLabel('Egg price').fill('10');
  await expect(result).toContainText('more than the');
  await page.getByRole('button', { name: 'Reset' }).click();
  await expect(result).toContainText('The same as it was');
  const sales = page.locator('.tile', { hasText: 'crates of eggs' });
  await page.getByLabel('Flock', { exact: true }).selectOption({ label: 'Batch B' });
  await expect(sales).toContainText('₦0');
  await page.getByRole('button', { name: 'Custom' }).click();
  await page.getByLabel('From').fill('');
  await expect(page.getByRole('heading', { level: 1, name: 'Analytics' })).toBeVisible();
});

test('analytics on a farm with few records says what is missing', async ({ page }) => {
  const errors = watchErrors(page);
  await newFarm(page);
  await page.goto('/app/analytics');
  await expect(page.getByText('Nothing to analyse yet')).toBeVisible();
  await addFlock(page, 'Batch One', '100', '200,000');
  await page.goto('/app/analytics');
  for (const name of ANALYTICS_TABS) {
    await page.getByRole('tab', { name, exact: true }).click();
    await expect(page.getByRole('tabpanel', { name })).not.toContainText(/NaN|Infinity|undefined/);
  }
  expect(errors).toEqual([]);
});

test('screenshots for review', async ({ page }, info) => {
  test.setTimeout(240_000);
  const shot = (name: string) => page.screenshot({ path: `e2e-shots/${info.project.name}-${name}.png`, fullPage: true });
  await page.goto('/');
  await page.waitForTimeout(400);
  await shot('landing');
  await openDemo(page);
  for (const path of PAGES) {
    await page.goto(path);
    await expect(page.locator('h1').first()).toBeVisible();
    await page.waitForTimeout(250);
    await shot(path.replace(/\W/g, '_'));
  }
  await page.evaluate(() => localStorage.setItem('farmledger-theme', 'dark'));
  await page.goto('/app/reports');
  await expect(page.locator('h1').first()).toBeVisible();
  await page.getByRole('button', { name: '90 days' }).click();
  await page.waitForTimeout(250);
  await shot('dark-reports');
  await page.goto('/app');
  await page.waitForTimeout(250);
  await shot('dark-today');
  await page.getByRole('button', { name: 'Log eggs' }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `e2e-shots/${info.project.name}-dark-form.png` });
});

test('assistant: connect an AI with a key, type what happened, and save the records it proposes', async ({ page }) => {
  const errors = watchErrors(page);
  // OpenAI is mocked; requests still pass the production CSP first.
  await page.route('https://api.openai.com/v1/models', (route) =>
    route.fulfill({ json: { data: [{ id: 'gpt-test', created: 2 }, { id: 'whisper-1', created: 1 }] } }));
  await page.route('https://api.openai.com/v1/chat/completions', async (route) => {
    const body = route.request().postDataJSON() as { messages: { role: string; content: string }[] };
    expect(route.request().headers().authorization).toBe('Bearer sk-test-1234');
    const flock = /Active flocks:\n- ([^:]+):/.exec(body.messages[0]!.content)?.[1];
    const answered = body.messages.some((m) => m.role === 'tool');
    await route.fulfill({
      json: { choices: [{ message: answered ? { role: 'assistant', content: 'Great, noted.' } : {
        role: 'assistant', content: 'Here is what I got.',
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'record_entries', arguments: JSON.stringify({ entries: [
          { type: 'eggs', flock, eggs_collected: 123, eggs_broken: 3 },
          { type: 'deaths', flock, birds: 1, cause: 'Heat' },
        ] }) } }],
      } }] },
    });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Try the demo farm' }).click();
  await page.waitForURL('**/app');
  await page.goto('/app/assistant');

  await page.getByRole('radio', { name: 'ChatGPT' }).click();
  await expect(page.getByRole('link', { name: 'Get your ChatGPT API key' })).toHaveAttribute('href', 'https://platform.openai.com/api-keys');
  await page.getByLabel('ChatGPT API key').fill('sk-test-1234');
  await page.getByRole('button', { name: 'Connect' }).click();
  await expect(page.getByLabel('ChatGPT model')).toHaveValue('gpt-test');

  await page.getByLabel('Message').fill('123 eggs today, 3 broken, one bird died from heat');
  await page.getByLabel('Message').press('Enter');
  await expect(page.getByText('Here is what I got.')).toBeVisible();
  await expect(page.getByText('123 eggs collected (3 broken)')).toBeVisible();
  await expect(page.getByText('1 bird died · Heat')).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('.proposal-head', { hasText: 'Saved' })).toBeVisible();

  // The decision reaches the AI with the next message.
  await page.getByLabel('Message').fill('thanks');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Great, noted.')).toBeVisible();

  await page.goto('/app/eggs');
  await expect(page.getByText('123', { exact: true }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('assistant: when a model has no quota left it switches to a free Gemini model and still answers', async ({ page }) => {
  const errors = watchErrors(page);
  await page.route('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', (route) => route.fulfill({ json: { models: [
    { name: 'models/gemini-3.9-pro', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
  ] } }));
  const asked: string[] = [];
  await page.route(/generativelanguage\.googleapis\.com\/v1beta\/models\/[^/]+:generateContent/, async (route) => {
    const model = /models\/([^/:]+):/.exec(route.request().url())![1]!;
    asked.push(model);
    if (model === 'gemini-3.9-pro') {
      return route.fulfill({ status: 429, json: { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded for metric: generate_content_free_tier_requests, limit: 0' } } });
    }
    return route.fulfill({ json: { candidates: [{ content: { role: 'model', parts: [{ text: 'Hello from Flash.' }] } }] } });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Try the demo farm' }).click();
  await page.waitForURL('**/app');
  await page.goto('/app/assistant');
  await page.getByRole('radio', { name: 'Gemini' }).click();
  await page.getByLabel('Gemini API key').fill('AIza-test');
  await page.getByRole('button', { name: 'Connect' }).click();
  const picker = page.getByLabel('Gemini model');
  await expect(picker).toHaveValue('gemini-3.8-flash');
  await expect(picker.locator('option', { hasText: 'Gemini 3.5 Flash-Lite · free' })).toHaveCount(1);
  await picker.selectOption('gemini-3.9-pro');

  await page.getByLabel('Message').fill('hello');
  await page.getByLabel('Message').press('Enter');
  await expect(page.getByText('Hello from Flash.')).toBeVisible();
  await expect(page.getByText('Gemini 3.9 Pro: no credit or quota left. Switched to Gemini 3.8 Flash (free).')).toBeVisible();
  await expect(picker).toHaveValue('gemini-3.8-flash');
  expect(asked).toEqual(['gemini-3.9-pro', 'gemini-3.8-flash']);
  expect(errors.filter((e) => !e.includes('429'))).toEqual([]);
});

test('assistant: ask from Today, it looks up the profit and answers from the farm’s figures', async ({ page }) => {
  const errors = watchErrors(page);
  await page.route('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', (route) => route.fulfill({ json: { models: [
    { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
  ] } }));
  let lookup = '';
  await page.route(/:generateContent$/, async (route) => {
    const body = route.request().postDataJSON() as { contents: { parts: { functionResponse?: { response: { result: string } } }[] }[] };
    const answer = body.contents.at(-1)!.parts.find((p) => p.functionResponse)?.functionResponse?.response.result;
    if (answer) {
      lookup = answer;
      const profit = /Profit: ([^\n.]+)/.exec(answer)?.[1];
      return route.fulfill({ json: { candidates: [{ content: { role: 'model', parts: [{ text: `Your profit for the last 30 days is ${profit}.` }] } }] } });
    }
    return route.fulfill({ json: { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'get_farm_data', args: { report: 'profit' } } }] } }] } });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Try the demo farm' }).click();
  await page.waitForURL('**/app');
  // Connect once, then come back to Today. The assistant is in the sidebar on
  // desktop and behind the Ask AI button in the top bar on phones.
  await page.getByRole('link', { name: /^(Ask AI|Assistant)$/ }).first().click();
  await page.getByRole('radio', { name: 'Gemini' }).click();
  await page.getByLabel('Gemini API key').fill('AIza-test');
  await page.getByRole('button', { name: 'Connect' }).click();
  await expect(page.getByRole('link', { name: 'Ask AI' })).toHaveCount(0);
  await page.goto('/app');

  await page.getByLabel('Message for the assistant').fill('What was my profit?');
  await page.getByRole('button', { name: 'Ask the assistant' }).click();
  await page.waitForURL('**/app/assistant');
  await expect(page.locator('.bubble-user', { hasText: 'What was my profit?' })).toHaveCount(1);
  await expect(page.getByText(/Looked up profit, \d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}/)).toBeVisible();
  await expect(page.getByText(/Your profit for the last 30 days is -?₦[\d,]+/)).toBeVisible();
  expect(lookup).toContain('Income:');
  expect(errors).toEqual([]);
});

// Reproduces the phone bug where writes to IndexedDB hang forever (no success, no error)
// until the page reloads. Setting window.__storageStuck makes every write transaction hang.
async function simulateStuckStorage(page: Page) {
  await page.addInitScript(() => {
    const original = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...args: Parameters<IDBDatabase['transaction']>) {
      if (!(window as unknown as { __storageStuck?: boolean }).__storageStuck || args[1] !== 'readwrite') return original.apply(this, args);
      const never = () => new Proxy({} as Record<string, unknown>, { get: (_t, key) => (key === 'readyState' ? 'pending' : undefined), set: () => true });
      const store = new Proxy({}, { get: (_t, key) => (key === 'index' ? () => store : key === 'name' ? 'x' : () => never()) });
      return new Proxy(new EventTarget(), {
        get: (target, key) => key === 'objectStore' ? () => store : key === 'mode' ? 'readwrite' : key === 'abort' ? () => undefined
          : key === 'addEventListener' ? target.addEventListener.bind(target) : undefined,
        set: () => true,
      }) as unknown as IDBTransaction;
    };
  });
}

test('stuck phone storage: a save that hangs is kept, the app reloads and finishes it', async ({ page }) => {
  test.setTimeout(60_000); // includes a full page reload
  await simulateStuckStorage(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the demo farm' }).click();
  await page.waitForURL('**/app');
  await page.goto('/app/eggs');
  // The app checks storage once the page has loaded; break storage only after that.
  await page.waitForLoadState('load');
  await expect(page.getByRole('button', { name: 'Log eggs' }).first()).toBeVisible();
  await page.evaluate(() => { (window as unknown as { __storageStuck: boolean }).__storageStuck = true; });
  await page.getByRole('button', { name: 'Log eggs' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Eggs collected').fill('4321');
  await dialog.getByRole('button', { name: /^Save/ }).click();
  await expect(page.getByText(/storage stopped responding/)).toBeVisible({ timeout: 10_000 });
  // The page reloads by itself; the new page isn't stuck and finishes the save.
  await expect(page.getByText('Finished saving your entry')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('4,321').or(page.getByText('4321')).first()).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('farmledger.pending-writes'))).toBeNull();
});

test('stuck phone storage: the assistant’s Save is kept and finished after the reload too', async ({ page }) => {
  test.setTimeout(60_000); // includes a full page reload
  await simulateStuckStorage(page);
  await page.route('https://api.openai.com/v1/models', (route) => route.fulfill({ json: { data: [{ id: 'gpt-test', created: 1 }] } }));
  await page.route('https://api.openai.com/v1/chat/completions', async (route) => {
    const body = route.request().postDataJSON() as { messages: { role: string; content: string }[] };
    const flock = /Active flocks:\n- ([^:]+):/.exec(body.messages[0]!.content)?.[1];
    await route.fulfill({ json: { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: {
      name: 'record_entries', arguments: JSON.stringify({ entries: [{ type: 'feed_used', flock, kg: 77, feed_type: 'Layers Mash' }] }) } }] } }] } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the demo farm' }).click();
  await page.waitForURL('**/app');
  await page.goto('/app/assistant');
  await page.getByRole('radio', { name: 'ChatGPT' }).click();
  await page.getByLabel('ChatGPT API key').fill('sk-test');
  await page.getByRole('button', { name: 'Connect' }).click();
  await page.getByLabel('Message').fill('used 77 kg layers mash');
  await page.getByLabel('Message').press('Enter');
  await expect(page.getByText('77 kg of Layers Mash used')).toBeVisible();
  await page.evaluate(() => { (window as unknown as { __storageStuck: boolean }).__storageStuck = true; });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Finished saving your entry')).toBeVisible({ timeout: 20_000 });
  await page.goto('/app/feed');
  await expect(page.getByText('77 kg').first()).toBeVisible();
});

test('Today shows deaths today and for the last 7 days', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the demo farm' }).click();
  await page.waitForURL('**/app');
  const tile = page.locator('.tile', { hasText: 'Deaths today' });
  await expect(tile).toBeVisible();
  const before = Number((await tile.locator('.tile-value').textContent())?.replace(/,/g, ''));
  await page.getByRole('button', { name: 'Deaths', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Number of birds').fill('3');
  await dialog.getByRole('button', { name: /^Save/ }).click();
  await expect(tile.locator('.tile-value')).toHaveText(String(before + 3));
  await expect(tile).toContainText(/Last 7 days: [\d,]+ \(\d+\.\d%\)/);
});

test('assistant replies show bold and lists instead of ** and <b> symbols', async ({ page }) => {
  await page.route('https://api.openai.com/v1/models', (route) => route.fulfill({ json: { data: [{ id: 'gpt-test', created: 1 }] } }));
  await page.route('https://api.openai.com/v1/chat/completions', (route) => route.fulfill({ json: { choices: [{ message: {
    role: 'assistant', content: '### This week\n**Profit:** ₦45,000\n- <b>Eggs:</b> 1,610\n- Deaths: *2*',
  } }] } }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the demo farm' }).click();
  await page.waitForURL('**/app');
  await page.goto('/app/assistant');
  await page.getByRole('radio', { name: 'ChatGPT' }).click();
  await page.getByLabel('ChatGPT API key').fill('sk-test');
  await page.getByRole('button', { name: 'Connect' }).click();
  await page.getByLabel('Message').fill('how was the week?');
  await page.getByLabel('Message').press('Enter');
  const reply = page.locator('.bubble-assistant').last();
  await expect(reply.locator('strong', { hasText: 'Profit:' })).toBeVisible();
  await expect(reply.locator('li')).toHaveText(['Eggs: 1,610', 'Deaths: 2']);
  await expect(reply).not.toContainText('**');
  await expect(reply).not.toContainText('<b>');
  await expect(reply).not.toContainText('###');
});

test('the bell counts new alerts, lists them, and clears once opened', async ({ page }) => {
  const errors = watchErrors(page);
  await openDemo(page);
  const bell = page.getByRole('button', { name: /^Notifications, \d+ new$/ });
  await expect(bell).toBeVisible();
  await bell.click();
  const panel = page.getByRole('dialog', { name: 'Notifications' });
  await expect(panel.getByRole('link', { name: /Deaths are up in Batch A/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
  // Seen stays seen after a reload.
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Notifications', exact: true }).click();
  await page.getByRole('dialog', { name: 'Notifications' }).getByRole('link', { name: /Deaths are up in Batch A/ }).click();
  await expect(page).toHaveURL(/\/app\/flocks\/.+/);
  await expect(page.getByRole('dialog', { name: 'Notifications' })).toBeHidden();
  expect(errors).toEqual([]);
});

test('assistant: attach a photo, correct the figures it read, and the AI hears about the correction', async ({ page }) => {
  const errors = watchErrors(page);
  const bodies: { contents: { role: string; parts: { inlineData?: { mimeType: string }; text?: string; functionResponse?: { response: { result: string } } }[] }[]; systemInstruction: { parts: { text: string }[] } }[] = [];
  await page.route(/:generateContent$/, async (route) => {
    const body = route.request().postDataJSON() as (typeof bodies)[number];
    bodies.push(body);
    if (bodies.length > 1) return route.fulfill({ json: { candidates: [{ content: { role: 'model', parts: [{ text: 'Thanks, noted the change.' }] } }] } });
    const flock = /Active flocks:\n- ([^:]+):/.exec(body.systemInstruction.parts[0]!.text)?.[1];
    return route.fulfill({ json: { candidates: [{ content: { role: 'model', parts: [
      { text: 'From your logbook page:' },
      { functionCall: { name: 'record_entries', args: { entries: [{ type: 'eggs', flock, eggs_collected: 123, eggs_broken: 3 }] } } },
    ] } }] } });
  });

  await openDemo(page);
  await page.evaluate(() => localStorage.setItem('farmledger.ai', JSON.stringify({
    provider: 'gemini', models: { gemini: 'gemini-3.8-flash' }, keys: { gemini: 'AIza-test' }, available: { gemini: ['gemini-3.8-flash'] },
  })));
  await page.goto('/app/assistant');

  // A 2x2 PNG, as a phone camera upload would arrive.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');
  await page.locator('input[type=file]').setInputFiles({ name: 'logbook.png', mimeType: 'image/png', buffer: png });
  await expect(page.getByRole('list', { name: 'Attached files' }).getByText('logbook.png')).toBeVisible();
  await page.getByLabel('Message').fill('Log this page');
  await page.getByRole('button', { name: 'Send' }).click();

  await expect(page.getByText('123 eggs collected (3 broken)')).toBeVisible();
  const sent = bodies[0]!.contents.at(-1)!.parts;
  expect(sent[0]!.inlineData?.mimeType).toBe('image/jpeg');
  expect(sent.at(-1)!.text).toBe('Log this page');

  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByLabel('Eggs collected').fill('132');
  await page.getByLabel('Broken').fill('40');
  await page.getByLabel('Dirty').fill('100');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Broken and dirty eggs can’t be more than the eggs collected.')).toBeVisible();
  await page.getByLabel('Dirty').fill('0');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('.proposal-head', { hasText: 'Saved with your corrections' })).toBeVisible();
  await expect(page.getByText('132 eggs collected (40 broken)')).toBeVisible();

  await page.getByLabel('Message').fill('ok');
  await page.getByLabel('Message').press('Enter');
  await expect(page.getByText('Thanks, noted the change.')).toBeVisible();
  const told = bodies[1]!.contents.at(-1)!.parts.find((p) => p.functionResponse)!.functionResponse!.response.result;
  expect(told).toContain('You proposed: 123 eggs collected (3 broken). Saved instead: 132 eggs collected (40 broken).');
  expect(errors).toEqual([]);
});

test('feed: a daily figure gives a buy-by date, an urgent warning, and survives a reload', async ({ page }) => {
  const errors = watchErrors(page);
  await newFarm(page);
  await page.goto('/app/feed');
  await page.getByRole('button', { name: 'Record purchase' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Feed type').fill('Layers Mash');
  await dialog.getByLabel('Quantity (kg)').fill('90');
  await dialog.getByLabel('Total cost').fill('45000');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  const card = page.getByRole('article', { name: 'Layers Mash' });
  await expect(card).toContainText('No use recorded');
  await card.getByRole('button', { name: /Set daily feed/ }).click();
  await dialog.getByLabel('Average feed per day (kg)').fill('0');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toContainText('Enter the kg used in a day');
  await dialog.getByLabel('Average feed per day (kg)').fill('30');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect(card).toContainText('30 kg a day · about 3 days left');
  await expect(card).toContainText(/Buy by .+ · Runs out /);
  await card.getByRole('button', { name: /Change daily feed/ }).click();
  await dialog.getByLabel('Average feed per day (kg)').fill('50');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(card).toContainText('about 1 day left');
  await expect(card).toContainText('Buy more today');
  await page.reload();
  await expect(card).toContainText('50 kg a day');
  await page.getByRole('button', { name: /^Notifications/ }).click();
  await expect(page.getByRole('dialog', { name: 'Notifications' })).toContainText('Layers Mash feed is almost finished');
  expect(errors).toEqual([]);
});

test('calculator: works by tapping and by typing', async ({ page }) => {
  await openDemo(page);
  await page.goto('/app/calculator');
  const value = page.locator('.calc-value');
  for (const key of ['1', '2', 'Multiply', '1', '5', '00', 'Equals']) await page.locator('.calc').getByRole('button', { name: key, exact: true }).click();
  await expect(value).toHaveText('18,000');
  await page.keyboard.type('+500');
  await page.keyboard.press('Enter');
  await expect(value).toHaveText('18,500');
  await page.keyboard.type('5/0');
  await page.keyboard.press('Enter');
  await expect(page.locator('.calc')).toContainText('That sum has no answer');
});

test('finance: one period drives everything, and a category opens its expenses', async ({ page }) => {
  await newFarm(page);
  await addFlock(page, 'Batch One', '100', '200000');
  await page.goto('/app/finance');
  await page.getByRole('button', { name: 'Record expense' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Amount').fill('30000');
  await dialog.getByLabel('Paid to').fill('Musa');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  const tile = (label: string) => page.locator('.tile', { hasText: label });
  await expect(tile('Total expenses')).toContainText('₦230,000');
  await expect(tile('Overall loss')).toContainText('₦230,000');
  const spend = page.getByRole('region', { name: 'Where your money went' });
  await expect(spend.getByRole('button', { name: /^Health/ })).toContainText('₦0');
  await expect(spend.getByRole('button', { name: /^Labour/ })).toContainText('13%');
  await spend.getByRole('button', { name: /^Labour/ }).click();
  await expect(page.getByRole('tab', { name: 'Expenses' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.rtable tbody tr')).toHaveCount(1);

  // Cards show the details, and the choice is kept.
  await page.getByRole('button', { name: 'Cards' }).click();
  const card = page.locator('.record-card');
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('₦30,000');
  await expect(card).toContainText('Musa');
  await page.reload();
  await page.getByRole('tab', { name: 'Expenses' }).click();
  await expect(card).toHaveCount(2);
  // A linked cost opens the record it belongs to.
  await page.getByRole('button', { name: 'Edit flock' }).click();
  await expect(dialog.getByLabel('Total purchase cost')).toHaveValue('200000');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await page.getByLabel('Period').selectOption('last-month');
  await expect(tile('Total expenses')).toContainText('₦0');
  await expect(page.getByText('Nothing matches these filters.')).toBeVisible();
});

test('list rows on feed keep their edit and delete buttons in view', async ({ page }) => {
  await openDemo(page);
  await page.goto('/app/feed');
  await expect(page.locator('.table-wrap')).toHaveCount(2);
  const hidden = await page.locator('.table-wrap').evaluateAll((els) => els.map((el) => el.scrollWidth - el.clientWidth));
  expect(hidden).toEqual([0, 0]);
});

test('card view is accessible and fits the screen, with costs on feed and health', async ({ page }, info) => {
  test.setTimeout(90_000);
  const errors = watchErrors(page);
  await openDemo(page);
  await page.evaluate(() => localStorage.setItem('farmledger.record-view', 'cards'));
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => localStorage.setItem('farmledger-theme', t), theme);
    for (const [path, tab] of [['/app/finance', 'Sales'], ['/app/finance', 'Expenses'], ['/app/feed', ''], ['/app/health', '']] as const) {
      await page.goto(path);
      if (tab) await page.getByRole('tab', { name: tab }).click();
      await expect(page.locator('.record-card').first()).toContainText('₦');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, path).toBeLessThanOrEqual(0);
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.map((v) => `${theme} ${path}: ${v.id}: ${v.nodes[0]?.target}`)).toEqual([]);
      await page.screenshot({ path: `e2e-shots/${info.project.name}-cards-${theme}-${path.slice(5)}${tab}.png` , fullPage: true });
    }
  }
  await page.goto('/app/feed');
  await expect(page.locator('.tile', { hasText: 'Total spent on feed' })).toContainText('₦10,271,000');
  await expect(page.locator('.record-card').first()).toContainText('Price per kg');
  expect(errors).toEqual([]);
});

test('analytics: a chosen crate price shows when the money comes back, or that it never does', async ({ page }) => {
  await openDemo(page);
  await page.goto('/app/analytics');
  await page.getByRole('tab', { name: 'What if' }).click();
  const result = page.locator('.payback-result');
  await page.getByLabel('Price per crate').fill('9000');
  await expect(result).toContainText(/About \d+ weeks?/);
  await page.getByLabel('Price per crate').fill('500');
  await expect(result).toContainText('You never recover it');
  await expect(result).toContainText('Loss on each crate');
  await page.getByLabel('Crates sold a week').fill('');
  await expect(result).toContainText('Enter a price');
});
