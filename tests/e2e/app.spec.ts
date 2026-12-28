// The app over the demo journal: every page, its accessibility, and the main things people do.
import { expect, test } from '@playwright/test';
import { allFields, fits, go, newEntry, noAxeViolations, openDemo, openFiles, rows, search, settled } from './helpers';

test('landing page is accessible and links to the app', async ({ page }) => {
  await page.goto('./');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('plain text');
  await expect(page.getByRole('link', { name: 'Try it with demo data' })).toHaveAttribute('href', /\/app\/$/);
  await fits(page, 'landing');
  await noAxeViolations(page);
});

test('add, edit, delete and undo a transaction', async ({ page }) => {
  await openDemo(page);
  await noAxeViolations(page);
  await newEntry(page).click();
  const d = page.getByRole('dialog', { name: 'New transaction' });
  await allFields(d);
  await d.getByRole('combobox', { name: 'Description' }).fill('E2E Bakery | croissants');
  await d.getByRole('combobox', { name: 'Account 1' }).fill('expenses:dining');
  await d.getByRole('textbox', { name: 'Amount 1' }).fill('7.25');
  await d.getByRole('combobox', { name: 'Account 2' }).fill('assets:cash');
  await expect(d.getByText('The blank amount will be')).toBeVisible();
  await noAxeViolations(page, 'dialog');
  await d.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(d).toBeHidden();
  await search(page, 'E2E Bakery');
  const row = rows(page).filter({ hasText: 'E2E Bakery' });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('croissants, dining, cash');

  await row.click();
  const detail = page.getByRole('dialog', { name: 'E2E Bakery' });
  await noAxeViolations(page, 'dialog');
  await detail.getByRole('button', { name: 'Edit', exact: true }).click();
  const edit = page.getByRole('dialog', { name: 'Edit' });
  await edit.getByRole('textbox', { name: 'Amount 1' }).fill('8.50');
  await edit.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(edit).toBeHidden();
  await expect(row).toContainText('8.50');

  await row.click();
  await detail.getByRole('button', { name: 'Delete transaction' }).click();
  await detail.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(row).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).last().click();
  await expect(row).toHaveCount(1);
});

test('an unbalanced text edit is refused with hledger’s message', async ({ page }) => {
  await openDemo(page);
  await rows(page).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Edit as text' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit' });
  const ta = edit.getByRole('textbox', { name: 'Journal text' });
  // Give the inferred posting an explicit, wrong amount.
  await ta.fill((await ta.inputValue()).trimEnd() + '  $1.00');
  await expect(edit.getByRole('status').filter({ hasText: 'hledger:' })).toBeVisible();
  await expect(edit.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
});

const VIEWS = ['home', 'accounts', 'account/assets:checking', 'budget', 'reports', 'reports/table', 'reports/account', 'reports/investments', 'reports/forecast', 'reports/prices', 'reports/stats', 'statements', 'recurring', 'import', 'reconcile', 'close', 'files', 'files/main.journal', 'check', 'console', 'sync', 'settings', 'more'];
for (const theme of ['light', 'dark'] as const) {
  test(`every page loads, fits and is accessible (${theme})`, async ({ page }) => {
    test.setTimeout(120_000);
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(e.message));
    await page.emulateMedia({ colorScheme: theme });
    await openDemo(page);
    for (const view of VIEWS)
      await test.step(view, async () => {
        await go(page, view);
        await settled(page);
        await expect(page.locator('main')).not.toContainText(/could not|couldn't/);
        await fits(page, view);
        await noAxeViolations(page);
      });
    expect(problems).toEqual([]);
  });
}

test('small screens and large text still fit', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 320, height: 640 });
  await openDemo(page);
  for (const v of VIEWS) {
    await go(page, v);
    await settled(page);
    await fits(page, `${v} at 320px`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => (document.documentElement.style.fontSize = '24px'));
  for (const v of VIEWS) {
    await go(page, v);
    await settled(page);
    await fits(page, `${v} with large text`);
  }
});

