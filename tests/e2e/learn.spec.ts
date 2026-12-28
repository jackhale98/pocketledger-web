// Suggestions learned from the journal: on the import page, in the simple form, and as rules worth keeping.
import { expect, test, type Page } from '@playwright/test';
import { fits, go, newEntry, noAxeViolations, openFiles, settled, source } from './helpers';

const CATS = ['dining', 'groceries', 'household', 'fuel', 'transport'];
const JOURNAL = (() => {
  const out = ['account assets:checking', 'account liabilities:card', ...CATS.map((c) => `account expenses:${c}`), 'account income:salary', ''];
  const add = (date: string, text: string, category: string, amount: number) => out.push(`${date} * ${text}\n    expenses:${category}   $${amount.toFixed(2)}\n    liabilities:card\n`);
  for (let i = 1; i <= 9; i++) {
    const m = `2026-0${i}`;
    add(`${m}-03`, `SQ *CORNER CAFE 04${i}1 PORTLAND OR`, 'dining', 6 + i / 10);
    add(`${m}-05`, `TRADER JOE'S #14${i} PORTLAND OR`, 'groceries', 40 + i * 3);
    add(`${m}-09`, 'UBER *TRIP HELP.UBER.COM', 'transport', 10 + i);
    add(`${m}-12`, 'SHELL OIL 57442', 'fuel', 30 + i);
    if (i % 2) add(`${m}-15`, 'COSTCO WHSE #0123 PORTLAND OR', i % 4 === 1 ? 'groceries' : 'household', 90 + i * 11);
    out.push(`${m}-28 * ACME CORP PAYROLL\n    assets:checking   $3200.00\n    income:salary\n`);
  }
  return out.join('\n');
})();
const csv = (...rows: string[]) => ({ name: 'card.csv', mimeType: 'text/csv', buffer: Buffer.from(['Date,Description,Amount', ...rows, ''].join('\n')) });
const entry = (page: Page, text: string | RegExp) => page.locator('main ul.rows > li').filter({ hasText: text });
const rulesPanel = (page: Page) => page.getByRole('region', { name: 'Remember for next time' });

async function toImport(page: Page, ...rows: string[]) {
  await go(page, 'import');
  await page.locator('main input[type=file]').setInputFiles(csv(...rows));
  await expect(page.locator('main ul.rows > li')).toHaveCount(rows.length);
}

