// The figures, on small journals where the right answer is known by hand (and from hledger).
import { expect, test } from '@playwright/test';
import { add, allFields, fits, go, newEntry, noAxeViolations, openDemo, openFiles, rows, search, settled, source } from './helpers';

const REC = [
  '2026-01-01 * Opening\n    assets:checking   $1000\n    equity:opening\n',
  '2026-01-05 Shop\n    expenses:food   $30\n    assets:checking\n',
  '2026-01-06 Cheque not yet cashed\n    expenses:rent   $50\n    assets:checking\n',
  '2026-01-08 Coffee\n    expenses:coffee   $3\n    assets:checking\n',
  '2026-01-08 Coffee\n    expenses:coffee   $3\n    assets:checking\n',
].join('\n');

test('reconcile with a cheque outstanding, and two identical coffees', async ({ page }) => {
  await openFiles(page, { 'main.journal': REC });
  await go(page, 'reconcile?account=assets:checking');
  await page.getByLabel('Statement date').fill('2026-01-31');
  await page.getByLabel('Balance on the statement').fill('967');
  const list = page.getByRole('region', { name: 'Not yet cleared' }).getByRole('listitem');
  await expect(list).toHaveCount(4);
  await list.filter({ hasText: 'Shop' }).getByRole('checkbox').check();
  await list.filter({ hasText: 'Coffee' }).first().getByRole('checkbox').check();
  await expect(list.getByRole('checkbox', { checked: true })).toHaveCount(2);
  await expect(page.locator('.status')).toContainText('Matches');
  await expect(page.getByText('2 entries are still outstanding')).toBeVisible();
  await noAxeViolations(page);
  await page.getByRole('button', { name: 'Mark 2 cleared' }).click();
  await expect(page.getByText('2 cleared in checking')).toBeVisible();
  await expect(list).toHaveCount(2);
  const text = await source(page, 'main.journal');
  // Entries whose only statement is this one are cleared, and the outstanding cheque blocks no save.
  expect(text).toContain('2026-01-05 * Shop');
  expect(text.match(/2026-01-08 (\* )?Coffee/g)!.sort()).toEqual(['2026-01-08 * Coffee', '2026-01-08 Coffee']);
  expect(text).toContain('2026-01-06 Cheque');
  expect(text).not.toContain('Reconciled');
});

const BANKS = [
  '2026-01-01 * Opening\n    assets:checking   $1000\n    assets:savings   $500\n    equity:opening\n',
  '2026-01-05 Shop\n    expenses:food   $30\n    assets:checking\n',
  '2026-01-06 Move to savings\n    assets:savings   $200\n    assets:checking\n',
  '2026-01-07 ! Dinner\n    expenses:food   $45\n    liabilities:card\n',
  '2026-01-08 Books\n    expenses:books   $12\n    liabilities:card\n',
].join('\n');

test('entries are ticked off in the account’s own list', async ({ page }) => {
  await openFiles(page, { 'main.journal': BANKS });
  await go(page, 'account/assets:checking');
  const tick = (name: string | RegExp) => page.locator('main').getByRole('checkbox', { name });
  await expect(tick(/Opening/)).toBeChecked();
  await expect(tick(/Shop/)).not.toBeChecked();
  await expect(page.getByText('Cleared: $1,000, 2 still to clear')).toBeVisible();
  // Two quick taps are both kept, also while the first is being saved.
  await tick(/Shop/).click();
  await tick(/Move to savings/).click();
  await expect(tick(/Shop/)).toBeChecked();
  await expect(tick(/Move to savings/)).toBeChecked();
  await noAxeViolations(page);
  await expect(page.getByText('still to clear')).toHaveCount(0);
  await expect.poll(() => source(page, 'main.journal')).toMatch(/2026-01-05 \* Shop[\s\S]*2026-01-06 Move to savings\n {4}assets:savings +\$200\n {4}\* assets:checking/);
  // The other bank still has its side of the transfer to check; then the entry is cleared as a whole.
  await go(page, 'account/assets:savings');
  await expect(tick(/Move to savings/)).not.toBeChecked();
  await tick(/Move to savings/).click();
  await expect.poll(() => source(page, 'main.journal')).toMatch(/2026-01-06 \* Move to savings\n {4}assets:savings +\$200\n {4}assets:checking/);
  // A tick taken off can be put back.
  await go(page, 'account/assets:checking');
  await tick(/Shop/).click();
  await expect(tick(/Shop/)).not.toBeChecked();
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
  await expect(tick(/Shop/)).toBeChecked();
  // Categories have no statement, so nothing to tick.
  await go(page, 'account/expenses:food');
  await expect(rows(page).first()).toBeVisible();
  await expect(page.locator('main').getByRole('checkbox')).toHaveCount(0);
});