test('fields that share a row line up', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDemo(page);
  // Every field stays inside its own label's column, and neighbours are the same height. iOS ignores the size of
  // a date field drawn its own way, which no test browser reproduces, so check that ours never are.
  const check = async (what: string, dates: number) => {
    const found = await page.evaluate(() => {
      const root = document.querySelector('dialog[open]') ?? document; // not the page behind a sheet
      const shown = [...root.querySelectorAll<HTMLElement>('.field .input, .dates .input, .since .input, .stacked .input')].filter((e) => e.offsetParent && e.tagName !== 'TEXTAREA');
      const box = (e: Element) => e.getBoundingClientRect();
      const problems: string[] = [];
      for (const e of shown) {
        const name = `${e.closest('label, .field, .one')?.textContent?.trim().slice(0, 20)}`;
        if (box(e).right > box(e.closest('label, .field, .one') ?? e.parentElement!).right + 0.5) problems.push(`${name} sticks out`);
        for (const o of shown) {
          if (o === e || Math.abs(box(o).bottom - box(e).bottom) > 8) continue;
          if (Math.abs(box(o).height - box(e).height) > 0.5 || Math.abs(box(o).top - box(e).top) > 0.5) problems.push(`${name} is out of line: ${box(e).height} high at ${box(e).top}, ${box(o).height} at ${box(o).top}`);
          if (box(e).left < box(o).left && box(e).right > box(o).left) problems.push(`${name} overlaps its neighbour`);
        }
      }
      const dates = [...root.querySelectorAll<HTMLElement>('input[type=date], input[type=month]')].filter((e) => e.offsetParent);
      for (const d of dates) if (getComputedStyle(d).appearance !== 'none' || getComputedStyle(d).boxSizing !== 'border-box') problems.push('a date field is drawn by the browser');
      return { problems, dates: dates.length };
    });
    expect(found, what).toEqual({ problems: [], dates });
  };
  await page.getByLabel('Dates').first().selectOption('custom');
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await check('transaction filters', 2);
  await page.getByRole('button', { name: 'New transaction' }).locator('visible=true').first().click();
  const sheet = page.getByRole('dialog', { name: 'New transaction' });
  await check('simple form', 1);
  await allFields(sheet);
  await sheet.getByRole('button', { name: 'Add a note, code or second date' }).click();
  await check('entry form', 2);
  // The sheet keeps its width: nothing in it scrolls sideways, and no field is small enough for iOS to zoom in on.
  await sheet.getByRole('button', { name: 'Price' }).first().click();
  const width = await sheet.evaluate((d, touch) => {
    const body = d.querySelector('.body')!;
    body.scrollLeft = 50;
    return { moved: body.scrollLeft, over: body.scrollWidth - body.clientWidth, small: touch ? [...d.querySelectorAll('input, select, textarea')].filter((e) => parseFloat(getComputedStyle(e).fontSize) < 16).length : 0 };
  }, test.info().project.name.startsWith('mobile'));
  expect(width).toEqual({ moved: 0, over: 0, small: 0 });
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await go(page, 'statements');
  await settled(page);
  await page.getByRole('button', { name: 'Options' }).click();
  await check('statement options', 0);
  await go(page, 'reconcile?account=assets:checking');
  await expect(page.getByLabel('Statement date')).toBeVisible();
  await check('reconcile', 1);
  await go(page, 'budget');
  await settled(page);
  await page.getByLabel(/Carry over/).check();
  await expect(page.locator('input[type=month]')).toBeVisible();
  await check('budget', 1);
});

test('reports follow a change at once', async ({ page }) => {
  await openDemo(page);
  await go(page, 'accounts');
  const cash = page.getByRole('row').filter({ has: page.getByRole('link', { name: 'cash', exact: true }) }).locator('.val');
  await expect(cash).toContainText('$');
  const before = await cash.innerText();
  await newEntry(page).click();
  const d = page.getByRole('dialog', { name: 'New transaction' });
  await allFields(d);
  await d.getByRole('combobox', { name: 'Description' }).fill('Kiosk');
  await d.getByRole('combobox', { name: 'Account 1' }).fill('expenses:coffee');
  await d.getByRole('textbox', { name: 'Amount 1' }).fill('1');
  await d.getByRole('combobox', { name: 'Account 2' }).fill('assets:cash');
  await d.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(cash).not.toHaveText(before);
});