test('a statement is sorted like past entries, one entry is split, and the rules do it next time', async ({ page }) => {
  await openFiles(page, { 'main.journal': JOURNAL });
  await toImport(page, '10/02/2026,SQ *CORNER CAFE 0977 PORTLAND OR,-6.40', '10/04/2026,SHELL OIL 5744 PORTLAND OR,-41.00', '10/06/2026,COSTCO WHSE #0123 PORTLAND OR,-212.60', '10/09/2026,HARBOR SEAFOOD GRILL,-58.20', '10/12/2026,UBER *TRIP HELP.UBER.COM,-14.00');
  // The journal says whose statement this is: the card's, not the checking account's.
  await expect(page.getByLabel('Entries of')).toHaveValue('liabilities:card');
  // Nothing is put in a category without being asked to.
  await expect(page.getByRole('button', { name: 'No category 5' })).toBeVisible();
  await expect(entry(page, 'CORNER CAFE')).toContainText('as 9 times before');
  await expect(entry(page, 'SHELL OIL')).toContainText('as 9 times for SHELL OIL 57442');
  // A new name, and a shop that went to two places, are left to the person.
  await expect(entry(page, 'HARBOR').getByRole('button', { name: 'Choose a category' })).toBeVisible();
  await expect(entry(page, 'COSTCO').getByRole('button', { name: 'Choose a category' })).toBeVisible();
  await noAxeViolations(page, 'main');
  await fits(page, 'suggestions');

  await entry(page, 'CORNER CAFE').getByRole('button', { name: /^Use Dining for / }).click();
  await expect(entry(page, 'CORNER CAFE')).toContainText('suggested');
  await page.getByRole('button', { name: 'Use 2 suggestions' }).click();
  await expect(page.getByRole('button', { name: 'No category 2' })).toBeVisible();

  // One receipt, two categories.
  await entry(page, 'COSTCO').getByRole('button', { name: 'Choose a category' }).click();
  await page.getByRole('combobox', { name: 'Category' }).fill('expenses:groceries');
  await page.getByRole('button', { name: 'Split between categories' }).click();
  await page.getByRole('combobox', { name: 'Category 2' }).fill('expenses:household');
  const set = page.getByRole('button', { name: 'Set categories' });
  await expect(set).toBeDisabled();
  await page.getByRole('textbox', { name: 'Amount 1' }).fill('300');
  await expect(set).toBeDisabled(); // more than was paid
  await page.getByRole('textbox', { name: 'Amount 1' }).fill('150');
  await expect(entry(page, 'COSTCO')).toContainText('$62.60');
  await noAxeViolations(page, 'main');
  await fits(page, 'splitting');
  await set.click();
  await expect(entry(page, 'COSTCO').getByRole('button', { name: 'Groceries and Household' })).toBeVisible();

  // The rules on offer say what they look for, and nothing is written until they are made and the entries added.
  const panel = rulesPanel(page);
  await expect(panel.getByRole('checkbox')).toHaveCount(3);
  await expect(panel.getByRole('checkbox', { name: /^SQ \*CORNER CAFE goes to Dining/ })).toBeChecked();
  await panel.getByRole('button', { name: 'Find rules in past entries' }).click();
  await expect(panel.getByRole('checkbox', { name: /^TRADER JOE'S goes to Groceries/ })).not.toBeChecked();
  await expect(panel).not.toContainText('ACME'); // that is the checking account's
  await expect(panel).not.toContainText('COSTCO');
  await panel.getByRole('checkbox', { name: /^TRADER JOE'S/ }).check();
  await panel.getByRole('checkbox', { name: /^UBER/ }).uncheck();
  await panel.getByRole('button', { name: 'See as text' }).click();
  await expect(panel.locator('pre')).toContainText('if SQ \\*CORNER CAFE\n  account2 expenses:dining');
  await noAxeViolations(page, 'main');
  await fits(page, 'the rules');
  await panel.getByRole('button', { name: 'Make 3 rules' }).click();
  await expect(panel.getByRole('status')).toContainText('3 rules added to import/card.csv.rules');
  await expect(panel.getByRole('checkbox', { name: /^UBER/ })).not.toBeChecked();
  await expect(entry(page, 'COSTCO')).toContainText('Groceries and Household');
  await page.getByRole('button', { name: 'Add 5 transactions' }).click();
  await expect(page.getByText('Added 5 transactions')).toBeVisible();

  const text = await source(page, 'main.journal');
  expect(text).toMatch(/2026-10-06 COSTCO WHSE #0123 PORTLAND OR\n {4}liabilities:card +\$-212\.60\n {4}expenses:groceries +\$150(\.00)?\n {4}expenses:household +\$62\.60?\n/);
  expect(text).toMatch(/2026-10-12 UBER .*\n {4}liabilities:card .*\n {4}expenses:transport/);
  const rules = await source(page, 'import/card.csv.rules');
  expect(rules).toContain("if TRADER JOE'S\n  account2 expenses:groceries");
  expect(rules).toContain('if SHELL OIL\n  account2 expenses:fuel');
  expect(rules).not.toContain('UBER');

  // The next statement: the rules know three, so no suggestion is needed for them.
  await toImport(page, "11/02/2026,TRADER JOE'S #9 SALEM OR,-20.00", '11/03/2026,SQ *CORNER CAFE 5 SALEM OR,-7.00', '11/04/2026,UBER *TRIP HELP.UBER.COM,-12.00');
  await expect(page.getByRole('button', { name: 'No category 1' })).toBeVisible();
  await expect(entry(page, 'TRADER').getByRole('button', { name: 'Groceries', exact: true })).toBeVisible();
  await expect(entry(page, 'UBER').getByRole('button', { name: /^Use Transport for / })).toBeVisible();
});

test('a new name for a known shop gets its category in the form, unless turned off', async ({ page }) => {
  await openFiles(page, { 'main.journal': JOURNAL });
  const d = page.getByRole('dialog', { name: 'New transaction' });
  const what = d.getByRole('group', { name: 'What for' }).getByRole('button', { pressed: true });
  await go(page, 'transactions');
  await newEntry(page).click();
  await d.getByRole('textbox', { name: 'Amount' }).fill('9');
  const who = d.getByRole('combobox', { name: 'Who' });
  await who.fill('Corner Cafe');
  await who.press('Tab');
  await expect(d.getByText(/^Dining, as 9 times for SQ \*CORNER CAFE/)).toBeVisible();
  await expect(what).toHaveText('Dining');
  await expect(d.getByRole('textbox', { name: 'Amount' })).toHaveValue('9');
  // Someone else: the suggestion goes again. What the person picks stays.
  await who.fill('Harbor Grill');
  await who.press('Tab');
  await expect(what).toHaveCount(0);
  await d.getByRole('button', { name: 'Fuel' }).click();
  await who.fill('Corner Cafe');
  await who.press('Tab');
  await expect(what).toHaveText('Fuel');
  await page.keyboard.press('Escape');
  const leave = page.getByRole('button', { name: /^Discard/ });
  if (await leave.isVisible()) await leave.click();

  await page.goto('app/#/settings');
  const box = page.getByRole('checkbox', { name: /^Suggest categories from past entries/ });
  await expect(box).toBeChecked();
  await expect(page.getByText(/^Learned from this journal, on this device\..* Tried on your last \d+ entries/)).toBeVisible();
  await box.uncheck();
  await toImport(page, '10/02/2026,SQ *CORNER CAFE 0977 PORTLAND OR,-6.40');
  await expect(entry(page, 'CORNER CAFE').getByRole('button', { name: 'Choose a category' })).toBeVisible();
});

test('entries from before the ones on screen count too', async ({ page }) => {
  const at = (i: number) => new Date(Date.UTC(2024, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
  const entries = Array.from({ length: 900 }, (_, i) => (i < 120 && i % 10 === 0 ? `${at(i)} * Old Town Barber\n    expenses:care   $20.00\n    liabilities:card\n` : `${at(i)} * Shop ${'abcdefgh'[i % 8]!.repeat(4)}\n    expenses:food   $${5 + (i % 40)}.00\n    liabilities:card\n`));
  await openFiles(page, { 'main.journal': `account liabilities:card  ; type:L\naccount expenses  ; type:X\n\n${entries.join('\n')}` });
  await settled(page);
  await toImport(page, '07/02/2026,OLD TOWN BARBER 12,-22.00', '07/03/2026,SHOP CCCC,-8.00');
  await expect(entry(page, 'BARBER')).toContainText('as 12 times before');
  await expect(entry(page, 'SHOP CCCC')).toContainText('as 110 times before');
});