test('reconcile: choose the account, leave and come back, and be told what is missing', async ({ page }) => {
  await openFiles(page, { 'main.journal': BANKS });
  await go(page, 'reconcile');
  const todo = page.getByRole('region', { name: 'To check' });
  await expect(todo.getByRole('link', { name: /checking.*2 to check/ })).toBeVisible();
  await expect(todo.getByRole('link', { name: /card.*2 to check/ })).toBeVisible();
  await noAxeViolations(page);
  await fits(page, 'reconcile accounts');
  await todo.getByRole('link', { name: /card/ }).click();
  await page.getByLabel('Statement date').fill('2026-01-31');
  // A card's statement says what is owed, without a minus sign.
  await page.getByLabel('Owed on the statement').fill('45');
  const bar = page.locator('.finish');
  await expect(bar).toContainText('Dinner (Jan 7) is for exactly that.');
  await bar.getByRole('button', { name: 'Tick it' }).click();
  await expect(bar).toContainText('Matches');
  await expect(bar).toContainText('Cleared and ticked $45 owed');
  // The phone throws the page away while the bank's app is open: nothing is lost.
  await page.reload();
  await expect(bar).toContainText('Matches', { timeout: 30_000 });
  await expect(page.getByLabel('Statement date')).toHaveValue('2026-01-31');
  await go(page, 'reconcile');
  await expect(todo.getByRole('link', { name: /card.*Started/ })).toBeVisible();
  await todo.getByRole('link', { name: /card/ }).click();
  await page.getByLabel('Owed on the statement').fill('57');
  await bar.getByRole('button', { name: 'Tick it' }).click();
  await bar.getByRole('button', { name: 'Mark 2 cleared' }).click();
  await expect(page.getByText('2 cleared in card')).toBeVisible();
  const text = await source(page, 'main.journal');
  expect(text).toMatch(/2026-01-07 \* Dinner[\s\S]*2026-01-08 \* Books/);
  expect(text).toMatch(/2026-01-31 \* Reconciled with statement\n {4}liabilities:card +\$0 = -\$57\n/);
  // Something on the statement that was never entered: its side is filled in.
  await go(page, 'reconcile?account=assets:checking');
  await page.getByLabel('Statement date').fill('2026-01-31');
  await page.getByRole('button', { name: 'Tick all' }).click();
  await page.getByLabel('Balance on the statement').fill('760');
  await expect(bar).toContainText('$10 too much');
  await page.getByRole('button', { name: 'Add an entry that’s missing' }).click();
  const form = page.getByRole('dialog', { name: 'New transaction' });
  await expect(form.getByRole('group', { name: 'Paid with' }).getByRole('button', { pressed: true })).toHaveText('Checking');
  await expect(form.getByRole('textbox', { name: 'Amount' })).toHaveValue('10');
});

test('the Pending filter finds every entry the list calls pending', async ({ page }) => {
  const pick = async (label: string) => {
    if (!(await page.getByLabel('Status').isVisible())) await page.getByRole('button', { name: /^Filter/ }).click();
    await page.getByLabel('Status').selectOption({ label });
  };
  // In the demo: ticking and unticking a line leaves the mark on the card's side only.
  await openDemo(page);
  const pending = rows(page).filter({ hasText: 'Pending' });
  await expect(pending).toHaveCount(1);
  await pending.click();
  const line = page.getByRole('dialog').getByRole('checkbox', { name: /^Cleared: expenses:/ });
  await line.click();
  await expect(line).toBeChecked();
  await line.click();
  await expect(line).not.toBeChecked();
  await page.keyboard.press('Escape');
  await expect(pending).toHaveCount(1);
  await pick('Pending');
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText('Bookshop');
  await page.getByRole('combobox', { name: 'Books' }).selectOption('Personal');
  await expect(rows(page)).toHaveCount(1);
  await page.getByRole('combobox', { name: 'Books' }).selectOption('Freelance');
  await expect(page.getByText('No pending transactions in Freelance.')).toBeVisible();
  await page.getByRole('button', { name: 'Show everything' }).click();

  const two = (d: string, name: string, a: string, b: string) => `2026-12-${d} ${name}\n    ${a}   $1\n    ${b}\n`;
  await openFiles(page, {
    'main.journal': [two('10', 'Line pending', 'expenses:x', '! liabilities:card'), two('11', 'One side each', '* assets:a', '! assets:b'), two('12', 'Half open', '! assets:a', 'assets:b'), two('13', 'Card cleared', 'expenses:x', '* liabilities:card'), two('14', 'Never touched', 'expenses:x', 'assets:a'), two('15', '! Whole pending', 'expenses:x', 'assets:a'), two('16', '* Whole cleared', 'expenses:x', 'assets:a'), two('17', 'Half cleared', '* assets:a', 'assets:b')].join('\n'),
  });
  const names = async () => (await rows(page).allInnerTexts()).map((t) => /[A-Z][a-z]+ [a-z]+( each)?/.exec(t.replace(/\n/g, ' ').replace(/^.*?(Sun|Mon|Tue|Wed|Thu|Fri|Sat) /, ''))?.[0]);
  await pick('Any');
  await expect(rows(page)).toHaveCount(8);
  const PENDING = ['Whole pending', 'Half open', 'One side each', 'Line pending'];
  await expect(rows(page).filter({ hasText: /Pending/ })).toHaveCount(4);
  await pick('Pending');
  await expect.poll(names).toEqual(PENDING);
  await pick('Cleared');
  await expect.poll(names).toEqual(['Whole cleared', 'Card cleared']);
  await pick('Not cleared');
  await expect.poll(names).toEqual(['Half cleared', 'Never touched']);
  await pick('Any');
  for (const words of ['pending', 'status:pending']) {
    await search(page, words);
    await expect.poll(names, { message: words }).toEqual(PENDING);
  }
  // Asked of hledger rather than filtered here.
  await search(page, 'x');
  await pick('Pending');
  await expect.poll(names).toEqual(['Whole pending', 'Line pending']);
});