test('Back closes a sheet and stays on the page; a link in a sheet opens its page', async ({ page }) => {
  await openDemo(page);
  await go(page, 'accounts');
  await go(page, 'transactions');
  await rows(page).first().click();
  const d = page.getByRole('dialog');
  await expect(d).toBeVisible();
  await page.goBack();
  await expect(d).toBeHidden();
  await expect(page).toHaveURL(/#\/transactions/);
  // One sheet giving way to another, then closed: still one step.
  await rows(page).first().click();
  await d.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Edit' })).toBeVisible();
  await page.getByRole('dialog', { name: 'Edit' }).getByRole('button', { name: 'Close' }).last().click();
  await expect(d).toBeHidden();
  await expect(page).toHaveURL(/#\/transactions/);
  await rows(page).first().click();
  await d.locator('.postings a').first().click();
  await expect(d).toBeHidden();
  await page.waitForTimeout(300);
  await expect(page).toHaveURL(/#\/account\//);
});

test('works offline after the first visit', async ({ page, context, browserName }) => {
  test.skip(browserName === 'webkit', 'service worker offline mode differs in WebKit test builds');
  await openDemo(page);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expect(rows(page).first()).toBeVisible({ timeout: 30_000 });
  await context.setOffline(true);
  await page.reload();
  await expect(rows(page).first()).toBeVisible({ timeout: 30_000 });
  await context.setOffline(false);
});

test('spending drills into an account', async ({ page }) => {
  await openDemo(page);
  await go(page, 'reports');
  await page.getByRole('button', { name: /^rent/ }).click();
  await expect(page).toHaveURL(/#\/account\/expenses:rent/);
});

test('search takes plain words, including "and"', async ({ page }) => {
  await openDemo(page);
  await search(page, 'coffee');
  await expect(rows(page).first()).toContainText('Bean There');
  await expect(rows(page).filter({ hasText: 'Landlord' })).toHaveCount(0);
  await search(page, 'food and drink');
  await expect(page.getByText('No transactions match “food and drink”.')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('reconciling a card clears the entry, and needs no balance to do it', async ({ page }) => {
  await openDemo(page);
  await go(page, 'reconcile?account=liabilities:credit%20card');
  const row = page.locator('main li', { hasText: 'Bookshop' });
  await row.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Mark 1 cleared' }).click();
  await expect(page.getByText('1 cleared in credit card')).toBeVisible();
  await go(page, 'transactions');
  await search(page, 'Bookshop');
  await rows(page).filter({ hasText: 'Bookshop' }).first().click();
  const code = page.getByRole('dialog').locator('pre.src');
  // The card is the only side with a statement, so the pending entry as a whole is cleared.
  await expect(code).toContainText(/\* Bookshop \| Birthday gift/);
  await expect(code).not.toContainText(/[*!] (liabilities|expenses)/);
});

test('editing in the form keeps a second date', async ({ page }) => {
  await openDemo(page);
  await rows(page).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Edit as text' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit' });
  const ta = edit.getByRole('textbox', { name: 'Journal text' });
  await ta.fill((await ta.inputValue()).replace(/^(\d{4}-\d\d-\d\d)/, '$1=$1'));
  await expect(edit.getByText('hledger can read this')).toBeVisible();
  await edit.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(edit).toBeHidden();
  await rows(page).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Edit', exact: true }).click();
  await edit.getByRole('combobox', { name: 'Description' }).fill('Kept date2 check');
  await edit.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(edit).toBeHidden();
  await rows(page).filter({ hasText: 'Kept date2 check' }).click();
  await expect(page.getByRole('dialog')).toContainText(/second date \d{4}-\d\d-\d\d/);
});

test('a missing included file can be added to fix the journal', async ({ page }) => {
  await openFiles(page, { 'main.journal': 'include extra.journal\n\n2026-01-01 Opening\n    assets:cash  $10\n    equity:opening\n' });
  await expect(page.getByRole('heading', { name: 'Files this journal needs' })).toBeVisible();
  await noAxeViolations(page);
  await page.locator('section.miss input[type=file]').setInputFiles({ name: 'extra.journal', mimeType: 'text/plain', buffer: Buffer.from('2026-01-02 Uploaded\n    expenses:gifts  $1\n    assets:cash\n') });
  await expect(page.getByRole('heading', { name: 'Files this journal needs' })).toBeHidden();
  await expect(rows(page).filter({ hasText: 'Uploaded' })).toHaveCount(1);
});

test('hide amounts blurs every amount', async ({ page }) => {
  await openDemo(page);
  await page.getByRole('button', { name: 'Hide amounts' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-private', '');
  await page.getByRole('button', { name: 'Show amounts' }).click();
  await expect(page.locator('html')).not.toHaveAttribute('data-private', '');
});

test('a statement exports as hledger’s CSV and prints without the app around it', async ({ page }) => {
  await openDemo(page);
  await go(page, 'statements?kind=bs');
  await expect(page.getByText('Total assets')).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export CSV' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^balance-sheet-\d{4}-\d\d-\d\d\.csv$/);
  expect(Buffer.concat(await (await download.createReadStream()).toArray()).toString('utf8')).toMatch(/assets/);
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByText('Total assets')).toBeVisible();
  await expect(page.locator('.topbar')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Export CSV' })).toBeHidden();
});

test('a market price can be added', async ({ page }) => {
  await openDemo(page);
  await go(page, 'reports/prices');
  await page.getByRole('button', { name: 'Add a price' }).click();
  const sheet = page.getByRole('dialog', { name: 'Add a price' });
  await sheet.getByLabel('What').fill('VTI');
  await sheet.getByLabel('Price of one').fill('301.25');
  await sheet.getByLabel('In', { exact: true }).fill('$');
  await noAxeViolations(page, 'dialog');
  await sheet.getByRole('button', { name: /^(Add|Save)/ }).click();
  await expect(sheet).toBeHidden();
  await expect(page.locator('main tr', { hasText: 'VTI' }).first()).toContainText('$301.25');
});

test('the table groups by payee, and spending by who was paid', async ({ page }) => {
  await openDemo(page);
  await go(page, 'reports/table');
  await page.getByRole('button', { name: 'Layout' }).click();
  await page.getByLabel('Rows').selectOption('payee');
  await expect(page.locator('main table')).toContainText('Landlord');
  await go(page, 'reports');
  await page.getByRole('button', { name: 'Payee', exact: true }).click();
  await expect(page.locator('ul.rank')).toContainText('Landlord');
});

test('auto-posting rules are applied to reports', async ({ page }) => {
  await openDemo(page);
  await go(page, 'files/main.journal');
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const ta = page.getByRole('textbox', { name: /Contents of main.journal/ });
  await ta.fill((await ta.inputValue()) + '\n= expenses:coffee\n    (tracking:caffeine)  *1\n');
  await expect(page.getByText('hledger can read this')).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved')).toBeVisible();
  await go(page, 'accounts');
  await expect(page.getByRole('link', { name: 'tracking' })).toBeVisible();
});

test('investments: value, cost, gain and returns', async ({ page }) => {
  await openDemo(page);
  await go(page, 'reports/investments');
  await settled(page);
  const holdings = page.getByRole('region', { name: 'Holdings' });
  const vti = holdings.getByRole('listitem').filter({ hasText: 'VTI' });
  await expect(vti).toHaveCount(1);
  await expect(vti).toContainText(/\d+\.000 VTI/);
  await expect.poll(async () => ((await vti.innerText()).match(/\$[\d,]+\.\d\d/g) ?? []).length).toBeGreaterThanOrEqual(4);
  await expect(page.getByRole('region', { name: 'Yearly returns' })).toContainText('%');
});

test('Amounts switches accounts between units, cost, market value and gain', async ({ page }) => {
  await openDemo(page);
  await go(page, 'accounts');
  await page.getByRole('button', { name: 'Options' }).click();
  const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: 'brokerage', exact: true }) });
  await expect(row).toContainText('VTI');
  const mode = page.getByRole('combobox', { name: 'Amounts' });
  const num = async () => Number((await row.locator('.val').innerText()).replace(/[^\d.]/g, ''));
  await mode.selectOption({ label: 'Cost' });
  await expect(row).not.toContainText('VTI');
  const cost = await num();
  await mode.selectOption({ label: 'Market value' });
  await page.getByRole('combobox', { name: 'in currency' }).selectOption('$');
  await expect.poll(num).not.toBe(cost);
  await mode.selectOption({ label: 'Unrealized gain' });
  await expect(row.locator('.val')).toHaveText(/^\$[\d,]+\.\d\d$/);
  // Prices rose after almost every demo purchase, so the gain is positive and below the cost.
  await expect.poll(async () => { const g = await num(); return g > 0 && g < cost; }).toBe(true);
  // The choice is a saved setting.
  await page.reload();
  await page.getByRole('button', { name: 'Options' }).click();
  await expect(mode).toHaveValue('gain');
});

test('close year: preview, close, warn about a second close, undo', async ({ page }) => {
  await openDemo(page);
  await go(page, 'close');
  const y = new Date().getFullYear();
  const added = page.getByRole('region', { name: 'What will be added' });
  await expect(added.getByRole('region', { name: 'closing balances entry' })).toContainText(`${y}-12-31 closing balances`);
  await expect(added.getByRole('region', { name: 'opening balances entry' })).toContainText(`${y + 1}-01-01 opening balances`);
  // The demo keeps one folder per year, included by a pattern: a new file and a matching include.
  await expect(added).toContainText(`A new file, ${y + 1}/${y + 1}.journal`);
  await expect(added).toContainText(`include ${y + 1}/*.journal`);
  await page.getByRole('button', { name: `Close ${y}`, exact: true }).click();
  await expect(page.getByText(`Closed ${y} and started ${y + 1}/${y + 1}.journal`)).toBeVisible();
  await expect(page.getByText(/looks closed already/)).toBeVisible();
  await expect(page.getByRole('button', { name: `Close ${y}`, exact: true })).toBeDisabled();
  await noAxeViolations(page);
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).last().click();
  await expect(page.getByText(/looks closed already/)).toHaveCount(0);
  await page.getByRole('radio', { name: /Retain earnings/ }).check();
  await expect(added.getByRole('region')).toHaveCount(1);
  await expect(added).toContainText('equity:retained earnings');
});

test('rename an account and its subaccounts everywhere, with a preview', async ({ page }) => {
  await openDemo(page);
  await go(page, 'account/expenses:coffee');
  await page.getByRole('button', { name: 'Rename' }).click();
  const d = page.getByRole('dialog', { name: 'Rename account' });
  const name = d.getByRole('textbox', { name: 'New name' });
  // Renaming onto an existing account asks to merge.
  await name.fill('expenses:dining');
  await expect(d.getByText(/already exists/)).toBeVisible();
  const ok = d.getByRole('button', { name: /^Rename \(/ });
  await expect(ok).toBeDisabled();
  await d.getByRole('checkbox', { name: 'Merge into the existing account' }).check();
  await expect(ok).toBeEnabled();
  await name.fill('expenses:food:coffee');
  await expect(d.getByText(/already exists/)).toHaveCount(0);
  await expect(d.getByRole('list', { name: 'Lines that will change' })).toContainText('account expenses:food:coffee');
  await fits(page, 'rename sheet');
  await noAxeViolations(page, 'dialog');
  await ok.click();
  await expect(d).toBeHidden();
  await go(page, 'transactions');
  await search(page, 'acct:expenses:food:coffee');
  await expect(rows(page).first()).toContainText('Bean There');
});

test('recategorise, mark and delete several entries, each undone in one step', async ({ page }) => {
  await openDemo(page);
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await search(page, 'Bean There');
  const picks = page.locator('main li label.row');
  await expect(picks.filter({ hasNotText: 'Bean There' })).toHaveCount(0);
  const count = await picks.count();
  expect(count).toBeGreaterThan(2);
  const bar = page.getByRole('region', { name: 'Selected transactions' });
  await bar.getByRole('button', { name: `Select all ${count}` }).click();
  await expect(bar).toContainText(`${count} selected`);
  await fits(page, 'select mode');
  await noAxeViolations(page);
  await bar.getByRole('button', { name: 'Account' }).click();
  const sheet = page.getByRole('dialog', { name: 'Change account' });
  await sheet.getByRole('combobox', { name: 'Replace' }).selectOption('expenses:coffee');
  await sheet.getByRole('combobox', { name: 'With' }).fill('expenses:dining');
  await sheet.getByRole('button', { name: `Change in ${count} transactions` }).click();
  await expect(sheet).toBeHidden();
  await expect(picks.first()).toContainText('dining');

  await picks.nth(0).getByRole('checkbox').check();
  await picks.nth(1).getByRole('checkbox').check();
  await bar.getByRole('button', { name: 'Status' }).click();
  await page.getByRole('dialog', { name: 'Set status' }).getByRole('button', { name: /Pending/ }).click();
  await expect(picks.filter({ hasText: 'Pending' })).toHaveCount(2);

  for (const i of [0, 1, 2]) await picks.nth(i).getByRole('checkbox').check();
  await bar.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog', { name: 'Delete transactions' }).getByRole('button', { name: 'Delete 3 transactions' }).click();
  await expect(picks).toHaveCount(count - 3);
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).last().click();
  await expect(picks).toHaveCount(count);
});