test('Back leaves the page at the first press after editing an entry from its sheet', async ({ page }) => {
  await openDemo(page);
  await go(page, 'account/liabilities:credit%20card');
  const dialog = page.getByRole('dialog');
  for (const how of ['close', 'back']) {
    await page.locator('main li button.row, main li .row').first().click();
    await dialog.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Edit' })).toBeVisible();
    if (how === 'close') await page.getByRole('dialog', { name: 'Edit' }).getByRole('button', { name: 'Close' }).first().click();
    else await page.goBack();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/#\/account\//);
    await page.waitForFunction(() => !(history.state as { plSheet?: string } | null)?.plSheet);
  }
  await page.goBack();
  await expect(page).not.toHaveURL(/#\/account\//);
});

test('a slow step back after a sheet closes does not undo the page change', async ({ page }) => {
  await page.addInitScript(() => {
    const back = history.back.bind(history);
    history.back = () => void setTimeout(back, 1200);
  });
  await openFiles(page, { 'main.journal': BANKS });
  await page.waitForTimeout(2000);
  await expect(page).toHaveURL(/#\/transactions/);
  expect(await page.evaluate(() => history.state)).toBeNull();
});

test('a page opened from a sheet is an ordinary page: Back closes the next sheet on it', async ({ page }) => {
  await openDemo(page);
  const dialog = page.getByRole('dialog');
  await rows(page).first().click();
  await dialog.locator('.postings a').first().click();
  await expect(page).toHaveURL(/#\/account\//);
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => history.state)).toBeNull();
  await page.locator('main li .row').first().click();
  await expect(dialog).toBeVisible();
  await page.goBack();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/#\/account\//);
});

test('an entry’s own sheet and form clear one side at a time', async ({ page }) => {
  await openFiles(page, { 'main.journal': BANKS });
  await rows(page).filter({ hasText: 'Move to savings' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('Not cleared');
  await sheet.getByRole('checkbox', { name: 'Cleared: assets:checking' }).click();
  await expect(sheet).toContainText('Partly cleared');
  await expect(sheet.getByRole('checkbox', { name: 'Cleared: assets:savings' })).not.toBeChecked();
  await sheet.getByRole('button', { name: 'Edit', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Edit' });
  await expect(form.getByRole('checkbox', { name: 'Cleared: assets:checking' })).toBeChecked();
  await form.getByRole('checkbox', { name: 'Cleared: assets:savings' }).check();
  await expect(form.getByLabel('Status')).toHaveValue('*');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toBeHidden();
  expect(await source(page, 'main.journal')).toMatch(/2026-01-06 \* Move to savings\n {4}assets:savings +\$200\n {4}assets:checking/);
  await go(page, 'transactions');
  await rows(page).filter({ hasText: 'Dinner' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Mark cleared' }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Mark cleared' })).toHaveCount(0);
  await expect(page.getByRole('dialog').getByRole('checkbox', { checked: true })).toHaveCount(2);
});

test('reconcile records the balance when nothing is outstanding, with cents and a decimal comma', async ({ page }) => {
  await openFiles(page, { 'main.journal': 'commodity 1.000,00 EUR\n\n2026-12-01 Opening\n    assets:checking   1.970,50 EUR\n    equity:opening\n' });
  await go(page, 'reconcile?account=assets:checking');
  await page.getByLabel('Statement date').fill('2026-12-31');
  await page.getByLabel('Balance on the statement').fill('1.970,50');
  await page.getByRole('button', { name: 'Tick all' }).click();
  await expect(page.locator('.status')).toContainText('Matches');
  await page.getByRole('button', { name: 'Mark 1 cleared' }).click();
  await expect(page.getByText('1 cleared in checking')).toBeVisible();
  expect(await source(page, 'main.journal')).toMatch(/assets:checking\s+0(,00)? EUR = 1\.?970,50 EUR/);
});

test('budget goals on a parent and its child both count', async ({ page }) => {
  const t = new Date();
  const m = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}`;
  await openFiles(page, {
    'main.journal': [
      `${m}-01 * Opening\n    assets:checking   $1000\n    equity:opening\n`,
      `${m}-01 Shop\n    expenses:food:groceries   $50\n    assets:checking\n`,
      `${m}-01 Diner\n    expenses:food:dining   $30\n    assets:checking\n`,
      `${m}-01 Fun\n    expenses:fun   $20\n    assets:checking\n`,
      '~ monthly from 2024-01-01\n    expenses:food           $500\n    expenses:food:dining    $200\n    expenses:fun            $100\n    assets:checking\n',
    ].join('\n'),
  });
  await go(page, 'budget');
  await expect(page.getByRole('region', { name: 'Budget summary' })).toContainText('$100 spent of $800');
  await expect(page.getByRole('button', { name: /^food/ })).toContainText('$80 of $700');
  await noAxeViolations(page);
});

test('a dot from a phone keypad is a decimal point in a decimal-comma currency', async ({ page }) => {
  await openFiles(page, { 'main.journal': 'commodity 1.000,00 EUR\n\n2026-12-01 Opening\n    assets:checking   1.000,00 EUR\n    equity:opening\n' });
  await add(page, { desc: 'Lunch', to: 'expenses:food', amount: '12.50', from: 'assets:checking' });
  await expect(rows(page).filter({ hasText: 'Lunch' })).toContainText('12,50');
  expect(await source(page, 'main.journal')).toMatch(/expenses:food\s+12,50 EUR/);
});

test('an account filter narrows a report', async ({ page }) => {
  await openFiles(page, { 'main.journal': '2026-12-01 * Opening\n    assets:checking   $1000\n    equity:opening\n\n2026-12-05 * Shop\n    expenses:food   $50\n    assets:checking\n\n2026-12-06 * Fun\n    expenses:fun   $20\n    assets:checking\n\nP 2026-10-01 EUR $1.125\nP 2026-11-01 EUR $1.13\n' });
  await go(page, 'reports');
  const spent = page.getByRole('region', { name: 'Where it went' });
  await expect(spent).toContainText('food');
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await page.getByRole('searchbox').or(page.getByRole('textbox')).first().fill('acct:fun');
  await page.keyboard.press('Enter');
  await expect(spent).not.toContainText('food');
  await expect(spent).toContainText('$20');
  // Three decimals are three decimals.
  await go(page, 'reports/prices');
  await expect(page.locator('main table').first()).toContainText('$1.13');
  await expect(page.locator('main table').first()).toContainText('+0.4%');
});

test('importing a bank file: categories, "always", balances, notes and real repeats', async ({ page }) => {
  const csv = 'Date,Description,Amount,Balance,Ref\n12/18/2026,GROCER MART #12,-20.00,930.00,r1\n12/20/2026,Cafe Sol,-5.00,925.00,r2\n12/20/2026,Cafe Sol,-5.00,920.00,r3\n12/22/2026,GROCER MART #98,-30.00,890.00,r4\n';
  await openFiles(page, { 'main.journal': '2026-12-01 * Opening\n    assets:checking   $950\n    equity:opening\n\n2026-12-20 * Cafe\n    expenses:coffee   $5\n    assets:checking\n\n2026-12-02 Shop\n    expenses:groceries   $0\n    assets:checking\n' });
  await go(page, 'import');
  await page.locator('main input[type=file]').setInputFiles({ name: 'bank.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  // No rules file was needed: the columns, the date format and the account are worked out.
  const list = page.locator('main ul.rows > li');
  await expect(list).toHaveCount(4);
  await expect(list.first()).toContainText('GROCER MART #12');
  // One coffee is already there; the second one is new.
  await expect(page.getByText('already in your journal')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Add 3 transactions' })).toBeVisible();

  await list.first().getByRole('button', { name: 'Choose a category' }).click();
  await page.getByRole('combobox', { name: 'Category' }).fill('expenses:groceries');
  await expect(page.getByRole('textbox', { name: 'Text to look for' })).toHaveValue('GROCER MART');
  await noAxeViolations(page);
  await page.getByRole('button', { name: 'Set category' }).click();
  // The rule catches the other visit too.
  await expect(list.filter({ hasText: 'groceries' })).toHaveCount(2);
  await page.getByRole('button', { name: /^No category 1/ }).click();
  await expect(list).toHaveCount(1);
  // The other coffee in the journal says where this one goes; it can still be chosen by hand.
  await expect(list.getByRole('button', { name: 'Use Coffee for Cafe Sol' })).toBeVisible();
  await list.getByRole('button', { name: 'Other' }).click();
  await page.getByRole('combobox', { name: 'Category' }).fill('expenses:coffee');
  await page.getByRole('checkbox', { name: /Always/ }).uncheck();
  await page.getByRole('button', { name: 'Set category' }).click();

  // Statement balances and notes from the rules are kept.
  await page.getByRole('button', { name: 'How it is read' }).click();
  const rules = page.getByRole('textbox', { name: 'Rules', exact: true });
  await rules.fill((await rules.inputValue()).replace(/^fields .*$/m, 'fields date, description, amount, balance, ref').replace(/^account1.*$/m, 'account1 assets:checking\ncomment1 ref:%ref'));
  await expect(list).toHaveCount(4);
  await fits(page, 'import');
  await page.getByRole('button', { name: 'Add 3 transactions' }).click();
  await expect(page.getByText('Added 3 transactions')).toBeVisible();
  const text = await source(page, 'main.journal');
  expect(text).toMatch(/assets:checking\s+\$-30(\.00)? = \$890(\.00)?\s+; ref:r4/);
  expect(text.match(/expenses:groceries\s+\$[23]0/g)).toHaveLength(2);
  expect(await source(page, 'import/bank.csv.rules')).toContain('if GROCER MART\n  account2 expenses:groceries');

  // Next month, the same bank's file is read and sorted without asking.
  await go(page, 'import');
  await page.locator('main input[type=file]').setInputFiles({ name: 'january.csv', mimeType: 'text/csv', buffer: Buffer.from(csv.split('\n')[0] + '\n01/05/2027,GROCER MART #3,-9.00,881.00,r5\n') });
  await expect(list).toHaveCount(1);
  await expect(list.getByRole('button', { name: 'Groceries' })).toBeVisible();
});

test('closing a year keeps its statements readable', async ({ page }) => {
  await openFiles(page, { 'main.journal': '2025-01-01 * Opening\n    assets:checking   $1000\n    equity:opening\n\n2025-03-05 * Client\n    assets:checking   $700\n    income:sales\n\n2025-12-06 * Shop\n    expenses:food   $20\n    assets:checking\n' });
  for (const mode of [/^Retain earnings/, /^Start a new file/]) {
    await go(page, 'close');
    await page.getByRole('combobox', { name: 'Year', exact: true }).selectOption('2025');
    await page.getByRole('radio', { name: mode }).check();
    await page.getByRole('button', { name: 'Close 2025', exact: true }).click();
    await expect(page.getByText(/^Closed 2025/)).toBeVisible();
    await expect(page.getByText(/^Closed 2025/)).toHaveCount(0); // before the next one says the same
  }
  await go(page, 'statements');
  await page.getByLabel('Period').selectOption({ label: 'Last year' });
  if (new Date().getFullYear() !== 2026) {
    await page.getByLabel('Period').selectOption({ label: 'Custom dates' });
    await page.getByLabel('From').fill('2025-01-01');
    await page.getByLabel(/^To/).fill('2025-12-31');
  }
  await expect(page.getByRole('row', { name: /^Net worth/ })).toContainText('$1,680');
  await expect(page.getByText('Year-end closing entries are left out')).toBeVisible();
  await page.getByRole('tab', { name: 'Income statement' }).click();
  await expect(page.locator('main table')).toContainText('$700');
  await expect(page.getByRole('row', { name: /^Net/ })).toContainText('$680');
});

test('business and personal: one menu, every page', async ({ page }) => {
  await openFiles(page, { 'main.journal': '2026-12-01 * Opening\n    assets:checking   $1000\n    equity:opening\n\n2026-12-05 * Client A\n    assets:checking   $700\n    income:business:sales\n\n2026-12-06 * Laptop stand\n    expenses:business:kit   $60\n    assets:checking\n\n2026-12-07 * Dinner\n    expenses:food   $40\n    assets:checking\n\n2026-12-08 * Train to client\n    ; business:\n    expenses:travel   $15\n    assets:checking\n' });
  await go(page, 'settings');
  const region = page.getByRole('region', { name: 'Business and personal' });
  await region.getByLabel('Tell them apart by').selectOption('query');
  await region.getByLabel('Which entries').fill('acct:business or tag:business');
  await region.getByLabel('Which entries').press('Tab');
  await expect(region.getByRole('list', { name: 'Parts of this journal' }).getByRole('listitem')).toHaveText([/Business\s*3 entries/, /Personal\s*2 entries/]);
  await region.getByLabel('Which entries').fill('acct:(');
  await region.getByLabel('Which entries').press('Tab');
  await expect(region.getByRole('alert')).toContainText('regular expression');
  await region.getByLabel('Which entries').fill('acct:business or tag:business');
  await region.getByLabel('Which entries').press('Tab');
  await expect(region.getByRole('alert')).toHaveCount(0);
  await go(page, 'transactions');
  await page.getByLabel('Books').selectOption('Business');
  await expect(rows(page)).toHaveCount(3);
  await go(page, 'reports');
  await settled(page);
  await expect(page.locator('main table').first()).toContainText('$75');
  await go(page, 'statements');
  await page.getByRole('tab', { name: 'Income statement' }).click();
  await expect(page.getByRole('row', { name: /^Net/ })).toContainText('$625');
  await page.getByLabel('Books').selectOption('Personal');
  await expect(page.getByRole('row', { name: /^Net/ })).toContainText('$40');
});

test('any tag splits the journal, and entries can be tagged alone or together', async ({ page }) => {
  await openFiles(page, { 'main.journal': '2026-12-01 Opening\n    assets:checking   $1000\n    equity:opening\n\n2026-12-05 Client A  ; entity: acme\n    assets:checking   $700\n    income:sales\n\n2026-12-06 Boiler  ; entity: flat 2\n    expenses:repairs   $60\n    assets:checking\n\n2026-12-07 Dinner\n    expenses:food   $40\n    assets:checking\n' });
  await go(page, 'settings');
  const region = page.getByRole('region', { name: 'Business and personal' });
  await region.getByLabel('Tell them apart by').selectOption('tag:entity');
  await region.getByLabel('Call everything else').fill('Personal');
  await region.getByLabel('Call everything else').press('Tab');
  const parts = region.getByRole('list', { name: 'Parts of this journal' }).getByRole('listitem');
  await expect(parts).toHaveText([/acme\s*1 entry/, /flat 2\s*1 entry/, /Personal\s*2 entries/]);
  await noAxeViolations(page);
  await go(page, 'transactions');
  await page.getByLabel('Books').selectOption('acme');
  await expect(rows(page)).toHaveCount(1);

  // Added here, it belongs here.
  await newEntry(page).click();
  const d = page.getByRole('dialog', { name: 'New transaction' });
  await expect(d.getByRole('combobox', { name: 'entity' })).toHaveValue('acme');
  await d.getByRole('combobox', { name: 'entity' }).fill('');
  await d.getByRole('combobox', { name: 'entity' }).pressSequentially('acme two');
  await expect(d.getByRole('combobox', { name: 'entity' })).toHaveValue('acme two');
  await d.getByRole('combobox', { name: 'entity' }).fill('acme');
  await allFields(d);
  await d.getByRole('combobox', { name: 'Description' }).fill('Printer');
  await d.getByRole('combobox', { name: 'Account 1' }).fill('expenses:office');
  await d.getByRole('textbox', { name: 'Amount 1' }).fill('90');
  await d.getByRole('combobox', { name: 'Account 2' }).fill('assets:checking');
  await d.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(d).toBeHidden();
  await expect(rows(page)).toHaveCount(2);
  expect(await source(page, 'main.journal')).toMatch(/2026-\d\d-\d\d Printer {2}; entity: acme\n/);

  await go(page, 'transactions');
  await page.getByLabel('Books').selectOption('Personal');
  await expect(rows(page)).toHaveCount(2);
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await page.locator('main li label.row').filter({ hasText: 'Dinner' }).click();
  await page.getByRole('region', { name: 'Selected transactions' }).getByRole('button', { name: 'Tag' }).click();
  const t = page.getByRole('dialog', { name: 'Add or change a tag' });
  await expect(t.getByRole('combobox', { name: 'Tag' })).toHaveValue('entity');
  await t.getByRole('combobox', { name: 'Value' }).fill('flat 2');
  await t.getByRole('button', { name: 'Tag 1 transaction' }).click();
  await expect(t).toBeHidden();
  await expect(page.locator('main li label.row')).toHaveCount(1);
  expect(await source(page, 'main.journal')).toContain('2026-12-07 Dinner  ; entity: flat 2\n');
});

test('a bare tag is a tick box, and an include of a full path says what to do', async ({ page }) => {
  await openFiles(page, { 'main.journal': '2026-12-01 Desk\n    ; business:\n    expenses:office   $90\n    assets:checking\n\n2026-12-02 Dinner\n    expenses:food   $40\n    assets:checking\n' });
  await go(page, 'settings');
  await page.getByLabel('Tell them apart by').selectOption('tag:business');
  await expect(page.getByRole('list', { name: 'Parts of this journal' }).getByRole('listitem')).toHaveText([/business\s*1 entry/, /No business\s*1 entry/]);
  await go(page, 'transactions');
  await rows(page).filter({ hasText: 'Dinner' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Edit', exact: true }).click();
  const d = page.getByRole('dialog', { name: 'Edit' });
  await d.getByRole('checkbox', { name: 'Business' }).check();
  await d.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(d).toBeHidden();
  expect(await source(page, 'main.journal')).toContain('2026-12-02 Dinner  ; business:\n');

  await openFiles(page, { 'main.journal': 'include ~/finance/old.journal\n' });
  await expect(page.getByText(/This is a full path/)).toContainText('include old.journal');
});

test('an existing set of files opens as it is, whatever the files are called', async ({ page }) => {
  await openFiles(page, { '2025.dat': '2025-05-01 Old\n    expenses:x   $1\n    assets:b\n', 'me.hledger': 'include 2025.dat\ninclude rates.db\n\n2026-05-01 New\n    expenses:x   $2\n    assets:b\n', 'rates.db': 'P 2026-01-01 EUR $1.10\n', 'spare.journal': '2024-01-01 Spare\n    expenses:x   $4\n    assets:b\n' });
  await expect(page.getByText(/Imported 4 files. The main journal is me.hledger, which doesn't include 1 of the others/)).toBeVisible();
  await expect(rows(page)).toHaveCount(2);
  await go(page, 'files');
  await expect(page.getByRole('link', { name: /spare\.journal/ })).toContainText('not read by hledger');
  await expect(page.getByRole('link', { name: /rates\.db/ })).not.toContainText('not read');
});

test('an unfinished entry survives a stray tap and a switch to text', async ({ page }) => {
  await openDemo(page);
  await newEntry(page).click();
  const d = page.getByRole('dialog', { name: 'New transaction' });
  await d.getByRole('combobox', { name: 'Who' }).fill('Draft I typed');
  if (await d.evaluate((e) => e.matches(':modal'))) await page.mouse.click(5, 5);
  await expect(d).toBeVisible();
  await d.getByRole('button', { name: 'Close' }).last().click();
  await expect(d).toBeHidden();
  await newEntry(page).click();
  await expect(d.getByRole('combobox', { name: 'Who' })).toHaveValue('Draft I typed');
  await d.getByRole('button', { name: 'Start over' }).click();
  await d.getByRole('button', { name: 'Close' }).last().click();

  await rows(page).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Edit', exact: true }).click();
  const e = page.getByRole('dialog', { name: 'Edit' });
  await e.getByRole('combobox', { name: 'Description' }).fill('CHANGED IN FORM');
  await e.getByRole('button', { name: 'Text', exact: true }).click();
  await expect(e.getByLabel('Journal text')).toHaveValue(/CHANGED IN FORM/);
});

test('a check enforced on saving blocks only what fails it', async ({ page }) => {
  await openFiles(page, { 'main.journal': 'account assets:checking\naccount expenses:food\naccount equity:opening\n\n2026-12-01 * Opening\n    assets:checking   $1000\n    equity:opening\n' });
  await go(page, 'check');
  await page.locator('main li', { hasText: 'Accounts are declared' }).getByRole('checkbox').check();
  await go(page, 'transactions');
  await add(page, { desc: 'Allowed', to: 'expenses:food', amount: '1', from: 'assets:checking' });
  await expect(rows(page).filter({ hasText: 'Allowed' })).toHaveCount(1);
});

test('hledger’s own default file name can be opened, and files renamed or deleted', async ({ page }) => {
  await openFiles(page, { '.hledger.journal': REC + '\ninclude old.journal\n', 'old.journal': '2025-01-01 Old\n    expenses:food   $1\n    assets:cash\n' });
  await go(page, 'files/old.journal');
  await page.getByRole('button', { name: 'Rename' }).click();
  await page.getByRole('textbox', { name: 'New name' }).fill('2025.journal');
  await page.getByRole('button', { name: 'Rename' }).last().click();
  await expect(page.getByText('Renamed to 2025.journal')).toBeVisible();
  expect(await source(page, '.hledger.journal')).toContain('include 2025.journal');
  await go(page, 'files/2025.journal');
  await page.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('dialog')).toContainText('It holds 1 entry');
  await page.getByRole('button', { name: 'Delete file' }).click();
  await expect(page.getByText('Deleted 2025.journal')).toBeVisible();
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).last().click();
  await expect(page.getByRole('link', { name: /2025\.journal/ })).toBeVisible();
});

test('a bank file that shares its name with other rules is read by its own columns, and they stay as they were', async ({ page }) => {
  await openDemo(page);
  await go(page, 'import');
  await page.locator('main input[type=file]').setInputFiles({ name: 'bank.csv', mimeType: 'text/csv', buffer: Buffer.from('Posting Date,Payee,Debit,Credit\n12/18/2026,GROCER MART,20.00,\n12/21/2026,ACME PAYROLL,,2400.00\n') });
  const list = page.locator('main ul.rows > li');
  await expect(list).toHaveCount(2);
  await expect(list.last()).toContainText('2,400.00');
  await page.getByRole('button', { name: 'Add 2 transactions' }).click();
  await expect(page.getByText('Added 2 transactions')).toBeVisible();
  expect(await source(page, 'import/bank.csv.rules')).toContain('demo bank');
  expect(await source(page, 'import/bank-2.csv.rules')).toContain('amount-out');
});

test('a table’s average is over the months that have entries', async ({ page }) => {
  await openDemo(page);
  await go(page, 'reports/table');
  const rent = page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: 'rent' }) });
  await expect(rent.getByRole('cell').last()).toHaveText('$1,650.00');
});

test('what is left of a goal carries over, and yearly goals show under Year', async ({ page }) => {
  const t = new Date();
  const month = (back: number) => new Date(Date.UTC(t.getFullYear(), t.getMonth() - back, 1)).toISOString().slice(0, 7);
  await openFiles(page, {
    'main.journal': [
      `${month(1)}-01 Shop\n    expenses:food   $60\n    assets:checking\n`,
      `${month(0)}-01 Shop\n    expenses:food   $30\n    assets:checking\n`,
      `~ monthly from ${month(1)}-01\n    expenses:food   $100\n    assets:checking\n`,
      `~ yearly from ${t.getFullYear()}-01-01\n    expenses:insurance   $600\n    assets:checking\n`,
    ].join('\n'),
  });
  await go(page, 'budget');
  const food = page.getByRole('button', { name: /^food/ });
  await expect(food).toContainText('$70 left');
  await page.getByRole('checkbox', { name: /Carry over/ }).check();
  await page.getByLabel(/^since/).fill(month(1));
  // $100 a month, $60 spent last month and $30 in this one.
  await expect(food).toContainText('$110 left');
  await expect(food).toContainText('plus $40 carried over');
  await page.getByRole('button', { name: 'Year', exact: true }).click();
  await expect(page.getByRole('button', { name: /^insurance/ })).toContainText('$600');
});

test('every listed check is one hledger knows', async ({ page }) => {
  await openDemo(page);
  await go(page, 'check');
  const items = page.locator('main li');
  await page.getByRole('button', { name: 'Run all' }).click();
  await expect(items.getByText(/^(Passed|Failed)$/)).toHaveCount(await items.count());
  await expect(page.locator('main')).not.toContainText(/unknown/);
  await expect(items.filter({ hasText: 'Accounts are declared' })).toContainText('Passed');
  await expect(items.filter({ hasText: 'Exchange rates are written down' })).toContainText('Passed');
});

test('repeating a payee copies what was written, not the lines a rule added', async ({ page }) => {
  await openFiles(page, { 'main.journal': '= expenses:hosting\n    assets:tax pot   *0.2\n    assets:checking   *-0.2\n\n2026-12-01 * Hosting Co\n    expenses:hosting   $50\n    assets:checking\n' });
  await newEntry(page).click();
  const d = page.getByRole('dialog', { name: 'New transaction' });
  await allFields(d);
  await d.getByRole('combobox', { name: 'Description' }).fill('Hosting');
  await page.getByRole('option', { name: 'Hosting Co' }).click();
  await expect(d.getByRole('combobox', { name: /^Account/ })).toHaveCount(2);
  await d.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(d).toBeHidden();
  expect(await source(page, 'main.journal')).not.toMatch(/\n\s+assets:tax pot +\$/);
});

test('filters and order reach the whole of a large journal, not only the part on screen', async ({ page }) => {
  let big = '';
  for (let i = 0; i < 1500; i++) {
    const day = new Date(Date.UTC(2023, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
    big += `${day} ${i === 40 ? '! Old and pending' : `* Entry ${i}`}\n    expenses:food   $${(i % 50) + 1}\n    assets:checking\n\n`;
  }
  await openFiles(page, { 'main.journal': big });
  await expect(rows(page).first()).toContainText('Entry 1499');
  await page.getByRole('button', { name: 'Filter' }).click();
  await page.getByLabel('Status').selectOption({ label: 'Pending' });
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText('Old and pending');
  await page.getByLabel('Status').selectOption({ label: 'Any' });
  await page.getByLabel('Order').selectOption({ label: 'Oldest first' });
  await expect(rows(page).first()).toContainText('Entry 0');
  // Older entries' ticks are right too, though only the newest are held in memory.
  await go(page, 'account/assets:checking');
  await page.getByRole('button', { name: /^Show entries before/ }).or(page.getByRole('button', { name: 'Show more' })).first().waitFor();
  while (!(await page.getByText('Old and pending').count())) await page.getByRole('button', { name: /^Show (entries before|more)/ }).click();
  const old = page.locator('main li', { hasText: 'Old and pending' });
  await expect(old.getByRole('checkbox')).not.toBeChecked();
  await expect(page.locator('main').getByRole('checkbox', { checked: false })).toHaveCount(1);
  await old.getByRole('checkbox').click();
  await expect(old.getByRole('checkbox')).toBeChecked();
  await expect.poll(() => source(page, 'main.journal')).toContain('* Old and pending');
});

test('money out and where it went add up to the same, whatever prices did', async ({ page }) => {
  await openFiles(page, {
    'main.journal':
      'P 2026-01-01 EUR $1.00\nP 2026-03-01 EUR $2.00\n\n2026-01-01 * Opening\n    assets:checking   $1000\n    assets:savings   $2000\n    equity:opening\n\n2026-01-10 * Hotel\n    expenses:travel   100 EUR\n    assets:euro\n\n2026-03-05 * Shop\n    expenses:food   $50\n    assets:checking\n',
  });
  await go(page, 'reports');
  await expect(page.getByRole('row', { name: /Money out/ })).toContainText('$150');
  await expect(page.locator('main p.total')).toHaveText(/Total\s*\$150/);
});

test('one side of the books: its own totals, and no "net worth $0" when it has no accounts', async ({ page }) => {
  await openDemo(page);
  await go(page, 'reports');
  await expect(page.getByRole('heading', { name: 'Net worth', exact: true })).toBeVisible();
  await page.getByLabel('Books').selectOption({ label: 'Freelance' });
  await expect(page.getByText('no accounts of its own')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Net worth', exact: true })).toBeHidden();
  await expect(page.getByRole('row', { name: /Money in/ })).toContainText('$4,100');
  await page.getByLabel('Books').selectOption({ label: 'Personal' });
  await expect(page.getByRole('heading', { name: 'Net worth', exact: true })).toBeVisible();
  await expect(page.getByRole('row', { name: /Money in/ })).not.toContainText('$4,100');
  await noAxeViolations(page);
});
